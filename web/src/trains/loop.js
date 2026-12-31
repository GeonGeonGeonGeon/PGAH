// 순환선의 달리기. 보이는 것 가운데 움직이는 것이 있는 동안만 장면마다 돌고, 없으면 쉬었다가 poke 로 깨면 쉰 만큼 이어서 계산한다.
const LOOK_MS = 150; // 멈춰 있는 마우스 밑으로 기차가 지나가는지 보는 사이
// 한 번에 이어서 계산하는 가장 긴 시간(초): 장면 하나, 다른 탭에 있다 옴(그림이 멈춘다), 쉬다 깸(그사이 모두 제자리에 갔을 만큼)
const [FRAME, AWAY, ASLEEP] = [0.05, 8, 60];

// step(초): 자리를 옮긴다, paint(): 그리고 움직이는 것이 보이는지 답한다, look(): 가끔 할 일
export function makeLoop({ step, paint, look }) {
  let [frame, before, looked, most] = [0, performance.now(), 0, FRAME];
  const advance = (time) => { step(Math.min(most, Math.max(0, (time - before) / 1000))); before = time; most = FRAME; };
  const tick = (time) => {
    frame = 0; advance(time);
    const isMoving = paint(); const isDue = time - looked > LOOK_MS;
    if (isDue) { looked = time; look(); }
    if (isMoving || !isDue) frame ||= requestAnimationFrame(tick); // 쉬기 전에 마지막 모습으로 한 번 더 본다
  };
  return {
    // 한 번에 하나만 걸어 둔다. 겹치면 계산이 두 벌로 돌고 화면을 닫아도 남는다
    poke() { if (!frame) { most = ASLEEP; frame = requestAnimationFrame(tick); } },
    // 새 자료를 넘기기 전에 부른다. 쉰 동안의 일은 앞의 자료로 계산해야 한다
    catchUp() { if (!frame) { most = ASLEEP; advance(performance.now()); } },
    leave() { most = Math.max(most, AWAY); },
    stop() { cancelAnimationFrame(frame); },
  };
}
