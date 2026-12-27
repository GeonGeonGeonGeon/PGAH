// 모든 대본이 함께 쓰는 오너: L1 로 맡기고, 보고가 오면 받아들여 사용자에게 보고한다
export const OWNER = `
const job = (to, paths, extra = {}) => ({ to, goal: to + ' 일', rules: ['R1'], paths, readOnly: false, checks: [], ...extra });
const done = (summary, extra = {}) => ({ result: 'done', summary, changedFiles: [], checks: [], unverified: [], ...extra });
export async function owner(api) {
  const reports = [...api.prompt.matchAll(/\\[보고 #(\\d+)/g)].map((m) => Number(m[1]));
  if (reports.length) {
    for (const id of reports) await api.tool('accept', { id });
    return void await api.tool('report', { result: 'done', summary: '끝났습니다', commitMessage: '시험' });
  }
  if (/\\[(취소|실패) #/.test(api.prompt)) return void await api.tool('report', { result: 'blocked', summary: '멈췄습니다' });
  await api.tool('save_issue', { title: '시험', level: 'L1', levelReason: '작음', rules: [{ kind: 'must', text: '고친다' }] });
  await api.tool('delegate', { assignments: [job('화면', ['src'])] });
}
`;
