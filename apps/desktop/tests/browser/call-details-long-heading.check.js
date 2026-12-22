// Start on /__byok-api__/demo/index.html#/calls; only the two synthetic demo records are changed.
async page => {
  await page.getByText('mock-call-001', { exact: true }).waitFor({ state: 'attached' });
  const names = { 'mock-call-001': 'Model' + 'Group42'.repeat(15), 'mock-call-002': 'Short model' };
  await page.evaluate(names => {
    const original = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const response = await original(...args);
      const input = args[0] instanceof Request ? args[0].url : String(args[0]);
      const path = new URL(input, location.href).pathname;
      const id = path.substring(path.lastIndexOf('/') + 1);
      if (!path.startsWith('/__byok-api__/api/llm-calls/') || !(id in names)) return response;
      const detail = await response.json();
      return Response.json({ ...detail, call: { ...detail.call, display_name: names[id] } });
    };
  }, names);
  const samples = [];
  for (const width of [820, 390]) {
    await page.setViewportSize({ width, height: 558 });
    for (const [id, name] of Object.entries(names)) {
      await page.evaluate(id => { location.hash = '/calls/' + id; }, id);
      const heading = page.getByRole('heading', { name, exact: true, level: 1 });
      await heading.waitFor();
      const layout = await heading.evaluate(el => {
        const box = el.getBoundingClientRect();
        const text = document.createRange(); text.selectNodeContents(el);
        const lines = Array.from(text.getClientRects());
        return {
          lines: lines.length,
          overflow: Math.max(0, ...lines.map(line => Math.ceil(line.right - box.right))),
        };
      });
      samples.push({ width, id, ...layout });
    }
  }
  if (samples.some(x => x.overflow > 1 || (x.id === 'mock-call-002' && x.lines !== 1))) {
    throw new Error('Call detail heading clipped or unexpectedly wrapped: ' + JSON.stringify(samples));
  }
  return { passed: true, samples };
}
