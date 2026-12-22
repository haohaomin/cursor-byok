// Run against the synthetic demo at /__byok-api__/demo/index.html#/calls.
async page => {
  const demo = new URL(page.url());
  if (!demo.pathname.endsWith('/demo/index.html')) throw new Error('Open the synthetic demo first.');
  const samples = [];
  for (const [locale, label] of [['zh-CN', '每页条数'], ['en-US', 'Items per page']]) {
    demo.searchParams.set('locale', locale);
    demo.hash = '/calls';
    await page.goto(demo.href);
    await page.getByText('mock-call-001', { exact: true }).waitFor({ state: 'attached' });
    const size = page.getByRole('button', { name: label, exact: true });
    for (const width of [820, 560, 480, 390]) {
      await page.setViewportSize({ width, height: 558 });
      const sample = await size.evaluate(sizeButton => {
        const pager = sizeButton.closest('[class*="controls"]').parentElement;
        const box = pager.getBoundingClientRect();
        const controls = [...pager.querySelectorAll('button')];
        const clipping = controls.map(el => {
          const r = el.getBoundingClientRect();
          const hit = document.elementFromPoint((r.left + r.right)/2, (r.top + r.bottom)/2);
          return { name: el.getAttribute('aria-label'), clipped: Math.max(0, Math.round(box.left-r.left), Math.round(r.right-box.right)), hit: el.contains(hit) };
        });
        return { clipping, rows: new Set(controls.map(el => Math.round(el.getBoundingClientRect().top))).size };
      });
      samples.push({ locale, width, ...sample });
    }
  }
  if (samples.some(s => s.clipping.length !== 5 || s.clipping.some(x => x.clipped > 1 || !x.hit) || (s.width === 820 && s.rows !== 1))) {
    throw new Error('Pagination controls cannot be reached: ' + JSON.stringify(samples));
  }
  await page.getByRole('button', { name: 'Items per page', exact: true }).click();
  await page.getByRole('listbox').waitFor();
  return { passed: true, samples };
}
