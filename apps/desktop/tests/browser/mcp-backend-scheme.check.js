async page => {
  const base = new URL(page.url()); base.hash = '/mcp'; base.search = '?locale=zh-CN';
  await page.goto(base.href);
  await page.getByRole('button', { name: '添加后端', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '添加 MCP 后端', exact: true });
  await editor.getByRole('textbox', { name: '后端名称', exact: true }).fill('scheme-test');
  const address = editor.getByRole('textbox', { name: 'Streamable HTTP 地址', exact: true });
  const save = editor.getByRole('button', { name: '保存', exact: true });
  const test = editor.getByRole('button', { name: '测试连接', exact: true });
  const mixed = 'HtTpS://example.invalid:8443/Mcp?label=KeepCase';
  const cases = [
    ['https://example.invalid:8443/Mcp?label=KeepCase', true],
    ['HTTP://127.0.0.1:8000/Mcp', true],
    ['HTTPS://example.invalid/Mcp', true],
    ['', false], ['example.invalid/Mcp', false], ['ftp://example.invalid/Mcp', false],
    ['httpsx://example.invalid/Mcp', false], [mixed, true],
  ];
  const mismatches = [];
  for (const [url, expected] of cases) {
    await address.fill(url);
    const [saveEnabled, testEnabled] = await Promise.all([save.isEnabled(), test.isEnabled()]);
    if (saveEnabled !== expected || testEnabled !== expected) {
      mismatches.push({ url, expected, saveEnabled, testEnabled });
    }
  }
  if (mismatches.length) throw new Error('MCP scheme gate: ' + JSON.stringify(mismatches));
  await save.click();
  await editor.waitFor({ state: 'hidden' });
  const saved = await page.evaluate(() => window.mcpFixture.writes.map(w => w.backends[0]?.url));
  if (saved.length !== 1 || saved[0] !== mixed) throw new Error('Unexpected saved draft: ' + JSON.stringify(saved));
  if (await page.evaluate(() => window.mcpFixture.tests.length !== 0)) throw new Error('Unexpected connection test');
  return { checked: cases.length, saved: 1, connectionTests: 0 };
}
