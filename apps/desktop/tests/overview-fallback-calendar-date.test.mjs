import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTimeInput } from "../src/shared/utils/parseTimeInput.ts";

const nativeTimestamp = input => {
  const parsed = Date.parse(input);
  return Number.isFinite(parsed) ? parsed : null;
};

test("reject impossible dates written in accepted numeric/RFC formats", () => {
  for (const input of [
    "2026-02-30 10:00 GMT",
    "2026-02-30Z",
    "2026/02/30Z",
    "02/30/2026Z",
    "2026-02-30GMT",
    "2026/02/30GMT",
    "Feb 30 2026Z",
    "Tue, 30 Feb 2026Z",
    "2026.02.30 GMT",
    "2026-02-30 10:00 UTC",
    "2026/02/30 10:00 GMT",
    "2026-04-31 12:00 PST",
    "2025-02-29 10:00 GMT",
    "2026-02-30T10:00:00Z",
    "+002026-02-30T10:00:00Z",
    "Feb 30, 2026 10:00 GMT",
    "Tue, 30 Feb 2026 10:00:00 GMT",
    "2026 Feb 30 10:00 GMT",
    "02/30/2026 10:00 GMT",
    "99-02-30 GMT",
    "02/30/26 GMT",
    "04/31/2026 10:00 GMT",
    "30 February 2026 GMT",
    "2026-02-030 GMT",
    "2026-002-30 GMT",
    "Feb 030, 2026 GMT",
    "Tue, 030 Feb 2026 GMT",
    "GMT 2026-02-30",
    "(GMT) 2026-02-30",
    "30-FEB-2026 GMT",
    "Feb-30-2026 GMT",
    "2026-Feb-30 GMT",
    "Feb 2026 30 GMT",
  ]) {
    assert.equal(parseTimeInput(input), null, input);
  }
});

test("valid zone, leap day, RFC, local and relative paths stay unchanged", () => {
  for (const input of [
    "2024-02-29 10:00 GMT",
    "99-02-28 GMT",
    "70/02/28 GMT",
    "49-02-28 GMT",
    "2024-02-29Z",
    "2024-02-29GMT",
    "Feb 29 2024Z",
    "02/29/2024Z",
    "2024/02/29 10:00 UTC",
    "Feb 29, 2024 10:00 GMT",
    "Thu, 29 Feb 2024 10:00:00 GMT",
    "2024 Feb 29 10:00 GMT",
    "02/29/2024 10:00 GMT",
    "2024-02-29T10:00:00.123+08:00",
    "2024-02-29T23:30:15.007-03:30",
    "2024-02-29T24:00:00Z",
    "0000-02-29T00:00:00Z",
    "Fri, 18 Dec 2026 15:00:00 GMT",
    "2026-02-28 10:00 GMT",
    "GMT 2026-02-28",
    "(GMT) 2026-02-28",
    "2026-002-28 GMT",
    "Feb 028, 2026 GMT",
    "2026-Feb-28 GMT",
    "Feb 2026 28 GMT",
  ]) {
    assert.equal(parseTimeInput(input), nativeTimestamp(input), input);
  }
  const now = new Date("2026-12-18T15:00:00Z");
  assert.equal(parseTimeInput("1小时前", now), +now - 3_600_000);
  assert.equal(parseTimeInput("há 1 hora", now), +now - 3_600_000);
  assert.equal(parseTimeInput(String(+now), now), +now);
  assert.equal(parseTimeInput("2024/02/29 09:32", now), +new Date(2024, 1, 29, 9, 32));
});

