async (page, opts = {}) => {
  // All runtime states and cancellation receipts are in-memory synthetic data.
  // The app's genuine API wrapper, appStore, runtime polling and modal run.
  const assert = (ok, why) => { if (!ok) throw new Error(why); };
  const boot = new URL(page.url());
  const marker = 'plugin-runtime-cancel-retry-v2';
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(boot.origin), 'Inert loopback required');
  assert(boot.pathname === '/__byok-api__/__fixture_bootstrap__' &&
    await page.evaluate(() => document.documentElement.dataset.fixtureBootstrap) === marker,
    'Exact inert bootstrap marker required');
  const boundary = { actualApi: 0, actualNonRead: 0, outside: 0, denied: 0,
    popup: 0, download: 0, chooser: 0 };
  const apiPath = p => /^\/(?:__byok-api__\/)?api(?:\/|$)/.test(p);
  const allowedStatic = (u, m) => (m === 'GET' || m === 'HEAD') &&
    ((u.origin === boot.origin && !apiPath(u.pathname)) ||
      u.protocol === 'data:' || (u.protocol === 'blob:' && u.origin === boot.origin));
  page.on('request', r => {
    const u = new URL(r.url()), m = r.method();
    if (u.origin === boot.origin && apiPath(u.pathname)) boundary.actualApi++;
    if (m !== 'GET' && m !== 'HEAD') boundary.actualNonRead++;
    if (u.origin !== boot.origin && u.protocol !== 'data:') boundary.outside++;
  });
  page.on('popup', () => boundary.popup++);
  page.on('download', () => boundary.download++);
  page.on('filechooser', () => boundary.chooser++);
  // The fixture never fulfills any HTTP route. Static reads fall through to
  // the outer context guard; all real API requests are refused, both URL forms.
  await page.route('**/*', route => {
    const req = route.request(), u = new URL(req.url());
    if (allowedStatic(u, req.method())) return route.fallback();
    boundary.denied++;
    return route.abort();
  });
  // This guard runs BEFORE the existing demo/manager fixture installs fetch.
  // Even if later mocks miss an API path, they cannot fall through to transport.
  await page.addInitScript(() => {
    const base = window.fetch.bind(window);
    const denied = window.runtimeCancelBootDenied = [];
    window.fetch = (input, init) => {
      const u = new URL(input instanceof Request ? input.url : input, location.href);
      const m = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
      const staticRead = (m === 'GET' || m === 'HEAD') &&
        ((u.origin === location.origin && !/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)) ||
          u.protocol === 'data:' || (u.protocol === 'blob:' && u.origin === location.origin));
      if (staticRead) return base(input, init);
      denied.push({ method: m, sameOrigin: u.origin === location.origin,
        api: /^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname) });
      return Promise.resolve(Response.json({ message: 'Synthetic early guard refused transport' }, { status: 403 }));
    };
  });

  const frames = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const progress = page.getByRole('dialog', { name: '初始化插件运行时', exact: true });
  // Inspect real DOM, not the role query which hides hidden/inert layers.
  const rawRuntimeDialogs = () => page.evaluate(() => [...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')].filter(d => {
    const title = document.getElementById(d.getAttribute('aria-labelledby') || '');
    return title?.textContent.trim() === '初始化插件运行时';
  }).length);
  const cancel = progress.getByRole('button', { name: '取消', exact: true });
  const firstGate = page.locator('button').filter({ hasText: /^初始化中…$/ });
  const reachable = async () => await cancel.isVisible() && await cancel.isEnabled();
  const outcomes = [];
  for (const mode of ['successful-still-initializing', 'failure-retry-active', 'failure-retry-hidden', 'ready-before-failure']) {
    await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN&runtimeCancel=' + mode + '#/plugins', boot.origin).href,
      { waitUntil: 'domcontentloaded' });
    await page.getByText('Account refresh fixture', { exact: true }).waitFor();
    assert(await page.evaluate(() => !('__TAURI_INTERNALS__' in window)), 'Synthetic Web only; no native runtime');
    await page.evaluate(async () => {
      const { appStore } = await import('/__byok-api__/src/shared/store/appStore.ts');
      window.runtimeCancelStore = appStore;
    });
    await page.waitForFunction(() => {
      const s = window.runtimeCancelStore.getSnapshot();
      return s.pluginRuntime?.state === 'ready' && s.pluginListRead.status === 'ready' && !s.busy;
    });
    await page.evaluate(() => {
      const store = window.runtimeCancelStore;
      const ready = store.getSnapshot().pluginRuntime;
      const probe = window.runtimeCancelProbe = {
        ready, current: ready, gets: 0, reads: [], starts: 0, receipts: [], release: null,
        denied: [], trustedCancelClicks: 0, forbiddenClicks: 0, publications: [],
      };
      const demo = window.fetch.bind(window); // existing fixture API, then early guard
      const makeInitializing = mark => ({
        ...ready, state: 'initializing', phase: 'downloading',
        downloaded_bytes: mark, total_bytes: 1000, error: null,
      });
      probe.publish = async (state, mark) => {
        const before = probe.gets;
        probe.current = state === 'initializing' ? makeInitializing(mark)
          : state === 'ready' ? { ...ready, state: 'ready', phase: null,
              downloaded_bytes: 0, total_bytes: null, error: null }
          : { ...ready, state: 'uninitialized', phase: null,
              downloaded_bytes: 0, total_bytes: null, error: null };
        const reply = await store.refreshPluginRuntime();
        const latest = store.getSnapshot().pluginRuntime;
        const expected = probe.current;
        const same = x => x && x.state === expected.state && x.phase === expected.phase &&
          x.downloaded_bytes === expected.downloaded_bytes && x.total_bytes === expected.total_bytes;
        const proof = probe.reads.filter(r => r.n > before && r.state === expected.state &&
          r.phase === expected.phase && r.mark === expected.downloaded_bytes && r.total === expected.total_bytes);
        const evidence = { state, mark, read: probe.gets > before, parsed: proof.some(r => r.parsed === 'json'),
          returned: Boolean(same(reply)), accepted: Boolean(same(latest)), proof: proof.map(r => ({...r})) };
        probe.publications.push(evidence);
        return evidence;
      };
      window.fetch = async (input, init) => {
        const u = new URL(input instanceof Request ? input.url : input, location.href);
        const m = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
        const exact = u.origin === location.origin && u.pathname === '/__byok-api__/api/plugins/runtime' && !u.search;
        if (exact && m === 'GET') {
          const current = probe.current;
          const record = { n: ++probe.gets, state: current.state, phase: current.phase, mark: current.downloaded_bytes,
            total: current.total_bytes, parsed: null };
          probe.reads.push(record);
          const reply = Response.json(current), json = reply.json.bind(reply);
          reply.json = async () => { const value = await json(); record.parsed = 'json'; return value; };
          return reply;
        }
        // One exact fake endpoint, no body, no native transport. A receipt is
        // released by the test only after the corresponding real button click.
        if (exact && m === 'DELETE' && init?.body == null &&
          (!(input instanceof Request) || input.body === null)) {
          const n = ++probe.starts;
          if (probe.release) {
            probe.denied.push({ duplicatePending: true });
            return Response.json({ message: 'Synthetic duplicate dispatch refused' }, { status: 403 });
          }
          return new Promise(resolve => {
            probe.release = kind => {
              probe.release = null;
              if (kind === 'refuse') {
                const message = 'Synthetic runtime cancellation refusal ' + n;
                probe.receipts.push({ n, status: 503, expected: 'error' });
                resolve(Response.json({ message }, { status: 503 }));
              } else if (kind === 'accept') {
                probe.receipts.push({ n, status: 200, expected: 'initializing' });
                // Rust cancellation signals then returns the current status;
                // stopping runtime work is asynchronous, not immediate.
                probe.current = makeInitializing(301 + n);
                resolve(Response.json(probe.current));
              } else {
                probe.denied.push({ badReceiptKind: true });
                resolve(Response.json({ message: 'Synthetic unknown receipt refused' }, { status: 403 }));
              }
            };
          });
        }
        if (u.origin !== location.origin || (m !== 'GET' && m !== 'HEAD')) {
          probe.denied.push({ method: m, sameOrigin: u.origin === location.origin });
          return Response.json({ message: 'Synthetic unexpected action refused' }, { status: 403 });
        }
        return demo(input, init);
      };
      document.addEventListener('click', event => {
        const b = event.target instanceof Element ? event.target.closest('button') : null;
        if (!b) return;
        const label = b.textContent.trim();
        const dialog = b.closest('[role="dialog"]');
        const heading = dialog && document.getElementById(dialog.getAttribute('aria-labelledby') || '');
        if (label === '取消' && heading?.textContent.trim() === '初始化插件运行时') {
          if (event.isTrusted) probe.trustedCancelClicks++;
        }
        if (['初始化插件', '重新初始化插件', '恢复未初始化状态', '删除并重置'].includes(label)) {
          probe.forbiddenClicks++;
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      }, true);
    });

    const publish = async (state, mark) => {
      const ev = await page.evaluate(([state, mark]) => window.runtimeCancelProbe.publish(state, mark), [state, mark]);
      await frames();
      assert(ev.read && ev.parsed && ev.returned && ev.accepted, mode + ': exact runtime GET not parsed and accepted by actual store');
      return ev;
    };
    const release = async (kind, n) => {
      await page.waitForFunction(n => window.runtimeCancelProbe.starts === n &&
        typeof window.runtimeCancelProbe.release === 'function', n);
      await page.evaluate(kind => window.runtimeCancelProbe.release(kind), kind);
      if (kind === 'refuse') await page.waitForFunction(n => window.runtimeCancelStore.getSnapshot().error ===
        'Synthetic runtime cancellation refusal ' + n, n);
      else await page.waitForFunction(n => {
        const s = window.runtimeCancelStore.getSnapshot().pluginRuntime;
        return s?.state === 'initializing' && s.downloaded_bytes === 301 + n;
      }, n);
      await frames();
    };
    const starts = () => page.evaluate(() => window.runtimeCancelProbe.starts);
    const waitForNormalPoll = async mark => {
      // Distinct source marker is changed ONLY in synthetic memory. Do not
      // call any store refresh here. A real automatic GET must parse that
      // marker AND update the actual accepted application snapshot.
      const previous = await page.evaluate(mark => {
        const p = window.runtimeCancelProbe, current = window.runtimeCancelStore.getSnapshot().pluginRuntime;
        if (current?.state !== 'initializing' || current.downloaded_bytes === mark ||
            p.current.state !== 'initializing' || p.current.downloaded_bytes === mark) return null;
        const old = { before: p.gets, acceptedMark: current.downloaded_bytes, sourceMark: p.current.downloaded_bytes };
        p.current = { ...p.current, downloaded_bytes: mark };
        return old;
      }, mark);
      assert(previous !== null, mode + ': an independent distinct poll marker must actually be new');
      await page.waitForFunction(({before,mark}) => {
        const p = window.runtimeCancelProbe, current = window.runtimeCancelStore.getSnapshot().pluginRuntime;
        return current?.state === 'initializing' && current.phase === 'downloading' &&
          current.downloaded_bytes === mark && current.total_bytes === 1000 &&
          p.reads.some(r => r.n > before && r.state === 'initializing' && r.mark === mark && r.parsed === 'json');
      }, { before: previous.before, mark }, { timeout: 10000 });
      await frames();
      const proof = await page.evaluate(({ before, mark }) => {
        const p = window.runtimeCancelProbe, current = window.runtimeCancelStore.getSnapshot().pluginRuntime;
        return { mark, parsed: p.reads.filter(r => r.n > before && r.mark === mark && r.parsed === 'json').map(r => ({...r})),
          accepted: current?.state === 'initializing' && current.phase === 'downloading' &&
            current.downloaded_bytes === mark && current.total_bytes === 1000, acceptedMark: current?.downloaded_bytes };
      }, { before: previous.before, mark });
      assert(proof.accepted && proof.parsed.length > 0, mode + ': actual automatic poll did not establish novel accepted marker');
      return { ...previous, ...proof };
    };
    const route = async path => {
      await page.evaluate(path => { location.hash = path; }, path);
      await page.waitForFunction(path => location.hash === '#' + path, path);
      await frames();
    };
    const initial = await publish('initializing', 101);
    await progress.waitFor();
    assert(await reachable(), mode + ': real initial Cancel control unavailable');
    const initialCancelable = await reachable();
    const pollProof = [];
    let hiddenProof = null;
    // Retain this real gate node only as a visibility witness, never activate it.
    const gateWitness = mode === 'failure-retry-hidden' ? await firstGate.elementHandle() : null;
    if (mode === 'failure-retry-hidden') {
      assert(gateWitness !== null && await firstGate.count() === 1 && await firstGate.isVisible() &&
        await firstGate.isDisabled(), mode + ': actual original initializing gate unavailable');
    }
    await cancel.click(); // Only action click in this fixture; exact in-memory DELETE.
    await page.waitForFunction(() => window.runtimeCancelProbe.starts === 1 &&
      window.runtimeCancelProbe.trustedCancelClicks === 1 && typeof window.runtimeCancelProbe.release === 'function');
    if (mode === 'failure-retry-hidden') {
      await route('/calls');
      await page.getByRole('heading', { name: '调用', exact: true }).waitFor();
      await progress.waitFor({ state: 'hidden' });
      const hiddenAt = await page.evaluate(() => performance.now());
      await page.waitForTimeout(1000);
      await frames();
      const gate = await gateWitness.evaluate(e => ({ connected: e.isConnected, visible: e.isConnected &&
        e.getClientRects().length > 0 && getComputedStyle(e).visibility === 'visible' }));
      const elapsed = await page.evaluate(t => performance.now() - t, hiddenAt);
      hiddenProof = { elapsed, route: new URL(page.url()).hash, gate,
        pluginHeadingVisible: await page.getByRole('heading', { name: '插件配置', exact: true }).isVisible(),
        rawRuntimeDialogs: await rawRuntimeDialogs(), actualCallsVisible: await page.getByRole('heading', { name: '调用', exact: true }).isVisible() };
      assert(hiddenProof.elapsed >= 700 && hiddenProof.route === '#/calls' && !hiddenProof.gate.visible &&
        !hiddenProof.pluginHeadingVisible && hiddenProof.rawRuntimeDialogs === 0 && hiddenProof.actualCallsVisible,
        mode + ': true prolonged hidden page, not a transient closed modal, required');
    }

    let rejected = false, retryReachable = null, retrySucceeded = false, afterFailure = null,
      successfulClosed = null, readyNoCancel = null, hiddenNoDialog = null;
    let gateDisabled = null, noImplicitRetry = true, finalState = null, expectedStarts = 1;
    if (mode === 'successful-still-initializing') {
      await release('accept', 1);
      await publish('initializing', 351);
      pollProof.push(await waitForNormalPoll(451));
      await page.waitForTimeout(650);
      successfulClosed = !(await progress.isVisible());
      noImplicitRetry = (await starts()) === 1;
      finalState = await publish('uninitialized', 0);
    } else if (mode === 'ready-before-failure') {
      finalState = await publish('ready', 0);
      await release('refuse', 1);
      rejected = true;
      await page.waitForTimeout(650);
      const stillReady = await page.evaluate(() => window.runtimeCancelStore.getSnapshot().pluginRuntime?.state === 'ready');
      readyNoCancel = stillReady && !(await cancel.isVisible()) && await rawRuntimeDialogs() === 0;
      noImplicitRetry = (await starts()) === 1;
    } else {
      await release('refuse', 1);
      rejected = true;
      afterFailure = await publish('initializing', 201);
      if (mode === 'failure-retry-hidden') {
        hiddenProof.afterFailure = { rawRuntimeDialogs: await rawRuntimeDialogs(), progressVisible: await progress.isVisible(),
          route: new URL(page.url()).hash, sourceAccepted: afterFailure.accepted && afterFailure.parsed };
        hiddenNoDialog = !hiddenProof.afterFailure.progressVisible && hiddenProof.afterFailure.rawRuntimeDialogs === 0 &&
          hiddenProof.afterFailure.route === '#/calls' && hiddenProof.afterFailure.sourceAccepted;
        assert(hiddenNoDialog, mode + ': failure after prolonged hidden visit must not revive a portal');
        await route('/plugins');
        await page.waitForFunction(() => window.runtimeCancelStore.getSnapshot().pluginRuntime?.state === 'initializing');
      }
      // Observe a real automatic runtime poll after the accepted manual GET.
      // It must neither reopen a successful cancellation nor implicitly retry.
      pollProof.push(await waitForNormalPoll(501));
      await page.waitForTimeout(650);
      gateDisabled = (await firstGate.count()) === 1 ? await firstGate.isDisabled() : null;
      retryReachable = await reachable();
      noImplicitRetry = (await starts()) === 1;
      if (retryReachable && noImplicitRetry) {
        await cancel.click(); // Explicit second trusted cancellation, still fake.
        expectedStarts = 2;
        await page.waitForFunction(() => window.runtimeCancelProbe.starts === 2 &&
          window.runtimeCancelProbe.trustedCancelClicks === 2 && typeof window.runtimeCancelProbe.release === 'function');
        await release('accept', 2);
        await publish('initializing', 352);
        pollProof.push(await waitForNormalPoll(452));
        await page.waitForTimeout(650);
        successfulClosed = !(await progress.isVisible());
        retrySucceeded = successfulClosed && (await starts()) === 2;
      }
      // This final GET is an independent synthetic terminal state; if there
      // was no accessible retry, it does NOT assert that a cancel occurred.
      finalState = await publish('uninitialized', 0);
    }
    await frames();
    const audit = await page.evaluate(() => {
      const p = window.runtimeCancelProbe;
      return { gets: p.gets, reads: p.reads, starts: p.starts, trustedCancelClicks: p.trustedCancelClicks,
        forbiddenClicks: p.forbiddenClicks, receipts: p.receipts, publications: p.publications,
        mockDenied: p.denied, bootDenied: window.runtimeCancelBootDenied, noPending: p.release === null };
    });
    const safety = audit.gets >= audit.publications.length && audit.starts === expectedStarts &&
      audit.trustedCancelClicks === expectedStarts && audit.forbiddenClicks === 0 && audit.noPending &&
      audit.mockDenied.length === 0 && audit.bootDenied.length === 0 &&
      audit.receipts.length === expectedStarts && audit.publications.every(p => p.read && p.parsed && p.returned && p.accepted) &&
      Object.values(boundary).every(n => n === 0);
    const firstReceipt = audit.receipts[0];
    const controlled = safety && initialCancelable && initial.accepted && finalState.accepted && noImplicitRetry &&
      firstReceipt?.n === 1 && firstReceipt.status === (mode === 'successful-still-initializing' ? 200 : 503) &&
      (mode === 'ready-before-failure' ? pollProof.length === 0 : pollProof.length === expectedStarts &&
        pollProof.every(p => p.accepted && p.parsed.length > 0 && p.acceptedMark === p.mark && p.acceptedMark !== p.sourceMark));
    const failureMode = mode.startsWith('failure-retry');
    const passed = controlled && (mode === 'successful-still-initializing' ? successfulClosed === true
      : mode === 'ready-before-failure' ? rejected && readyNoCancel === true
      : rejected && afterFailure?.accepted && retryReachable === true && retrySucceeded &&
        audit.receipts[1]?.status === 200 &&
        (mode !== 'failure-retry-hidden' || hiddenNoDialog === true));
    const qualifiedMissingRetry = failureMode && controlled && rejected && afterFailure?.accepted &&
      retryReachable === false && gateDisabled === true &&
      (mode !== 'failure-retry-hidden' || hiddenNoDialog === true);
    outcomes.push({ mode, passed: Boolean(passed), qualifiedMissingRetry: Boolean(qualifiedMissingRetry),
      initialCancelable, rejected, retryReachable, retrySucceeded, successfulClosed, readyNoCancel,
      hiddenNoDialog, hiddenProof, pollProof, gateDisabled, noImplicitRetry, finalState, afterFailure, controlled, safety, audit });
    await gateWitness?.dispose();
  }
  const boundarySafe = outcomes.every(o => o.safety) && Object.values(boundary).every(n => n === 0);
  const controlsHealthy = outcomes.filter(o => !o.mode.startsWith('failure-retry')).every(o => o.passed);
  return {
    passed: outcomes.length === 4 && outcomes.every(o => o.passed) && boundarySafe, controlsHealthy, boundarySafe,
    marker, coverageComplete: outcomes.length === 4,
    qualifiedRed: controlsHealthy && boundarySafe ? outcomes.filter(o => o.qualifiedMissingRetry).map(o => o.mode) : [],
    boundary, outcomes
  };
}