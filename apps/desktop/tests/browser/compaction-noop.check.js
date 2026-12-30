// Local Vite compaction fixture; requests, including the unavailable service, are synthetic.
async page => {
  const check = (ok, reason) => { if (!ok) throw new Error(reason); };
  await page.goto(new URL('/__byok-api__/tests/browser/compaction.html#/settings', page.url()).href);
  const card = page.getByText('自动压缩设置', { exact: true }).locator('xpath=ancestor::section[1]');
  const edit = card.getByRole('button', { name: '编辑', exact: true });
  const save = card.getByRole('button', { name: '保存', exact: true });
  const timeout = card.getByRole('textbox', { name: '自动压缩超时（秒）', exact: true });
  const patches = () => page.evaluate(() => window.compactionFixture.patches);
  const failure = page.getByText('Fixture compaction save failed', { exact: false }).first();

  await edit.click(); await save.click(); await edit.waitFor();
  const pristine = await patches();
  const successMessage = await page.getByText('自动压缩设置已保存', { exact: true }).count();

  await edit.click();
  await page.evaluate(() => { window.compactionFixture.failSave = true; });
  await timeout.fill('181'); await timeout.fill('180');
  await timeout.press('Enter');
  await Promise.race([edit.waitFor(), failure.waitFor()]);
  const afterRevert = await patches();
  const closed = await edit.isVisible();
  check(pristine.length === 0 && afterRevert.length === 0 && successMessage === 0 && closed,
    'Unchanged saves wrote or reported a result: ' + JSON.stringify({ pristine, afterRevert, successMessage, closed }));

  await edit.click(); await timeout.fill('0180'); await save.click(); await edit.waitFor();
  check((await patches()).length === 0, 'An equivalent numeric representation wrote settings');

  await edit.click(); await timeout.fill('29'); await save.click();
  await page.getByRole('status').filter({ hasText: /^自动压缩超时必须是 30 到 3600 之间的整数$/ }).waitFor();
  check(await timeout.inputValue() === '29' && (await patches()).length === 0, 'Invalid edit was accepted');

  await timeout.fill('181'); await save.click(); await failure.waitFor();
  check(await timeout.inputValue() === '181', 'A failed real write lost the edited timeout');
  const changed = { auto_compaction_timeout_secs: 181 };
  check(JSON.stringify(await patches()) === JSON.stringify([changed]), 'Real change did not send precisely one field');
  await save.click(); await edit.waitFor();
  check(JSON.stringify(await patches()) === JSON.stringify([changed, changed]), 'The one user retry sent unexpected writes');
  await edit.click();
  check(await timeout.inputValue() === '181', 'Successful retry was not retained');
  await save.click(); await edit.waitFor();
  check((await patches()).length === 2, 'Immediately saving the committed value sent another patch');
  return { passed: true, emptyWrites: 0, explicitChangedAttempts: 2 };
}
