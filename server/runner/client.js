// 실행 쪽(훅, 도구 다리)에서 허브를 부르는 통로. 허브가 꺼져 있으면 돌아올 때까지 같은 요청을 다시 보낸다.
const RETRY_MS = 1000;
const MAX_ERRORS = 5; // 허브가 살아서 낸 오류. 잠깐의 오류는 넘기되, 같은 요청에 늘 나는 오류로 AI 가 멈춰 있지 않게 한다

// offline 은 허브가 꺼져 있을 때 대신 답을 구하는 함수. 답이 없으면(null) 허브를 기다린다
export async function askHub({ url, token }, route, body, { offline = null } = {}) {
  let errors = 0;
  for (;;) {
    let response;
    try {
      response = await fetch(url + route, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
      if (response.ok) return await response.json();
    } catch { response = null; }
    const instead = !response && offline ? await offline().catch(() => null) : null;
    if (instead) return instead;
    // 허브가 살아 있는데 거절한 요청은 다시 보내도 같다
    if (response && response.status < 500) throw new Error(`허브가 요청을 거절함(${response.status})`);
    if (response && !response.ok && (errors += 1) >= MAX_ERRORS) throw new Error(`허브 안에서 오류가 나 처리하지 못했습니다(${response.status}, ${errors}번 시도). 같은 내용으로 다시 부르지 말고, 내용을 줄이거나 다른 방법으로 하세요. 안 되면 보고에 적으세요`);
    await new Promise((resolve) => { setTimeout(resolve, RETRY_MS); });
  }
}
