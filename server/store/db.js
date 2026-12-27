// SQLite 저장소. 모든 쓰기는 tx() 안에서 하고, 바깥 효과(프로세스 띄우기 등)는 after() 로 커밋 뒤에 미룬다.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { MIGRATIONS } from './schema.js';

export class Store {
  #db; #columns = new Map(); #statements = new Map(); #depth = 0; #effects = [];

  constructor(file) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.#db = new DatabaseSync(file);
    this.#db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    this.#migrate();
  }

  #migrate() {
    this.#db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
    const current = this.version;
    if (current > MIGRATIONS.length) throw new Error(`DB 가 이 버전보다 새것입니다(DB ${current}, 코드 ${MIGRATIONS.length})`);
    for (let i = current; i < MIGRATIONS.length; i += 1) {
      this.tx(() => {
        this.#db.exec(MIGRATIONS[i]);
        this.#db.prepare('INSERT INTO schema_version (version, applied_at) VALUES (?, ?)').run(i + 1, Date.now());
      });
    }
  }

  get version() { return this.#db.prepare('SELECT max(version) AS v FROM schema_version').get().v ?? 0; }

  tx(fn) {
    if (this.#depth) return fn();
    this.#db.exec('BEGIN IMMEDIATE');
    this.#depth = 1;
    let result;
    try {
      result = fn();
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#effects = [];
      this.#db.exec('ROLLBACK');
      throw error;
    } finally {
      this.#depth = 0;
    }
    const effects = this.#effects;
    this.#effects = [];
    for (const effect of effects) effect();
    return result;
  }

  // tx 안에서 일부만 되돌릴 수 있게 감싼다. 실패하면 그 안의 쓰기와 미뤄 둔 효과만 버린다
  attempt(fn) {
    const mark = this.#effects.length;
    this.#db.exec('SAVEPOINT attempt');
    try {
      const result = fn();
      this.#db.exec('RELEASE attempt');
      return result;
    } catch (error) {
      this.#db.exec('ROLLBACK TO attempt; RELEASE attempt');
      this.#effects.length = mark;
      throw error;
    }
  }

  after(fn) { if (this.#depth) this.#effects.push(fn); else fn(); }

  #prepare(sql) {
    let statement = this.#statements.get(sql);
    if (!statement) this.#statements.set(sql, statement = this.#db.prepare(sql));
    return statement;
  }

  #names(table) {
    let names = this.#columns.get(table);
    if (!names) {
      names = new Set(this.#db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name));
      this.#columns.set(table, names);
    }
    return names;
  }

  #encode(table, values) {
    const names = this.#names(table);
    const out = {};
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) continue;
      if (names.has(key)) out[key] = typeof value === 'boolean' ? Number(value) : value;
      else if (names.has(`${key}_json`)) out[`${key}_json`] = value === null ? null : JSON.stringify(value);
      else throw new Error(`${table} 표에 ${key} 칸이 없습니다`);
    }
    return out;
  }

  #decode(row) {
    if (!row) return null;
    const out = {};
    for (const [key, value] of Object.entries(row)) {
      if (key.endsWith('_json')) out[key.slice(0, -5)] = value === null ? null : JSON.parse(value);
      else out[key] = value;
    }
    return out;
  }

  get(table, id) { return this.#decode(this.#prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id ?? null)); }
  one(sql, ...params) { return this.#decode(this.#prepare(sql).get(...params)); }
  all(sql, ...params) { return this.#prepare(sql).all(...params).map((row) => this.#decode(row)); }
  run(sql, ...params) { return this.#prepare(sql).run(...params); }

  insert(table, values) {
    const row = this.#encode(table, values);
    const keys = Object.keys(row);
    const { lastInsertRowid } = this.#prepare(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...Object.values(row));
    return Number(lastInsertRowid);
  }

  update(table, id, patch) {
    const row = this.#encode(table, patch);
    const keys = Object.keys(row);
    if (keys.length) this.#prepare(`UPDATE ${table} SET ${keys.map((key) => `${key} = ?`).join(', ')} WHERE id = ?`).run(...Object.values(row), id);
  }

  setting(key, fallback = null) { return this.one('SELECT value_json FROM settings WHERE key = ?', key)?.value ?? fallback; }
  setSetting(key, value) {
    this.run('INSERT INTO settings (key, value_json) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json', key, JSON.stringify(value));
  }

  close() { this.#statements.clear(); this.#db.close(); }
}
