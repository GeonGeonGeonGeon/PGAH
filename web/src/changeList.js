// 변경 보기의 계산: 바뀐 파일을 폴더로 묶고 찾고 옮기기, 바뀐 까닭 고르기, 읽다가 실패한 것 다루기. 화면은 Changes.jsx 가 그린다.
const FEW = 8; // 이만큼까지는 묶지도 찾는 칸을 두지도 않는다

export const folderOf = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

// 띄어 쓴 낱말이 모두 이름이나 폴더에 들어 있는지. 폴더를 \ 로 써도 찾는다
const plain = (text) => text.normalize('NFC').toLowerCase().replaceAll('\\', '/');
export function matches(path, query) {
  const own = plain(path);
  return plain(query).split(/\s+/).every((word) => own.includes(word));
}

// 화면에 보일 목록. order 는 보이는 차례 그대로이고, groups 는 파일이 많을 때만 있는 [폴더, 파일들] 이다
export function arrange(files, query = '') {
  if (files.length <= FEW) return { isMany: false, groups: null, order: files };
  const groups = [...Map.groupBy(files.filter((file) => matches(file.path, query)), (file) => folderOf(file.path))].sort(([a], [b]) => a.localeCompare(b));
  return { isMany: true, groups, order: groups.flatMap(([, own]) => own) };
}

// 보이는 차례에서 step 만큼 옮긴 파일. 보던 것이 찾은 것에 없으면 끝에서 시작하고, 더 갈 곳이 없으면 undefined
export function stepFrom(order, file, step) {
  const at = order.indexOf(file);
  return at < 0 ? order.at(step > 0 ? 0 : -1) : order[at + step];
}

// 파일이 바뀐 까닭. 고친 배정의 보고 요약이고, 보고가 없거나 서버가 주지 않으면(재시작 전) 맡긴 일의 첫 줄이다
export function reasonOf({ summary, goal }) {
  const said = summary?.trim();
  return said ? { text: said, isReport: true } : { text: goal?.trim().split('\n')[0].trim() || '적힌 까닭이 없습니다', isReport: false };
}

// 읽기 하나. 실패해도 앞서 읽은 것은 남기고, 늦게 온 앞의 답은 버린다
export const UNREAD = { data: null, error: null, isReading: false };
export function reader(tell, merge = (old, next) => next) {
  let state = UNREAD;
  let turn = 0;
  const set = (patch) => { state = { ...state, ...patch }; tell(state); };
  return {
    async read(get) {
      turn += 1;
      const mine = turn;
      set({ isReading: true });
      try {
        const value = await get();
        if (mine === turn) set({ data: merge(state.data, value), error: null, isReading: false });
      } catch (error) { if (mine === turn) set({ error: error.message, isReading: false }); }
    },
    stop() { turn += 1; },
  };
}
