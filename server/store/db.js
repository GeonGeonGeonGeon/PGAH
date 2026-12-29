// SQLite 저장소. 모든 쓰기는 tx() 안에서 하고, 바깥 효과(프로세스 띄우기 등)는 after() 로 커밋 뒤에 미룬다.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { MIGRATIONS } from './schema.js';
import { backUp, settleBackup } from './backup.js';

export class Store {
  #db; #columns = new Map(); #statements = new Map(); #depth = 0; #effects = [];

  // backup: 이미 든 자료의 구조를 바꾸기 전에 data/backups/ 에 남긴다. 부르는 쪽이 따로 남겼거나 사본이면 끈다(migrate.js)
  constructor(file, { backup = true } = {}) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.#db = new DatabaseSync(file);
    try {
      this.#db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
      this.#migrate(file, backup && file !== ':memory:');
    } catch (error) { this.#db.close(); throw error; }
  }

  // 한 트랜잭션이라 여러 구조 중 하나만 실패해도 앞의 코드로 열 수 있는 그대로 남는다
  #migrate(file, backup) {
    this.#db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
    if (this.version > MIGRATIONS.length) throw new Error(`DB 가 이 버전보다 새것입니다(DB ${this.version}, 코드 ${MIGRATIONS.length})`);
    if (this.version === MIGRATIONS.length) return;
    let kept = null;
    try {
      this.tx(() => {
        const current = this.version; // 잠그기를 기다리는 사이 함께 켜진 서버가 바꿨을 수 있다
        if (backup && current && current < MIGRATIONS.length) kept = backUp(file, current);
        for (let i = current; i < MIGRATIONS.length; i += 1) {
          try { this.#db.exec(MIGRATIONS[i]); } catch (error) {
            throw new Error(current ? `이 PC의 자료를 새 구조로 바꾸지 못했습니다(DB ${i} → ${i + 1}). 자료는 바꾸기 전 그대로입니다${kept ? `\n바꾸기 전 백업: ${kept}` : ''}\n까닭: ${error.message}` : error.message);
          }
          this.#db.prepare('INSERT INTO schema_version (version, applied_at) VALUES (?, ?)').run(i + 1, Date.now());
        }
      });
    } catch (error) { if (kept) settleBackup(file, kept, false); throw error; }
    if (kept) settleBackup(file, kept, true);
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
