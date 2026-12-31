// 단축키. 기본값 위에 사용자가 설정이나 팔레트에서 바꾼 값(서버에 저장)을 덮는다. 한글 입력 중에도 되도록 글자가 아니라 키 자리(code)로 본다.
export const NONE = 'none';
export const DEFAULTS = {
  home: 'Alt+H', input: 'Alt+T', new: 'Alt+N', 'new-hub': 'Alt+J', 'next-todo': 'Alt+U', 'next-running': 'Alt+I', 'prev-running': 'Alt+Shift+I',
  complete: 'Alt+E', changes: 'Alt+V', restart: 'Alt+B', palette: 'Alt+P', 'add-project': 'Alt+O', trains: 'Alt+R',
};

// 다른 동작에 넘겨준 기본 키는 빠진다
export function effective(custom = {}) {
  const taken = new Set(Object.values(custom));
  const base = Object.entries(DEFAULTS).filter(([id, combo]) => !(id in custom) && !taken.has(combo));
  return Object.fromEntries([...base, ...Object.entries(custom).filter(([, combo]) => combo !== NONE)]);
}

export function comboOf(event) {
  if (!event.altKey || event.ctrlKey || event.metaKey) return null;
  const key = /^(?:Key([A-Z])|Digit(\d))$/.exec(event.code);
  return key && `Alt+${event.shiftKey ? 'Shift+' : ''}${key[1] ?? key[2]}`;
}

export const actionFor = (combo, custom) => Object.entries(effective(custom)).find(([, value]) => value === combo)?.[0] ?? null;

// 키를 바꾼 뒤의 설정. 바꿀 수 없으면 { problem }
export function rebind(custom, id, combo) {
  if (id === 'palette' && combo === NONE) return { problem: '명령 팔레트는 모든 동작을 찾아 여는 곳이라 키를 비워 둘 수 없습니다. 다른 키로는 바꿀 수 있습니다' };
  const owner = combo === NONE ? null : actionFor(combo, custom);
  if (owner === 'palette' && id !== 'palette') return { problem: `${combo} 는 명령 팔레트의 키입니다. 팔레트의 키를 먼저 바꿔 주세요` };
  const next = { ...custom, [id]: combo };
  // 직접 정해 둔 키를 넘겨받으면 그 동작은 키가 없어진다
  if (owner && owner !== id && owner in custom) next[owner] = NONE;
  for (const [key, value] of Object.entries(next)) if (value === DEFAULTS[key] || (value === NONE && !DEFAULTS[key])) delete next[key];
  return { next, lost: owner && owner !== id ? owner : null };
}
