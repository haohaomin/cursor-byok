// Run with the desktop Vite dev server, as in tests/browser/README.md.
async page => {
  const check = (ok, label) => { if (!ok) throw new Error(label); };
  await page.goto(new URL('/__byok-api__/tests/browser/external-api-read.html#/settings', page.url()).href);
  const scope = page.getByText('外部 API', { exact: true }).locator('xpath=ancestor::section[1]');
  const toggle = scope.getByRole('switch');
  const save = scope.getByRole('button', { name: '保存', exact: true });
  const retry = scope.getByRole('button', { name: '刷新', exact: true });
  const fail = () => page.evaluate(() => window.externalApiReadFixture.release(false));
  const waitForRead = n => page.waitForFunction(n =>
    window.externalApiReadFixture?.reads === n && !!window.externalApiReadFixture.release, n);
  await waitForRead(1);
  check(await toggle.isDisabled() && await save.isDisabled(), 'cold read must not enable controls');
  await fail();
  await retry.waitFor({ timeout: 5000 });
  check(await toggle.isDisabled() && await save.isDisabled(), 'failure must not unlock defaults');
  await retry.click();
  await waitForRead(2);
  check(!await retry.count() || await retry.isDisabled(), 'a pending read can be submitted twice');
  await fail();
  await retry.waitFor();
  await retry.click();
  await waitForRead(3);
  await page.evaluate(() => window.externalApiReadFixture.release(true));
  await page.waitForFunction(() => document.querySelector('[role=switch][aria-label="开启外部 API"]:not(:disabled)'));
  check(await toggle.isEnabled() && await save.isDisabled() && !await retry.count(),
    'confirmed settings should be editable but untouched');
  await toggle.click();
  check(await save.isEnabled(), 'a real edit must still enable Save');
  const counts = await page.evaluate(() => {
    const { reads, writes } = window.externalApiReadFixture;
    return { reads, writes };
  });
  check(counts.reads === 3 && counts.writes === 0, 'recovery must only issue the three requested reads');
  return { passed: true, ...counts };
}
