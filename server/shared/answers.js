// 글로 쓴 답을 질문에 맞춘다(5장). '1. 추천대로 2. B', '모두 추천대로', 질문이 하나면 '추천대로'.
export const LEAVE = '알아서 판단';

const RECOMMEND = /^(추천|추천대로|추천안|추천안대로)(요|해|해줘|할게|하세요|진행|진행해줘)?[.!]?$/;
const LETTER = /^([a-h])(안|번)?(으로|로)?[.!]?$/i;
const NUMBER = /^([1-9])(번|안)(으로|로)?[.!]?$/;

// 답 하나 → 저장할 글. 선택지를 가리키는 말이면 그 선택지로 바꾼다
function resolve(text, options) {
  const said = text.trim().replace(/[,;]$/, '').trim();
  if (!said) return null;
  const flat = said.replace(/\s+/g, '');
  if (RECOMMEND.test(flat) && options.length) return options[0];
  if (/^알아서/.test(flat) && flat.length <= 10) return LEAVE;
  const index = LETTER.exec(flat) ? flat.toLowerCase().charCodeAt(0) - 97 : NUMBER.exec(flat) ? Number(flat[0]) - 1 : -1;
  if (index >= 0 && options[index]) return options[index];
  return said;
}

// 질문 목록(순서가 곧 번호)과 글 → [{ id, answer }]. 답으로 볼 수 없으면 null
export function parseAnswers(text, questions) {
  const said = String(text ?? '').trim();
  if (!said || !questions.length) return null;
  const flat = said.replace(/\s+/g, '');
  if (/^(모두|전부|다)추천(대로|안대로)?(해줘|진행해줘|할게)?[.!]?$/.test(flat)) return questions.map((item) => ({ id: item.id, answer: item.options[0] ?? LEAVE }));

  const marks = [];
  for (const mark of said.matchAll(/(?:^|[\s,])(\d{1,2})\s*[.):]\s*/g)) {
    // '3.5초' 나 '12:30' 은 번호가 아니라 수다('2.1번' 은 번호). 다음 번호일 수도 있는 자리면 짐작하지 않고 오너에게 그대로 전한다
    const isNumber = /[.:]$/.test(mark[0]) && /^\d+(?![\d번안])/.test(said.slice(mark.index + mark[0].length));
    if (!isNumber) marks.push(mark);
    else if (Number(mark[1]) === Number(marks.at(-1)?.[1] ?? 0) + 1) return null;
  }
  if (marks.length && marks[0].index === 0) {
    const found = marks.map((mark, index) => {
      const question = questions[Number(mark[1]) - 1];
      const answer = question && resolve(said.slice(mark.index + mark[0].length, marks[index + 1]?.index), question.options);
      return answer ? { id: question.id, answer } : null;
    });
    return found.every(Boolean) && new Set(found.map((item) => item.id)).size === found.length ? found : null;
  }
  // 번호 없이 짧게 고른 말은 질문이 하나일 때만 답으로 본다. 다른 글은 오너에게 그대로 전한다
  if (questions.length > 1) return null;
  const answer = resolve(said, questions[0].options);
  return answer !== said || questions[0].options.includes(said) ? [{ id: questions[0].id, answer }] : null;
}
