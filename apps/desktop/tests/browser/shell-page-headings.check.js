// Use the synthetic demo index, never a configured console.
async page => {
  const demo = new URL(page.url());
  if (!demo.pathname.endsWith('/demo/index.html')) throw new Error('Open the synthetic demo page first.');
  const samples = [];
  for (const [locale, calls, aliases] of [['zh-CN', '调用', '模型组'], ['en-US', 'Calls', 'Model groups']]) {
    demo.searchParams.set('locale', locale);
    demo.hash = '/calls';
    await page.goto(demo.href);
    for (const [route, label] of [['/calls', calls], ['/model-groups', aliases], ['/calls', calls]]) {
      await page.evaluate(route => { location.hash = route; }, route);
      const main = page.getByRole('main');
      const painted = main.getByText(label, { exact: true }).and(page.locator('[class*="title"]:visible'));
      await painted.waitFor();
      const headings = main.getByRole('heading', { level: 1 });
      samples.push({
        route, locale, count: await headings.count(),
        named: await main.getByRole('heading', { level: 1, name: label, exact: true }).count(),
        box: await painted.boundingBox(),
      });
    }
  }
  if (samples.some(sample => sample.count !== 1 || sample.named !== 1 || !sample.box)) {
    throw new Error('A visible page title is missing from heading navigation: ' + JSON.stringify(samples));
  }
  return { passed: true, samples };
}
