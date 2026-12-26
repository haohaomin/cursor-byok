const RELATIVE_UNIT_MS: Record<string, number> = {
  分: 60_000,
  分钟: 60_000,
  min: 60_000,
  mins: 60_000,
  minute: 60_000,
  minutes: 60_000,
  minuto: 60_000,
  小时: 60 * 60_000,
  h: 60 * 60_000,
  hour: 60 * 60_000,
  hours: 60 * 60_000,
  hora: 60 * 60_000,
  天: 24 * 60 * 60_000,
  d: 24 * 60 * 60_000,
  day: 24 * 60 * 60_000,
  days: 24 * 60 * 60_000,
  dia: 24 * 60 * 60_000,
  周: 7 * 24 * 60 * 60_000,
  w: 7 * 24 * 60 * 60_000,
  week: 7 * 24 * 60 * 60_000,
  weeks: 7 * 24 * 60 * 60_000,
  semana: 7 * 24 * 60 * 60_000,
};

function localDate(parts: RegExpMatchArray) {
  const [, year, month, day, hour = "0", minute = "0", second = "0"] = parts;
  const value = new Date(+year, +month - 1, +day, +hour, +minute, +second);
  return value.getFullYear() === +year
    && value.getMonth() === +month - 1
    && value.getDate() === +day
    && value.getHours() === +hour
    && value.getMinutes() === +minute
    && value.getSeconds() === +second
    ? value.getTime()
    : null;
}

function validCalendarDate(year: number, month: number, day: number) {
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthLengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day >= 1 && day <= (monthLengths[month - 1] ?? 0);
}

const ENGLISH_MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function hasImpossibleCalendarDate(value: string) {
  // Date.parse normalizes overflowing days in several accepted non-ISO forms,
  // including explicit GMT/UTC dates and RFC-style text. Validate the written day
  // independently of the eventual timezone conversion.
  // Date.parse ignores parenthesized comments and accepts zone/weekday prefixes.
  const text = value.replace(/\([^)]*\)/g, " ");
  const yearFirst = text.match(/(?:^|[\s,])([+-]\d{6}|\d{4})[-/.](\d+)[-/.](\d+)(?!\d)/);
  if (yearFirst) return !validCalendarDate(+yearFirst[1], +yearFirst[2], +yearFirst[3]);
  const yearLast = text.match(/(?:^|[\s,])(\d+)[-/.](\d+)[-/.](\d{2,4})(?!\d)/);
  if (yearLast) {
    const [, first, second, third] = yearLast;
    // Preserve the platform's interpretation of ambiguous numeric dates, including
    // legacy two-digit year-first forms such as 99-02-28.
    return !validCalendarDate(+third, +first, +second)
      && !validCalendarDate(+third, +second, +first)
      && !(third.length <= 3 && validCalendarDate(+first, +second, +third));
  }
  const monthMiddle = text.match(/(?:^|[\s,])(\d+)[\s/-]+((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)[\s,/-]+(\d+)(?!\d)/);
  const monthFirst = text.match(/(?:^|[\s,])((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)[\s/-]+(\d+)[\s,/-]+(\d+)(?!\d)/);
  const named = monthMiddle ? { first: monthMiddle[1], month: monthMiddle[2], second: monthMiddle[3] }
    : monthFirst ? { first: monthFirst[2], month: monthFirst[1], second: monthFirst[3] }
    : null;
  if (!named) return false;
  const month = ENGLISH_MONTHS.indexOf(named.month.slice(0, 3)) + 1;
  // Date.parse permits both 28 Feb 2026 and 2026 Feb 28, with either a named
  // month first or in the middle. A first number >31 unambiguously denotes a year.
  return +named.first > 31
    ? !validCalendarDate(+named.first, month, +named.second)
    : !validCalendarDate(+named.second, month, +named.first);

}

export function parseTimeInput(input: string, now = new Date()): number | null {
  const value = input.trim().toLowerCase();
  if (!value) return null;
  if (value === "现在" || value === "now" || value === "agora") return now.getTime();

  if (value === "今天" || value === "today") {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    return start.getTime();
  }
  if (value === "昨天" || value === "yesterday") {
    const start = new Date(now);
    start.setDate(start.getDate() - 1);
    start.setHours(0, 0, 0, 0);
    return start.getTime();
  }

  const relative = value.match(/^(\d+(?:\.\d+)?)\s*(分钟|分|mins?|minutes?|min|小时|hours?|h|天|days?|d|周|weeks?|w)\s*(?:前|ago)$/);
  if (relative) return now.getTime() - Number(relative[1]) * RELATIVE_UNIT_MS[relative[2]];

  const portuguese = value.match(/^há\s+(\d+(?:[.,]\d+)?)\s+(minuto|hora|dia|semana)s?$/);
  if (portuguese) {
    const duration = Number(portuguese[1].replace(",", ".")) * RELATIVE_UNIT_MS[portuguese[2]];
    const timestamp = now.getTime() - duration;
    return new Date(timestamp).getTime() === timestamp ? timestamp : null;
  }

  if (/^\d{10}$/.test(value)) return Number(value) * 1_000;
  if (/^\d{13}$/.test(value)) return Number(value);

  const normalized = value
    .replace(/年|\//g, "-")
    .replace(/月/g, "-")
    .replace(/日/g, " ")
    .replace(/时/g, ":")
    .replace(/分(?=\d)/g, ":")
    .replace(/分/g, "")
    .replace(/秒/g, "")
    .trim();
  const local = normalized.match(/^(\d{4})[-.](\d{1,2})[-.](\d{1,2})(?:[ t]+(\d{1,2})(?::(\d{1,2}))?(?::(\d{1,2}))?)?$/);
  if (local) return localDate(local);

  if (hasImpossibleCalendarDate(value)) return null;

  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatTimeInput(date: Date) {
  const part = (number: number) => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${part(date.getMonth() + 1)}-${part(date.getDate())} ${part(date.getHours())}:${part(date.getMinutes())}`;
}