test("calendar validation preserves generated valid dates and rejects all generated overflow days", () => {
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const pad = n => String(n).padStart(2, "0");
  const variants = (year, month, day) => {
    const yy = String(year), mm = pad(month), dd = pad(day), name = names[month - 1];
    return [
      `${yy}-${mm}-${dd}T10:00:00Z`, `${yy}-${mm}-${dd} 10:00 GMT`, `${yy}/${mm}/${dd} 10:00 UTC`,
      `${yy}.${mm}.${dd} GMT`, `${yy}-${mm}-${dd}Z`, `${yy}-${mm}-${dd}GMT`, `${mm}/${dd}/${yy} 10:00 GMT`,
      `${name} ${day}, ${yy} 10:00 GMT`, `Tue, ${day} ${name} ${yy} 10:00:00 GMT`, `${yy} ${name} ${day} 10:00 GMT`,
      `${yy}-${mm}-${dd} 24:00 GMT`, `${yy}-${mm}-${dd}T23:30:15.007-03:30`,
    ];
  };
  for (const year of [1900, 1999, 2000, 2024, 2025, 2026, 2100]) for (let month = 1; month <= 12; month++) {
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    for (const day of [1, 15, last]) for (const input of variants(year, month, day)) {
      assert.equal(parseTimeInput(input), nativeTimestamp(input), input);
    }
    for (let day = last + 1; day <= 31; day++) for (const input of variants(year, month, day)) {
      assert.equal(parseTimeInput(input), null, input);
    }
  }
  for (const shortYear of [49, 50, 69, 70, 99]) for (let month = 1; month <= 12; month++) {
    const year = shortYear >= 50 ? 1900 + shortYear : 2000 + shortYear;
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    for (const day of [1, last]) {
      const input = `${shortYear}-${pad(month)}-${pad(day)} GMT`;
      assert.equal(parseTimeInput(input), nativeTimestamp(input), input);
    }
    for (let day = last + 1; day <= 31; day++) {
      const input = `${shortYear}-${pad(month)}-${pad(day)} GMT`;
      assert.equal(parseTimeInput(input), null, input);
    }
  }
});

test("space-separated dates and yearless named dates do not silently roll forward", () => {
  for (const input of [
    "2026 02 30 GMT",
    "2026 02 30 10:00 GMT",
    "02 30 2026 12:00 GMT",
    "2026 04 31 12:00 UTC",
    "2025 02 29 10:00 PST",
    "2026-02 30 GMT",
    "2026 02/30 GMT",
    "Feb 30 GMT",
    "30 Feb GMT",
    "Feb 30 10:00 GMT",
    "Feb, 30 GMT",
    "30, Feb GMT",
    "Feb 30, 10:00 GMT",
    "30-Feb GMT",
    "Apr 31 12:00 GMT-0330",
    "June 31 GMT",
    "12:00 GMT April 31",
    "Feb, 30, 2026 GMT",
    "30, Feb 2026 GMT",
  ]) {
    assert.equal(parseTimeInput(input), null, input);
  }
  for (const input of [
    "2026 02 28 GMT",
    "2026 02 28 10:00 GMT",
    "02 28 2026 12:00 GMT",
    "2024 02 29 10:00 GMT",
    "02 29 2024 12:00 GMT",
    "2024 02 29 24:00 GMT",
    "99 02 28 GMT",
    "49 02 28 GMT",
    "Feb 28 GMT",
    "28 Feb GMT",
    "Feb 28 10:00 GMT",
    "Feb, 28 GMT",
    "28, Feb GMT",
    "Feb 28, 10:00 GMT",
    "28-Feb GMT",
    "April 30 12:00 GMT-0330",
    "June 30 GMT",
    "12:00 GMT April 30",
    "Feb, 29, 2024 GMT",
    "29, Feb 2024 GMT",
    "Feb 0 GMT",
    "Feb 49 GMT",
    "Feb 2026 GMT",
  ]) {
    const expected = nativeTimestamp(input);
    assert.notEqual(expected, null, "Fixture requires a native fallback date: " + input);
    assert.equal(parseTimeInput(input), expected, input);
  }
  // The implicit year belongs to the native parser, not the app's current
  // year. Probe a safe date in the same syntax for the leap-day boundary.
  for (const [safe, leap] of [
    ["Feb 15 GMT", "Feb 29 GMT"],
    ["15 Feb GMT", "29 Feb GMT"],
    ["Feb 15 12:00 GMT", "Feb 29 12:00 GMT"],
    ["15 Feb 12:00 GMT-0330", "29 Feb 12:00 GMT-0330"],
  ]) {
    const year = new Date(nativeTimestamp(safe)).getUTCFullYear();
    const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    assert.equal(parseTimeInput(leap), leapYear ? nativeTimestamp(leap) : null, leap);
  }
});

