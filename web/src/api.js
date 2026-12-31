// 서버 부르기. 열쇠는 첫 화면을 받을 때 쿠키로 들어와 있다.
let unpaired = () => {};
// 등록하지 않은 기기라고 서버가 거절했을 때 할 일
export const onUnpaired = (run) => { unpaired = run; };
async function read(response, otherwise) {
  let isCut = false;
  const value = await response.json().catch(() => { isCut = true; return {}; });
  if (response.ok && isCut) throw new Error('서버의 답을 받다가 끊겼습니다. 다시 시도해 주세요');
  if (response.ok) return value;
  if (response.status === 401 && value.pair) unpaired();
  // refused: 허브가 까닭을 적어 거절했다. 아니면 사이에서 끊긴 것일 수 있어 허브가 처리했는지 알 수 없다
  throw Object.assign(new Error(value.error ?? otherwise), { refused: Boolean(value.error) });
}

export async function call(route, body, options = {}) {
  let response;
  try {
    response = await fetch(`/api${route}`, body === undefined ? options : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), ...options });
  } catch { throw new Error('서버에 닿지 않습니다. 허브가 켜져 있는지 확인해 주세요'); }
  return read(response, `요청이 실패했습니다(${response.status})`);
}

export async function upload(name, blob, { of = null, signal } = {}) {
  let response;
  try {
    response = await fetch(`/api/uploads?name=${encodeURIComponent(name)}${of ? `&of=${of}` : ''}`, { method: 'POST', body: blob, signal });
  } catch { throw new Error('올리다가 끊겼습니다. 허브가 켜져 있는지, 파일이 300MB 를 넘지 않는지 확인해 주세요'); }
  return read(response, '올리지 못했습니다');
}
