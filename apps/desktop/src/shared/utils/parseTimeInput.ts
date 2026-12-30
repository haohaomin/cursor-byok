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
  const part = (value: string) => value.padStart(2, "0");
  // The numeric Date constructor interprets years 0–99 as 1900–1999.
  // A four-digit ISO local timestamp keeps the explicit calendar year.
  const value = +year < 100
    ? new Date(`${year}-${part(month)}-${part(day)}T${part(hour)}:${part(minute)}:${part(second)}`)
    : new Date(+year, +month - 1, +day, +hour, +minute, +second);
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
  const yearFirst = text.match(/(?:^|[\s,])([+-]\d{6}|\d{4})(?:[-/.]|\s+)(\d+)(?:[-/.]|\s+)(\d+)(?![\d:])/);
  if (yearFirst) return !validCalendarDate(+yearFirst[1], +yearFirst[2], +yearFirst[3]);
  const yearLast = text.match(/(?:^|[\s,])(\d+)(?:[-/.]|\s+)(\d+)(?:[-/.]|\s+)(\d{2,4})(?![\d:])/);
  if (yearLast) {
    const [, first, second, third] = yearLast;
    // Preserve the platform's interpretation of ambiguous numeric dates, including
    // legacy two-digit year-first forms such as 99-02-28.
    return !validCalendarDate(+third, +first, +second)
      && !validCalendarDate(+third, +second, +first)
      && !(third.length <= 3 && validCalendarDate(+first, +second, +third));
  }
  const monthMiddle = text.match(/(?:^|[\s,])(\d+)[\s,./-]*((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)[\s,./-]*(\d+)(?![\d:])/);
  const monthFirst = text.match(/(?:^|[\s,])((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)[\s,./-]*(\d+)[\s,./-]+(\d+)(?![\d:])/);
  const named = monthMiddle ? { first: monthMiddle[1], month: monthMiddle[2], second: monthMiddle[3] }
    : monthFirst ? { first: monthFirst[2], month: monthFirst[1], second: monthFirst[3] }
    : null;
  if (named) {
    const month = ENGLISH_MONTHS.indexOf(named.month.slice(0, 3)) + 1;
    // Date.parse permits both 28 Feb 2026 and 2026 Feb 28, with either a named
    // month first or in the middle. Zero cannot denote a day, so native legacy
    // zero-year forms (e.g. Feb00 29) also use the first number as the year.
    return +named.first === 0 || +named.first > 31
      ? !validCalendarDate(+named.first, month, +named.second)
      : !validCalendarDate(+named.second, month, +named.first);
  }

  // Recognize ordinary numeric month/day shorthand only when the native
  // parser confirms that it interpreted the same syntax as a calendar day.
  // The safe mid-month probe cannot cross a month or year in any time zone.
  // Keep an optional recognized English weekday or zone prefix in that probe.
  const numericText = text.trim();
  const numericYearless = numericText.match(/^(?:(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|gmt|utc|est|edt|cst|cdt|mst|mdt|pst|pdt)(?:\s*,\s*|\s+))?(\d{1,2})(?:\s*[-/.]\s*|\s+)(\d{1,2})(?=(?:\s+\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:\s+(?:am|pm))?)?(?:\s*(?:(?:gmt|utc)(?:[+-]\d{1,2}(?::?\d{2})?)?|z|est|edt|cst|cdt|mst|mdt|pst|pdt)|\s+[+-]\d{2}:?\d{2})?\s*$)/);
  if (numericYearless) {
    const [, writtenMonth, writtenDay] = numericYearless;
    const month = +writtenMonth, day = +writtenDay;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && !validCalendarDate(2001, month, day)) {
      const safe = numericYearless[0].replace(/\d+$/, "15") + numericText.slice(numericYearless[0].length);
      const parsed = Date.parse(safe);
      if (Number.isFinite(parsed)) {
        const probe = new Date(parsed);
        if (probe.getUTCMonth() + 1 === month && probe.getUTCDate() >= 14 && probe.getUTCDate() <= 16) {
          return !validCalendarDate(probe.getUTCFullYear(), month, day);
        }
      }
    }
  }

  // The native fallback also accepts month/day text without a year. Preserve
  // shorthand month/year (such as Feb 2026), but reject impossible day numbers.
  // A following clock component must not be interpreted as a year.
  const monthDay = text.match(/(?:^|[\s,])((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)[\s,./-]*(\d+)(?![\d:])/);
  const dayMonth = text.match(/(?:^|[\s,])(\d+)[\s,./-]*((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)\.?(?![a-z])/);
  const yearless = monthDay ? { match: monthDay, month: monthDay[1], day: +monthDay[2] }
    : dayMonth ? { match: dayMonth, month: dayMonth[2], day: +dayMonth[1] }
    : null;
  if (!yearless || yearless.day < 1 || yearless.day > 31) return false;
  const month = ENGLISH_MONTHS.indexOf(yearless.month.slice(0, 3)) + 1;
  if (validCalendarDate(2001, month, yearless.day)) return false;
  if (!validCalendarDate(2000, month, yearless.day)) return true;
  // Only Feb 29 depends on the platform's implicit year. Probe a safe mid-month
  // date in the same syntax and zone rather than hardcoding an engine-specific
  // default year; even a timezone crossing midnight cannot change that year.
  const start = yearless.match.index!;
  const safe = text.slice(0, start) + yearless.match[0].replace(/\d+/, "15")
    + text.slice(start + yearless.match[0].length);
  const parsed = Date.parse(safe);
  return Number.isFinite(parsed) && !validCalendarDate(new Date(parsed).getUTCFullYear(), month, yearless.day);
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
  if (!Number.isFinite(parsed)) return null;
  // Fractional local ISO timestamps use the native fallback, but it can roll a
  // nonexistent daylight-saving clock time forward. Check the written local
  // clock just as the whole-second path does. Preserve explicit offsets and
  // native ISO 24:00 (the following midnight), and native sub-ms truncation.
  const localFraction = value.match(/^(\d{4})-(\d{2})-(\d{2})[t ](\d{2}):(\d{2}):(\d{2})\.(\d+)$/);
  if (localFraction && localFraction[4] !== "24") {
    const [, year, month, day, hour, minute, second, fraction] = localFraction;
    const date = new Date(parsed);
    if (date.getFullYear() !== +year || date.getMonth() !== +month - 1 || date.getDate() !== +day
      || date.getHours() !== +hour || date.getMinutes() !== +minute || date.getSeconds() !== +second
      || date.getMilliseconds() !== +(fraction.slice(0, 3).padEnd(3, "0"))) return null;
  }
  return parsed;
}

export function formatTimeInput(date: Date) {
  const part = (number: number) => String(number).padStart(2, "0");
  const year = date.getFullYear();
  const yearText = year >= 0 && year < 1000 ? String(year).padStart(4, "0") : String(year);
  return `${yearText}-${part(date.getMonth() + 1)}-${part(date.getDate())} ${part(date.getHours())}:${part(date.getMinutes())}`;
}
