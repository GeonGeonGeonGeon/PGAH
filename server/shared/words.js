// 글이 얼마나 비슷한지. 한국어는 조사 때문에 낱말이 그대로 겹치지 않아 두 글자씩 잘라 비교한다.
export function grams(text) {
  const out = new Set();
  for (const word of String(text ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (word.length === 1) out.add(word);
    for (let i = 0; i + 2 <= word.length; i += 1) out.add(word.slice(i, i + 2));
  }
  return out;
}

// wanted 가운데 text 에도 있는 비율
export function likeness(wanted, text) {
  if (!wanted.size) return 0;
  const own = grams(text);
  return [...wanted].filter((gram) => own.has(gram)).length / wanted.size;
}