test("extended fallback forms preserve valid dates across months and time zones", () => {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const pad = n => String(n).padStart(2, "0");
  for (const year of [1900, 2000, 2024, 2025, 2026, 2100]) for (let month = 1; month <= 12; month++) {
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const variants = day => [
      `${year} ${pad(month)} ${pad(day)}`,
      `${pad(month)} ${pad(day)} ${year}`,
      `${months[month - 1]}, ${day}, ${year}`,
      `${day}, ${months[month - 1]} ${year}`,
    ];
    for (let day of [1, 15, last]) for (const form of variants(day)) for (const zone of ["GMT", "GMT-0330"]) {
      const input = form + " 12:03:04 " + zone;
      const expected = nativeTimestamp(input);
      assert.notEqual(expected, null, "Fixture requires a native fallback date: " + input);
      assert.equal(parseTimeInput(input), expected, input);
    }
    for (let day = last + 1; day <= 31; day++) for (const form of variants(day)) for (const zone of ["GMT", "GMT-0330"]) {
      const input = form + " 12:03:04 " + zone;
      assert.equal(parseTimeInput(input), null, input);
    }
  }
  for (let month = 1; month <= 12; month++) {
    const name = months[month - 1];
    const implicitYear = new Date(nativeTimestamp(name + " 15 GMT")).getUTCFullYear();
    const last = new Date(Date.UTC(implicitYear, month, 0)).getUTCDate();
    for (let day = 1; day <= 31; day++) for (const form of [`${name} ${day}`, `${day} ${name}`]) for (const time of [" GMT", " 12:00 GMT-0330"]) {
      const input = form + time;
      assert.equal(parseTimeInput(input), day <= last ? nativeTimestamp(input) : null, input);
    }
  }
});

test("yearless numeric fallback validates the written month/day without changing legacy parsing", () => {
  const pad = n => String(n).padStart(2, "0");
  let observed = 0;
  for (const separator of ["/", "-", ".", " "]) {
    for (const suffix of ["", " GMT", " UTC", " 12:30 GMT", " 00:00 +0800", " 24:00 GMT", " 12:00 PST"]) {
      for (let month = 1; month <= 12; month++) {
        const safe = nativeTimestamp(pad(month) + separator + "15" + suffix);
        if (safe === null) continue;
        const probe = new Date(safe);
        // Only qualify syntax which the native parser interprets as a calendar
        // day in the named month; other legacy syntax is outside this check.
        if (probe.getUTCMonth() + 1 !== month || probe.getUTCDate() < 14 || probe.getUTCDate() > 16) continue;
        const monthEnd = new Date(0);
        monthEnd.setUTCFullYear(probe.getUTCFullYear(), month, 0);
        for (let day = 1; day <= 31; day++) {
          const input = pad(month) + separator + pad(day) + suffix;
          assert.equal(parseTimeInput(input), day <= monthEnd.getUTCDate() ? nativeTimestamp(input) : null, input);
          observed++;
        }
      }
    }
  }
  assert.ok(observed > 0, "native parser did not expose any tested yearless numeric calendar syntax");
  // Existing explicit-year, named month/year and ambiguous short-year parsing stays intact.
  for (const input of [
    "02/29/00 GMT", "02/29/04 GMT", "02/29/2024 GMT", "99-02-28 GMT",
    "49-02-28 GMT", "70/02/28 GMT", "Feb 0 GMT", "Feb 49 GMT", "Feb 2026 GMT",
    "2024-02-29T24:00:00Z", "2024-02-29T10:00:00.123+08:00",
  ]) assert.equal(parseTimeInput(input), nativeTimestamp(input), input);
});

