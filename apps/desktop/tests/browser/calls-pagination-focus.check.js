// Run with Playwright on /__byok-api__/demo/index.html#/calls (24 synthetic calls).
async page => {
  await page.getByText('mock-call-001', { exact: true }).waitFor({ state: 'attached' });
  const seen = [];
  for (const [action, pageNumber] of [['下一页', 2], ['上一页', 1], ['最后一页', 2], ['第一页', 1]]) {
    const button = page.getByRole('button', { name: action, exact: true });
    await button.focus();
    await page.keyboard.press('Enter');
    const indicator = page.getByText('第 ' + pageNumber + ' / 2 页', { exact: true });
    await indicator.waitFor();
    seen.push({ action, disabled: await button.isDisabled(),
      focus: await indicator.evaluate(el => el === document.activeElement ? 'page' : document.activeElement?.tagName) });
  }
  if (seen.some(result => !result.disabled || result.focus !== 'page')) {
    throw new Error('Pagination lost keyboard focus at a boundary: ' + JSON.stringify(seen));
  }
  await page.getByRole('button', { name: '下一页', exact: true }).click();
  const lastPage = page.getByText('第 2 / 2 页', { exact: true });
  if (await lastPage.evaluate(el => el === document.activeElement)) throw new Error('Pointer activation moved focus to the page indicator.');
  // A poll refreshes fields in place. Until the reader returns to page one,
  // newly arrived calls must not change the pinned page count or its focus.
  const first = page.getByRole('button', { name: '第一页', exact: true });
  await first.focus();
  await page.evaluate(() => {
    const original = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const response = await original(...args);
      const input = args[0] instanceof Request ? args[0].url : String(args[0]);
      if (new URL(input, location.href).pathname === '/__byok-api__/api/llm-calls') {
        const rows = await response.clone().json();
        const extra = rows.map(row => ({ ...row, call_id: 'extra-' + row.call_id }));
        rows[20].display_name = 'Updated historical call';
        return Response.json([...extra, ...rows]);
      }
      return response;
    };
    window.dispatchEvent(new Event('focus'));
  });
  await page.getByText('Updated historical call', { exact: true }).waitFor();
  if (!await lastPage.isVisible()) throw new Error('A background refresh changed the historical page count.');
  if (!await first.evaluate(el => el === document.activeElement)) throw new Error('A background refresh stole focus.');
  await page.keyboard.press('Enter');
  await page.getByText('第 1 / 3 页', { exact: true }).waitFor();
  await page.getByText('extra-mock-call-001', { exact: true }).waitFor({ state: 'attached' });
  const next = page.getByRole('button', { name: '下一页', exact: true });
  await next.focus();
  await page.keyboard.press('Space');
  await page.getByText('第 2 / 3 页', { exact: true }).waitFor();
  if (!await next.evaluate(el => el === document.activeElement)) throw new Error('An enabled pagination button lost focus.');
  return { passed: true, seen };
}
