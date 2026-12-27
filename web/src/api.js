// 서버 부르기. 열쇠는 첫 화면을 받을 때 쿠키로 들어와 있다.
export async function call(route, body) {
  let response;
  try {
    response = await fetch(`/api${route}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch { throw new Error('서버에 닿지 않습니다. 허브가 켜져 있는지 확인해 주세요'); }
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(value.error ?? `요청이 실패했습니다(${response.status})`);
  return value;
}

export async function upload(name, blob, of = null) {
  const response = await fetch(`/api/uploads?name=${encodeURIComponent(name)}${of ? `&of=${of}` : ''}`, { method: 'POST', body: blob });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(value.error ?? '올리지 못했습니다');
  return value;
}