test("named month punctuation and adjacent digits reject overflow without changing valid native dates", () => {
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const verify = (input, valid) => {
    const expected = valid ? nativeTimestamp(input) : null;
    if (valid) assert.notEqual(expected, null, "Fixture requires the native fallback date: " + input);
    assert.equal(parseTimeInput(input), expected, input);
  };
  for (const year of [1900, 1999, 2000, 2024, 2025, 2026, 2100]) for (let month = 1; month <= 12; month++) {
    const name = names[month - 1], last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    for (const day of new Set([1, 15, last, ...Array.from({ length: 31 - last }, (_, i) => last + i + 1)])) {
      for (const input of [
        `${name}. ${day}, ${year} GMT`, `${day} ${name}. ${year} GMT`, `${year} ${name}. ${day} GMT`, `${name}. ${year} ${day} GMT`,
        `${name}.${day} ${year}`, `${year} ${name}.${day}`, `${name}.${day}, ${year} 12:03:04 GMT-0330`,
        `${name}.${day}.${year}`, `${day}.${name}.${year}`, `${year}.${name}.${day}`, `${name}.${year}.${day}`,
        `${day}${name}.${year}`, `${year}${name}.${day}`, `${name}${day} ${year}`,
        `${day}${name}${year}`, `${year}${name}${day}`, `${name}${day}, ${year} 10:00 GMT`,
      ]) verify(input, day <= last);
    }
  }
  for (const [index, name] of names.entries()) {
    const safe = nativeTimestamp(name + ".15 GMT");
    assert.notEqual(safe, null, "Fixture requires the native yearless date: " + name);
    const year = new Date(safe).getUTCFullYear(), last = new Date(Date.UTC(year, index + 1, 0)).getUTCDate();
    for (let day = 1; day <= 31; day++) {
      for (const input of [
        `${name}.${day} GMT`, `${day}.${name}. GMT`, `${name}. ${day} GMT`, `${day} ${name}. GMT`,
        `${name}.${day} 12:00 GMT-0330`, `${name}${day} GMT`, `${day}${name} GMT`,
      ]) verify(input, day <= last);
    }
  }
  for (const input of [
    "Feb.2026", "Feb2026", "Feb. 2026 GMT", "Feb.0 GMT", "Feb.49 GMT", "Feb. 28, 2026", "Feb.29 2024",
    "September.30,2026", "Sept.30,2026", "Feb.28 2026 24:00 GMT", "2026-Feb.28", "Feb. 15 12:00 GMT", "28Feb.2026 GMT",
  ]) verify(input, true);
});

test("legacy zero-year named dates keep the native leap-year interpretation", () => {
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  // In native legacy English dates, a leading zero may denote year 2000,
  // not a written day zero. Preserve that spelling, including adjacency and
  // abbreviation punctuation, while rejecting actual overflowing days.
  for (const year of ["0", "00", "0000"]) for (const [index, name] of names.entries()) {
    const last = new Date(Date.UTC(2000, index + 1, 0)).getUTCDate();
    for (let day = 1; day <= 31; day++) for (const input of [
      `${name}${year} ${day} GMT`, `${year}${name}${day} GMT`,
      `${name}.${year} ${day} GMT`, `${year}${name}.${day} GMT`,
      `${name} ${year} ${day} GMT`, `${year} ${name} ${day} GMT`,
    ]) {
      const expected = day <= last ? nativeTimestamp(input) : null;
      if (day <= last) assert.notEqual(expected, null, "Fixture requires a native zero-year date: " + input);
      assert.equal(parseTimeInput(input), expected, input);
    }
  }
});

test("recognized weekday and zone prefixes do not bypass yearless numeric calendar validation", () => {
  const pad = n => String(n).padStart(2, "0");
  let checked = 0;
  for (const prefix of ["Tue, ", "Mon ", "Tuesday,", "Thursday ", "GMT ", "UTC ", "PST ", "GMT, "]) {
    for (const separator of ["/", "-", ".", " "]) {
      for (const suffix of ["", " GMT", " 12:30 UTC"]) {
        for (const month of [2, 4, 12]) {
          const syntax = day => prefix + pad(month) + separator + pad(day) + suffix;
          const safe = nativeTimestamp(syntax(15));
          if (safe === null) continue;
          const probe = new Date(safe);
          // Only validate when the native parser accepts this exact syntax as a
          // calendar day in the written month. Weekday consistency is not a rule.
          if (probe.getUTCMonth() + 1 !== month || probe.getUTCDate() < 14 || probe.getUTCDate() > 16) continue;
          const monthEnd = new Date(0);
          monthEnd.setUTCFullYear(probe.getUTCFullYear(), month, 0);
          for (const day of [1, 28, 29, 30, 31]) {
            const input = syntax(day);
            assert.equal(parseTimeInput(input), day <= monthEnd.getUTCDate() ? nativeTimestamp(input) : null, input);
            checked++;
          }
        }
      }
    }
  }
  assert.ok(checked > 0, "native parser did not expose any recognized prefixed calendar syntax");
  for (const input of ["2/30 GMT", "(test) 2/30 GMT", "(test) Tue, 2/30 GMT"]) {
    assert.equal(parseTimeInput(input), null, input);
  }
  for (const input of ["2/28 GMT", "(test) 2/28 GMT", "Mon, 2/28 GMT", "GMT 99-02-28",
    "Tue, 02/29/2024 GMT", "02/29/00 GMT", "Feb 49 GMT"]) {
    assert.equal(parseTimeInput(input), nativeTimestamp(input), input);
  }
});
