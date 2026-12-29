// 등록하지 않은 기기에서 열었을 때. 이미 쓰고 있는 기기에서 만든 일회용 코드를 넣어야 들어온다.
import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { TextInput } from '@astryxdesign/core/TextInput';
import { call } from './api.js';

const KINDS = [[/iPhone/, '아이폰'], [/iPad/, '아이패드'], [/Android.*Mobile/, '안드로이드 휴대폰'], [/Android/, '안드로이드 태블릿'], [/Windows/, '윈도우 PC'], [/Macintosh/, '맥']];
const guess = () => KINDS.find(([pattern]) => pattern.test(navigator.userAgent))?.[1] ?? '새 기기';

export function Pair() {
  const [code, setCode] = useState('');
  const [name, setName] = useState(guess);
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState(null);
  const send = async (event) => {
    event.preventDefault();
    if (busy || !code.trim()) return;
    setBusy(true); setWhy(null);
    // 처음부터 새로 열어야 이 기기의 열쇠로 모든 자료를 읽는다
    try { await call('/pair', { code: code.trim(), name: name.trim() || guess() }); location.reload(); } catch (error) { setWhy(error.message); setBusy(false); }
  };
  return (
    <main className="main"><div className="body">
      <form className="pair" onSubmit={send}>
        <img src="/icon.svg" alt="" width="56" height="56" />
        <h1>이 기기를 등록해 주세요</h1>
        <p className="quiet">등록한 기기에서만 열 수 있습니다. 이미 쓰고 있는 기기에서 설정 → 등록한 기기 → 새 코드 만들기를 누르고, 나온 코드를 여기에 넣어 주세요.</p>
        <TextInput label="코드" hasAutoFocus value={code} onChange={setCode} autoComplete="one-time-code" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
        <TextInput label="기기 이름" value={name} onChange={setName} />
        {why && <p className="tone-fail" role="alert">{why}</p>}
        <Button type="submit" variant="primary" label="등록하기" isLoading={busy} isDisabled={!code.trim()} />
      </form>
    </div></main>
  );
}
