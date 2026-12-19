// Regression for a real form inside the application’s cached virtual settings section.
// Use the cursor-prompts fixture’s synthetic management service; no prices are saved.
async page => {
  const check = (value, text) => { if (!value) throw new Error(text); };
  const url = new URL('/__byok-api__/tests/browser/cursor-prompts.html#/settings', page.url());
  await page.goto(url.href);
  await page.setViewportSize({ width: 820, height: 558 });
  const form = page.getByText('Token 定价', { exact: true }).locator('xpath=ancestor::section[1]');
  const edit = form.getByRole('button', { name: '编辑', exact: true });
  const input = form.getByRole('spinbutton', { name: '输入价格（$/1M）', exact: true });
  await edit.click();
  const original = await input.inputValue();
  const draft = original === '17.125' ? '19.25' : '17.125';
  await input.fill(draft);
  await input.evaluate(el => {
    window.pricingInputBefore = el;
    window.settingsCacheBefore = el.closest('[data-cache-key]');
    window.pricingWrites = 0;
    const previous = window.fetch;
    window.fetch = (input, init) => {
      const location = input instanceof Request ? input.url : String(input);
      const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
      if (location.includes('pricing') && method !== 'GET') window.pricingWrites++;
      return previous(input, init);
    };
  });
  const away = page.getByRole('link', { name: '数据概览', exact: true });
  const back = page.getByRole('link', { name: '系统设置', exact: true });
  await away.click();
  await page.waitForFunction(() => !window.settingsCacheBefore.isConnected &&
    window.settingsCacheBefore.getBoundingClientRect().height === 0);
  // Let the inactive view complete its asynchronous geometry notification.
  await page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
  await back.click();
  await page.getByText('Token 定价', { exact: true }).waitFor();
  check(await input.count() === 1, 'A zero-height visit to the cached settings route closed the pricing editor');
  check(await input.inputValue() === draft, 'A cached form lost the unsaved price draft');
  check(await input.evaluate(el => el === window.pricingInputBefore &&
    el.closest('[data-cache-key]') === window.settingsCacheBefore),
    'The cache container survived but its mounted field was replaced');
  // Tab still leaves the restored field normally; a cached route must not trap keyboard focus.
  await input.focus();
  await page.keyboard.press('Tab');
  check(await input.evaluate(el => document.activeElement !== el &&
    el.closest('section').contains(document.activeElement)), 'Tab did not advance within the restored editor');
  await form.getByRole('button', { name: '取消', exact: true }).click();
  await edit.click();
  check(await input.inputValue() === original, 'Cancel should still restore the persisted synthetic price');
  const writes = await page.evaluate(() => window.pricingWrites);
  check(writes === 0, 'Navigation or cancellation unexpectedly wrote pricing settings');
  await page.goto(new URL('/__byok-api__/tests/browser/deferred-rows.html', page.url()).href);
  await page.waitForFunction(() => window.rowFixture?.api);
  const tick = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() =>
    requestAnimationFrame(() => requestAnimationFrame(done)))));
  const show = visible => page.locator('#host').evaluate((el, active) => { el.hidden = !active; }, visible);
  const rows = page.locator('#host [data-index]');
  await tick();
  check(await rows.count() === 0, 'The initial hidden viewport speculatively mounted rows');
  await show(true);
  await page.getByRole('textbox', { name: 'row-0', exact: true }).waitFor();
  await page.evaluate(() => window.rowFixture.api.scrollToIndex(12, 'start'));
  const row = page.getByRole('textbox', { name: 'row-12', exact: true });
  await row.fill('local value');
  const geometry = await row.evaluate(el => {
    window.previousRow = el;
    return el.closest('[data-index]').parentElement.style.height;
  });
  const mounted = await rows.count();
  check(mounted > 0 && mounted < 20, 'Visible range must stay bounded');
  await show(false);
  await tick();
  check(await rows.count() === mounted, 'Temporarily hidden list evicted its last mounted rows');
  check(await page.evaluate(() => window.previousRow.closest('[data-index]')?.parentElement.style.height) === geometry,
    'Measuring an invisible row corrupted the cached scroll geometry');
  await show(true);
  await row.waitFor();
  check(await row.inputValue() === 'local value' && await row.evaluate(el => el === window.previousRow),
    'Scrolling then hiding and restoring replaced the edited row');
  await show(false);
  await tick();
  await page.evaluate(() => { window.rowFixture.items = ['new-only']; window.rowFixture.draw(); });
  await tick();
  check(await rows.count() === 0, 'A replaced hidden collection rendered stale row indices');
  await show(true);
  await page.getByRole('textbox', { name: 'new-only' }).waitFor();
  check(await rows.count() === 1, 'Restored data did not match the smaller collection');
  await show(false);
  await page.evaluate(() => { window.rowFixture.deferred = false; window.rowFixture.draw(); });
  await tick();
  check(await rows.count() === 1, 'Non-deferred lists lost their initial eager row');
  return { passed: true, draftPreserved: true, sameDOMField: true, writes, scrolledRows: mounted };
}
