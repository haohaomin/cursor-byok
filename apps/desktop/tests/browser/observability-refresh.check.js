async page => {
  const assert = (value, message) => { if (!value) throw new Error(message); };
  await page.goto(new URL('/__byok-api__/tests/browser/compaction.html#/settings', page.url()).href);
  const checkbox = page.getByRole('checkbox', { name: '详细模式', exact: true });
  const toggle = checkbox.locator('..');
  const refresh = page.getByRole('button', { name: '刷新', exact: true });
  await toggle.waitFor();
  await page.evaluate(async () => {
    const { appStore } = await import('/__byok-api__/src/shared/store/appStore.ts');
    const previous = window.fetch.bind(window);
    const probe = window.detailProbe = { appStore, stored: true, portMarker: 32100, writes: [], hold: '', release: null, fail: false };
    window.fetch = async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
      const read = (init?.method ?? 'GET') === 'GET';
      if (path.endsWith('/api/settings/observability') && !read) {
        const { detailed } = JSON.parse(init.body);
        probe.writes.push(detailed);
        if (probe.fail) return Response.json({ message: 'fixture save unavailable' }, { status: 503 });
        probe.stored = detailed;
        return Response.json({ detailed });
      }
      if (read && path.endsWith('/api/settings/ports')) {
        return Response.json({ service_port: probe.portMarker, proxy_port: 32000 });
      }
      const result = path.endsWith('/api/settings/observability') && read
        ? Response.json({ detailed: probe.stored }) : await previous(input, init);
      if (read && probe.hold && path.endsWith('/api/' + probe.hold)) {
        probe.hold = '';
        await new Promise(resolve => { probe.release = resolve; });
      }
      return result;
    };
  });
  const idle = () => page.waitForFunction(() => !window.detailProbe.appStore.getSnapshot().busy);
  const state = () => page.evaluate(() => {
    const p = window.detailProbe;
    return { ui: p.appStore.getSnapshot().detailed, stored: p.stored, writes: [...p.writes] };
  });
  const hold = async path => {
    await page.evaluate(path => {
      const p = window.detailProbe;
      p.hold = path; p.release = null; p.portMarker++;
    }, path);
    await refresh.click();
    await page.waitForFunction(() => window.detailProbe.release !== null);
  };
  const release = async () => {
    await page.evaluate(() => window.detailProbe.release());
    await idle();
    assert(await page.evaluate(() => {
      const p = window.detailProbe;
      return p.appStore.getSnapshot().ports.service_port === p.portMarker;
    }), 'refresh discarded unrelated port data');
  };
  await idle();
  assert(await checkbox.isChecked(), 'initial detailed mode not loaded');
  for (const [path, value] of [['settings/observability', false], ['models', true]]) {
    const previous = (await state()).writes.length;
    await hold(path);  // Delay either the read itself or a sibling in the same aggregate.
    await toggle.click();
    await page.waitForFunction(value => window.detailProbe.appStore.getSnapshot().detailed === value, value);
    await release();
    const s = await state();
    assert(s.ui === value && s.stored === value && await checkbox.isChecked() === value && s.writes.length === previous + 1,
      'stale refresh after one confirmed save (' + path + '): ' + JSON.stringify(s));
  }
  // A fresh fetch still reflects changes made outside this window.
  await page.evaluate(() => { window.detailProbe.stored = false; });
  await refresh.click(); await idle();
  assert(!await checkbox.isChecked(), 'later refresh did not adopt an independent update');
  // A failed PUT must not invalidate a valid GET that was already in flight.
  await page.evaluate(() => { window.detailProbe.stored = true; window.detailProbe.fail = true; });
  await hold('models');
  await toggle.click();
  await page.getByText('fixture save unavailable', { exact: true }).waitFor();
  assert(!await checkbox.isChecked(), 'failed write changed the visible selection');
  await release();
  const final = await state();
  assert(final.ui && final.stored && await checkbox.isChecked() && JSON.stringify(final.writes) === '[false,true,true]',
    'a failed save discarded a current refresh or triggered another write: ' + JSON.stringify(final));
  // Two successive, acknowledged toggles while one read is held: keep the last confirmation.
  await page.evaluate(() => { window.detailProbe.stored = false; window.detailProbe.fail = false; });
  await hold('settings/observability');
  for (const value of [false, true]) {
    await toggle.click();
    await page.waitForFunction(value => window.detailProbe.appStore.getSnapshot().detailed === value, value);
  }
  await release();
  const consecutive = await state();
  assert(await checkbox.isChecked() && consecutive.stored && JSON.stringify(consecutive.writes) === '[false,true,true,false,true]',
    'two successive confirmations did not preserve the last selection: ' + JSON.stringify(consecutive));
  return { passed: true, writes: consecutive.writes, final: consecutive.ui };
}
