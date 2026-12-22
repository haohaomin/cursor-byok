async page => {
  // Load the existing overview/demo fixture with en-US host chrome and America/Los_Angeles TZ.
  // All rows are invented timestamp metadata; the test never fetches a call's details.
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const fixtures = [
    { name: "Synthetic near midnight", iso: "2026-09-05T06:59:58.000Z", wall: "2026-09-04 23:59:58", offset: 420 },
    { name: "Synthetic before DST switch", iso: "2026-03-08T09:59:59.000Z", wall: "2026-03-08 01:59:59", offset: 480 },
    { name: "Synthetic after DST switch", iso: "2026-03-08T10:00:01.000Z", wall: "2026-03-08 03:00:01", offset: 420 },
  ];
  const modes = [
    { value: "en-US", label: "English", locale: "en-US", header: "Time" },
    { value: "pt-BR", label: "Português (Brasil)", locale: "pt-BR", header: "Horário" },
    { value: "ru-RU", label: "Русский", locale: "ru-RU", header: "Время" },
    { value: "zh-CN", label: "简体中文", locale: "zh-CN", header: "时间" },
    { value: "system", label: null, locale: "en-US", header: "Time" },
  ];

  await page.waitForFunction(() => !!window.overviewFixture && document.documentElement.lang === "zh-CN");
  await page.evaluate((samples) => {
    const original = window.fetch.bind(window);
    window.callTimeLocaleFixture = { reads: 0, details: 0, writes: 0 };
    window.fetch = (input, init) => {
      const request = input instanceof Request ? input : null;
      const url = new URL(request ? request.url : input, location.href);
      const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
      if (url.pathname.startsWith("/__byok-api__/api/") && method !== "GET") {
        window.callTimeLocaleFixture.writes++;
        throw new Error("The timestamp fixture does not send management writes");
      }
      if (url.pathname.startsWith("/__byok-api__/api/llm-calls/")) {
        window.callTimeLocaleFixture.details++;
        throw new Error("The timestamp fixture does not read call details");
      }
      // Seed a fake existing custom prompt so changing the display language does
      // not also trigger the unrelated automatic default-prompt-locale write.
      if (url.pathname === "/__byok-api__/api/settings/commit" && method === "GET") {
        return Promise.resolve(Response.json({
          model_id: "", prompt: "Synthetic inert setup only", prompt_locale: "en-US", default_prompt: "",
        }));
      }
      if (url.pathname === "/__byok-api__/api/llm-calls") {
        window.callTimeLocaleFixture.reads++;
        return Promise.resolve(Response.json(samples.map(({ name, iso }, index) => ({
          alias: null, call_kind: "provider_llm", route: "local_byok",
          call_id: "synthetic-call-time-" + index, run_id: "synthetic", conversation_id: "synthetic", provider_call_index: 0,
          model_hash: null, provider_type: "fixture", provider_url: "", request_type: "fixture", request_url: "",
          model_id: "synthetic", display_name: name, reasoning_effort: null, fast: null, status: "success",
          finish_reason: null, created_at_ms: Date.parse(iso), ttfb_ms: null, ttft_ms: null, ttfr_ms: null, duration_ms: null,
          input_tokens: null, output_tokens: null, total_tokens: null, cache_read_tokens: null, cache_write_tokens: null,
          reasoning_tokens: null, message_count: 0, tool_count: 0, http_status: null, error_kind: null, error_message: null, detailed: false,
        }))));
      }
      return original(input, init);
    };
  }, fixtures);

  async function useLanguage(mode) {
    await page.evaluate(() => { location.hash = "#/settings"; });
    const current = await page.locator("html").getAttribute("lang");
    const languageControl = { "en-US": "Display language", "pt-BR": "Idioma da interface",
      "ru-RU": "Язык интерфейса", "zh-CN": "界面语言" }[current];
    await page.getByRole("button", { name: languageControl, exact: true }).click();
    // The system case follows explicit Chinese, so this option is displayed in Chinese.
    const option = mode.label ?? "跟随系统";
    await page.getByRole("option", { name: option, exact: true }).click();
    await page.waitForFunction(({ value, locale }) => document.documentElement.lang === locale
      && localStorage.getItem("cursor-byok.locale") === (value === "system" ? null : value), mode);
    await page.evaluate(() => { location.hash = "#/calls"; });
    await page.getByRole("columnheader", { name: mode.header, exact: true }).waitFor();
  }

  const results = [];
  for (const mode of modes) {
    await useLanguage(mode);
    const table = page.getByRole("table").filter({ has: page.getByText(fixtures[0].name, { exact: true }) });
    await table.waitFor();
    const index = await table.getByRole("columnheader", { name: mode.header, exact: true })
      .evaluate((header) => header.cellIndex);
    assert(Number.isInteger(index) && index >= 0, "Language did not render the expected time column");
    const probe = await page.evaluate(({ locale, fixtures }) => {
      const system = navigator.language;
      const wallClock = new Intl.DateTimeFormat("en-US", {
        year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
      });
      const localTimes = fixtures.map(({ iso }) => {
        const instant = new Date(iso);
        const parts = Object.fromEntries(wallClock.formatToParts(instant).map(({ type, value }) => [type, value]));
        return {
          appropriate: instant.toLocaleString(locale),
          wall: parts.year + "-" + parts.month + "-" + parts.day + " " + parts.hour + ":" + parts.minute + ":" + parts.second,
          offset: instant.getTimezoneOffset(),
        };
      });
      return { tz: wallClock.resolvedOptions().timeZone, system, localTimes };
    }, { locale: mode.locale, fixtures });
    assert(probe.tz === "America/Los_Angeles" && probe.system === "en-US", "Incorrect Chromium fixture locale/timezone");
    for (let sample = 0; sample < fixtures.length; sample++) {
      const fixture = fixtures[sample];
      const row = table.getByRole("row").filter({ has: page.getByText(fixture.name, { exact: true }) });
      await row.waitFor();
      const seen = (await row.getByRole("cell").nth(index).innerText()).trim();
      const { appropriate, wall, offset } = probe.localTimes[sample];
      assert(wall === fixture.wall && offset === fixture.offset, "Fixture midnight/DST control is invalid");
      results.push({ mode: mode.value, sample: fixture.name, iso: fixture.iso, wall, seen, appropriate, pass: seen === appropriate });
    }
  }
  const requests = await page.evaluate(() => window.callTimeLocaleFixture);
  assert(requests.reads > 0 && requests.writes === 0 && requests.details === 0, "Test fixture boundaries were not respected");
  const failures = results.filter(result => !result.pass);
  return { passed: failures.length === 0, matching: results.length - failures.length, total: results.length, requests, results };
}
