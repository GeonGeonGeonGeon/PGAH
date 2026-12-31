// 아직 한 번도 요청하지 않은 사람에게 홈에서 보이는 요청 예시. 누르면 요청칸에 넣기만 하고 보내지는 않는다.
import { useEffect, useState } from 'react';
import { call } from './api.js';
import { focusInput, NEW } from './Composer.jsx';
import { patchDraft } from './drafts.js';
import { useHub } from './store.js';

// 어느 프로젝트에서든, 빈 폴더에서도 쓸 수 있는 말로 쓴다
export const EXAMPLES = [
  { name: '무엇이 있는지 알아보기', text: '이 프로젝트가 무엇을 하는 것이고 어떻게 켜서 쓰는지, 개발을 모르는 사람도 알 수 있게 쉬운 말로 설명해 줘. 파일은 고치지 마.' },
  { name: '고칠 곳 찾기', text: '처음 쓰는 사람에게 불편하거나 잘못된 곳을 찾아서, 중요한 것부터 다섯 가지만 알려 줘. 아직 고치지는 마.' },
  { name: '새로 만들기', text: '새로 만들고 싶은 것이 있어. 만들기 전에 정해야 할 것을 나에게 쉬운 말로 물어봐 줘.' },
];

// 넣은 뒤의 요청칸 글. 넣고 손대지 않은 예시만 다른 예시로 바꾸고, 직접 쓴 글은 지우지 않고 그 아래에 붙인다
export function withExample(text, example) {
  const now = text.trim();
  if (!now || EXAMPLES.some((item) => item.text === now)) return example;
  return now.includes(example) ? text : `${text.trimEnd()}\n\n${example}`;
}
const put = (example) => { patchDraft(NEW, ({ text }) => ({ text: withExample(text, example) })); focusInput(); };

// 요청한 적이 있다는 표시가 state 에 있는지. 없어도 모두 완료했을 수는 있어, 그때만 완료한 것까지 담긴 목록을 읽는다
export const hasAsked = ({ issues, todos, removed }) => issues.length > 0 || todos.length > 0 || removed.some((project) => project.issues > 0);
export const neverAsked = async () => !(await call('/issues?offset=0')).items.length;

export function ExampleList() {
  return (
    <section className="examples" aria-labelledby="examples-title">
      <b id="examples-title">무엇을 맡길지 모르겠다면 눌러 보세요</b>
      <p className="quiet">요청칸에 글만 들어가고 보내지지는 않습니다. 마음대로 고친 뒤 직접 보내면 됩니다.</p>
      <div className="picks">{EXAMPLES.map(({ name, text }) => <button key={name} type="button" onClick={() => put(text)}><b>{name}</b><span>{text}</span></button>)}</div>
    </section>
  );
}

export function Examples() {
  const { state, online } = useHub();
  const asked = hasAsked(state);
  const [isFirst, setFirst] = useState(false);
  // 확인하기 전이나 읽지 못했을 때는 보이지 않는다. 쓰던 사람에게 잠깐 보였다 사라지는 것보다 낫다. 끊겼다 이어지면 다시 읽는다
  useEffect(() => {
    if (asked) { setFirst(false); return undefined; }
    let gone = false;
    neverAsked().then((value) => { if (!gone) setFirst(value); }, () => {});
    return () => { gone = true; };
  }, [asked, online]);
  return !asked && isFirst ? <ExampleList /> : null;
}
