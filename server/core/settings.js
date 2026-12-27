// 화면 설정: 알림을 켤지, 바꾼 단축키. 이 PC 의 DB 에 두어 브라우저를 바꿔도 남는다.
import { RuleError } from './states.js';

const NOTIFY = { card: true, browser: true, sound: true };
const COMBO = /^(none|Alt\+(Shift\+)?[A-Z0-9])$/;

export const uiSettings = (hub) => ({ notify: { ...NOTIFY, ...hub.store.setting('notify') }, shortcuts: hub.store.setting('shortcuts', {}) });

export function saveSettings(hub, { notify, shortcuts }) {
  if (notify) hub.store.setSetting('notify', Object.fromEntries(Object.keys(NOTIFY).map((key) => [key, Boolean(notify[key] ?? uiSettings(hub).notify[key])])));
  if (shortcuts) {
    const bad = Object.entries(shortcuts).find(([id, combo]) => !/^[\w:-]{1,60}$/.test(id) || !COMBO.test(combo));
    if (bad) throw new RuleError(`쓸 수 없는 단축키입니다: ${bad[1]}`);
    hub.store.setSetting('shortcuts', shortcuts);
  }
  hub.touch(null);
}
