// 실행 쪽(훅, 도구 다리)에서 허브를 부르는 통로. 허브가 꺼져 있으면 돌아올 때까지 같은 요청을 다시 보낸다.
const RETRY_MS = 1000;

export async function askHub({ url, token }, route, body) {
  for (;;) {
    let response;
    try {
      response = await fetch(url + route, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
      if (response.ok) return await response.json();
    } catch { response = null; }
    // 허브가 살아 있는데 거절한 요청은 다시 보내도 같다
    if (response && response.status < 500) throw new Error(`허브가 요청을 거절함(${response.status})`);
    await new Promise((resolve) => { setTimeout(resolve, RETRY_MS); });
  }
}
