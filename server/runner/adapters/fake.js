// 시험용 어댑터. 토큰 없이 진짜 중계·훅·도구 다리를 지나게 한다. 대본은 HUB_FAKE 가 가리키는 스크립트가 정한다.
const build = (ctx, session) => ({ command: ctx.node, args: [process.env.HUB_FAKE, session ?? ''], env: {}, files: { 'prompt.txt': ctx.prompt }, hookCheck: false });

export default {
  id: 'fake', shell: 'bash', editTool: 'Edit', hold: false,
  start: (ctx) => build(ctx, null),
  resume: (ctx, session) => build(ctx, session),
  once: (ctx) => ({ ...build(ctx, null), env: { HUB_FAKE_ONCE: '1' } }),
  events: (line) => { const event = JSON.parse(line); return event.kind ? [event] : []; },
  outcome: ({ lines, code }) => {
    const last = lines.map((line) => JSON.parse(line)).findLast((event) => event.limit || event.error);
    if (last?.limit) return { limit: last.limit };
    if (last?.error || code !== 0) return { error: last?.error ?? { message: `종료 코드 ${code}` } };
    return {};
  },
};
