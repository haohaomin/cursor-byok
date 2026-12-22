async page => {
  const assert = (value, message) => { if (!value) throw new Error(message); };
  await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html#/plugins', page.url()).href);
  await page.getByText('Account refresh fixture', { exact: true }).waitFor();
  await page.evaluate(async () => {
    const { appStore } = await import('/__byok-api__/src/shared/store/appStore.ts');
    const { api } = await import('/__byok-api__/src/shared/api.ts');
    const ready = appStore.getSnapshot().pluginRuntime;
    const initializing = { ...ready, state: 'initializing', phase: 'downloading' };
    // Only drive the plugin page's genuine 300 ms interval; all other timers are real.
    const set = window.setInterval.bind(window), clear = window.clearInterval.bind(window);
    const timers = new Map();
    let next = -1;
    window.setInterval = (fn, delay, ...args) => {
      if (delay !== 300) return set(fn, delay, ...args);
      const id = next--;
      timers.set(id, () => fn(...args));
      return id;
    };
    window.clearInterval = id => { if (!timers.delete(id)) clear(id); };
    const probe = window.runtimePollProbe = {
      timers, reads: 0, pending: 0, peak: 0, state: 'slow', releases: [],
      tick(n) { for (let i = 0; i < n; i++) for (const fn of timers.values()) fn(); },
    };
    api.pluginRuntime = async () => initializing;
    await appStore.refreshPluginRuntime();
    api.pluginRuntime = async () => {
      probe.reads++;
      probe.peak = Math.max(probe.peak, ++probe.pending);
      try {
        if (probe.state === 'slow') await new Promise(resolve => probe.releases.push(resolve));
        if (probe.state === 'fail') throw new Error('fixture status unavailable');
        return probe.state === 'ready' ? ready : initializing;
      } finally { probe.pending--; }
    };
  });
  const clocks = n => page.waitForFunction(n => window.runtimePollProbe.timers.size === n, n);
  const tick = n => page.evaluate(n => window.runtimePollProbe.tick(n), n);
  const sample = () => page.evaluate(() => {
    const { reads, pending, peak } = window.runtimePollProbe;
    return { reads, pending, peak };
  });
  await clocks(1);
  await tick(4);
  const stalled = await sample();
  assert(stalled.reads === 1 && stalled.pending === 1 && stalled.peak === 1,
    'four timer ticks with a held response: ' + JSON.stringify(stalled));

  await page.evaluate(() => { location.hash = '/'; });
  await clocks(0);
  await tick(2);
  assert((await sample()).reads === 1, 'cached-away page issued another read');
  await page.evaluate(() => { location.hash = '/plugins'; });
  await clocks(1);
  await tick(2);
  assert((await sample()).reads === 1, 'returning to the page overlapped the held read');

  await page.evaluate(() => {
    const p = window.runtimePollProbe;
    p.state = 'fail';
    p.releases.splice(0).forEach(resolve => resolve());
  });
  await page.getByText('fixture status unavailable', { exact: true }).waitFor();
  await page.evaluate(() => { window.runtimePollProbe.state = 'fast'; });
  for (let i = 2; i <= 3; i++) {
    await tick(1);
    const s = await sample();
    assert(s.reads === i && s.pending === 0, 'fast successful status did not refresh on the next tick');
  }
  await page.evaluate(() => { window.runtimePollProbe.state = 'ready'; });
  await tick(1);
  await clocks(0);
  await tick(2);
  const finished = await sample();
  assert(finished.reads === 4 && finished.pending === 0 && finished.peak === 1,
    'ready state did not stop polling: ' + JSON.stringify(finished));
  return { passed: true, stalled, finished };
}
