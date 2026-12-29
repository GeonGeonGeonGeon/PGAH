// 한도 안내 글의 충전 시각 읽기: 'resets 6pm (Asia/Seoul)', 'resets Dec 30, 9:30am (UTC)', 'reached|1798372800', 'try again in 2 hours 5 minutes'
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// 그 시간대의 벽시계 시각 → UTC 밀리초
function zoned(parts, timeZone) {
  const guess = Date.UTC(...parts);
  const shown = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
    .formatToParts(guess).map(({ type, value }) => [type, Number(value)]));
  return guess - (Date.UTC(shown.year, shown.month - 1, shown.day, shown.hour, shown.minute) - guess);
}
function today(now, timeZone) {
  const [year, month, day] = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now).split('-').map(Number);
  return [year, month - 1, day];
}

// 충전 시각 바로 뒤에 읽은 글은 방금 지난 그 시각을 말한다. 다음 날로 보면 하루를 더 기다린다. 지난 시각을 받은 limits.js 는 시각을 모르는 것으로 보고 하나씩 시험한다
const JUST_PASSED_MS = 10 * 60_000;

export function parseReset(text, now) {
  const epoch = text.match(/\|(\d{10})\b/);
  if (epoch) return Number(epoch[1]) * 1000;
  const span = text.match(/(?:try again|resets?) in\s+((?:\d+\s*(?:d|h|m|s)[a-z]*[\s,]*(?:and\s+)?)+)/i);
  if (span) {
    const unit = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000 };
    return now + [...span[1].matchAll(/(\d+)\s*([dhms])/gi)].reduce((sum, [, count, name]) => sum + Number(count) * unit[name.toLowerCase()], 0);
  }
  const match = text.match(/(?:resets?|try again)\s+(?:at\s+|on\s+)?(?:([A-Z][a-z]{2})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?(?:,|\s+at)?\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?:\s*\(([\w/+-]+)\))?/i);
  if (!match) return null;
  const [, monthName, day, year, hour, minute, half, zone] = match;
  const timeZone = zone && Intl.supportedValuesOf('timeZone').concat('UTC').includes(zone) ? zone : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const hours = half ? (Number(hour) % 12) + (half.toLowerCase() === 'pm' ? 12 : 0) : Number(hour);
  const [thisYear, thisMonth, thisDay] = today(now, timeZone);
  if (monthName) {
    const month = MONTHS.indexOf(monthName.toLowerCase());
    if (month < 0) return null;
    const inYear = (value) => zoned([value, month, Number(day), hours, Number(minute ?? 0)], timeZone);
    return year ? inYear(Number(year)) : [-1, 0, 1].map((shift) => inYear(thisYear + shift)).find((at) => at >= now - 86_400_000);
  }
  // 자정이나 해가 막 바뀌었으면 방금 지난 시각은 어제나 지난해의 것이다. 앞의 것부터 본다
  return [-1, 0, 1].map((shift) => zoned([thisYear, thisMonth, thisDay + shift, hours, Number(minute ?? 0)], timeZone)).find((at) => at > now - JUST_PASSED_MS);
}
