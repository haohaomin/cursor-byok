// Use the repository's synthetic browser fixtures only; no management backend is needed.
async page => {
  const fixture = new URL('/__byok-api__/tests/browser/aliases.html', page.url());
  const samples = [];
  for (const locale of ['en-US', 'ru-RU']) {
    fixture.searchParams.set('locale', locale);
    fixture.hash = '/calls';
    await page.goto(fixture.href);
    await page.getByText('mock-call-001', { exact: true }).waitFor({ state: 'attached' });
    await page.evaluate(() => {
      const original = window.fetch.bind(window);
      window.fetch = async (...args) => {
        const response = await original(...args);
        const input = args[0] instanceof Request ? args[0].url : String(args[0]);
        if (new URL(input, location.href).pathname !== '/__byok-api__/api/llm-calls/mock-call-001') return response;
        const detail = await response.json();
        return Response.json({ ...detail, cursor_trace: { trace: { request_id: 'synthetic' }, artifacts: [] } });
      };
      location.hash = '/calls/mock-call-001';
    });
    const list = page.getByRole('tablist');
    await list.waitFor();
    for (const width of [820, 390, 320]) {
      await page.setViewportSize({ width, height: 558 });
      const sample = await list.evaluate(el => {
        const listBounds = el.getBoundingClientRect();
        const tabs = [...el.querySelectorAll('[role=tab]')];
        const boxes = tabs.map(tab => tab.getBoundingClientRect());
        const edge = Math.min(listBounds.right, document.documentElement.clientWidth);
        const last = boxes.at(-1);
        const hit = document.elementFromPoint(last.right - 2, last.top + last.height / 2);
        return {
          count: tabs.length, overflow: Math.max(0, ...boxes.map(box => Math.ceil(box.right - edge))),
          rows: new Set(boxes.map(box => Math.round(box.top))).size,
          lastReachable: tabs.at(-1).contains(hit),
        };
      });
      samples.push({ locale, width, ...sample });
    }
  }
  if (samples.some(s => s.count !== 5 || s.overflow > 1 || !s.lastReachable || (s.width === 820 && s.rows !== 1))) {
    throw new Error('Call detail tabs are clipped: ' + JSON.stringify(samples));
  }
  await page.getByRole('tab').last().click();
  if (await page.getByRole('tab').last().getAttribute('aria-selected') !== 'true') throw new Error('Last tab did not open.');
  return { passed: true, samples };
}
