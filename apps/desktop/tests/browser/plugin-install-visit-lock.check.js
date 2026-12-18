// Synthetic plugin-install lifecycle only. Never click reset or replace.
async page => {
  await page.addInitScript(() => {
    const state = window.syntheticPluginInstall = {
      visits: 0, unexpectedBridgeCommands: 0, writeAttempts: [], pending: new Map(),
    };
    // This bridge exists only in the synthetic browser and never opens a real picker.
    Object.defineProperty(window, "__TAURI_INTERNALS__", {configurable:true, value:{
      async invoke(command) {
        if (command === "pick_plugin_directory") {
          const ordinal = ++state.visits;
          if (new URLSearchParams(location.search).get("pluginInstallVisit") === "picker-cancel") return null;
          return {path: "/fixture-inert-not-a-real-directory-" + ordinal, ticket: "fixture-only-" + ordinal};
        }
        if (command === "check_portable_update") return null;
        state.unexpectedBridgeCommands++;
        throw new Error("Unexpected fixture IPC");
      },
    }});
  });

  const add = page.getByRole("button", {name:"添加插件", exact:true});
  const installing = page.getByRole("button", {name:"正在安装插件…", exact:true});
  const reset = page.getByRole("button", {name:"恢复未初始化状态", exact:true});
  const replace = page.getByRole("alertdialog", {name:"替换插件", exact:true});
  const settings = page.getByRole("link", {name:"系统设置", exact:true});
  const plugins = page.getByRole("link", {name:"插件配置", exact:true});
  const phase = () => page.evaluate(() => ({
    pickerCalls: window.syntheticPluginInstall.visits,
    requests: [...window.syntheticPluginInstall.writeAttempts],
    pending: [...window.syntheticPluginInstall.pending.keys()],
    unexpectedBridgeCommands: window.syntheticPluginInstall.unexpectedBridgeCommands,
  }));
  const reply = (n, outcome = "exists") => page.evaluate(({n, outcome}) => window.syntheticPluginInstall.pending.get(n)(outcome), {n, outcome});
  const paint = () => page.evaluate(() => new Promise(resolve => { requestAnimationFrame(() => requestAnimationFrame(resolve)); }));

  async function setup(variant) {
    await page.goto(new URL("/__byok-api__/tests/browser/plugin-manager.html?pluginInstallVisit=" + variant + "#/plugins", page.url()).href);
    await add.waitFor();
    await page.evaluate(() => {
      const state = window.syntheticPluginInstall;
      const previous = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const path = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href).pathname;
        const method = init?.method ?? "GET";
        if (path !== "/__byok-api__/api/plugins/install" || method !== "POST") return previous(input, init);
        const body = JSON.parse(String(init?.body));
        if (body.replacePluginId !== undefined) {
          state.writeAttempts.push("unexpected-replacement-not-executed");
          return Response.json({message:"Fixture blocked explicit replacement"}, {status:403});
        }
        const syntheticOrdinal = /^fixture-only-(1|2)$/.exec(body.ticket)?.[1];
        if (!syntheticOrdinal) throw new Error("Non-fixture selection blocked");
        const n = Number(syntheticOrdinal);
        state.writeAttempts.push("initial:" + n);
        const outcome = await new Promise(resolve => state.pending.set(n, resolve));
        state.pending.delete(n);
        if (outcome === "reject") return Response.json({message:"Fixture plugin preview unavailable"}, {status:503});
        return Response.json({status:"exists", id:"fixture.synthetic-choice", ticket:"inert-confirmation-" + n, name:"Fixture inert plugin"});
      };
    });
  }
  async function begin(n) {
    await add.click();
    await page.waitForFunction(n => window.syntheticPluginInstall.pending.has(n), n);
    await installing.waitFor();
  }
  async function leave() {
    await settings.click();
    await page.waitForFunction(() => location.hash === "#/settings");
  }
  async function returnToPlugins() {
    await plugins.click();
    await page.waitForFunction(() => location.hash === "#/plugins");
  }

  await setup("ordinary");
  // Trusted double click at the same point must only pick/submit once.
  await add.dblclick();
  await page.waitForFunction(() => window.syntheticPluginInstall.pending.has(1));
  await installing.waitFor();
  const ordinary = {
    onlyBusy: await add.count() === 0 && !(await installing.isEnabled()),
    resetDisabled: !(await reset.isEnabled()),
    duringDoubleClick: await phase(),
  };
  await reply(1);
  await replace.waitFor();
  ordinary.confirmationInPlace = await replace.isVisible();
  await replace.getByRole("button", {name:"取消", exact:true}).click();
  ordinary.snapshot = await phase();

  await setup("late-leave-only");
  await begin(1);
  await leave();
  await reply(1);
  await page.waitForFunction(() => !window.syntheticPluginInstall.pending.has(1));
  await paint();
  const left = { crossedRoute: await replace.isVisible(), snapshot: await phase() };
  await returnToPlugins();
  await add.waitFor();
  left.staleDialogOnReturn = await replace.isVisible();

  await setup("picker-cancel");
  await add.click();
  await page.waitForFunction(() => window.syntheticPluginInstall.visits === 1);
  await paint();
  const pickerCancel = {restored: await add.isEnabled() && await reset.isEnabled(), snapshot: await phase()};

  await setup("preview-error");
  await begin(1);
  await reply(1, "reject");
  await page.getByText("Fixture plugin preview unavailable", {exact:true}).waitFor();
  const reject = {restored: await add.isEnabled() && await reset.isEnabled(), snapshot: await phase()};

  await setup("return-while-pending");
  await begin(1);
  await leave();
  await returnToPlugins();
  await add.waitFor();
  const race = {
    secondAddDisabledOnReturn: !(await add.isEnabled()),
    resetDisabledOnReturn: !(await reset.isEnabled()),
    onReturn: await phase(),
  };

  if (race.secondAddDisabledOnReturn) {
    // Real double click against the disabled DOM button must not start another picker.
    const box = await add.boundingBox();
    if (!box) throw new Error("model Add control has no client rect");
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    await paint();
    race.blockedAttempt = await phase();
    race.resetLockedWhileStillPending = !(await reset.isEnabled());
    await reply(1);
    await page.waitForFunction(() => !window.syntheticPluginInstall.pending.has(1));
    await paint();
    race.noStaleConfirmation = !await replace.isVisible();
    race.releasedAfterCompletion = await add.isEnabled() && await reset.isEnabled();
    // Only now take a fresh, explicitly authorized fake Add.
    await begin(2);
    race.resetLockedDuringNew = !(await reset.isEnabled());
    race.pendingNew = await phase();
  } else {
    // Keep the old path diagnosable without pressing reset or replace.
    await begin(2);
    race.blockedAttempt = await phase();
    race.resetLockedWhileStillPending = !(await reset.isEnabled());
    await reply(1);
    await page.waitForFunction(() => !window.syntheticPluginInstall.pending.has(1));
    await paint();
    race.noStaleConfirmation = !await replace.isVisible();
    race.resetLockedDuringNew = !(await reset.isEnabled());
    race.pendingNew = await phase();
  }

  await reply(2);
  await replace.waitFor();
  race.currentConfirmation = await replace.isVisible();
  await replace.getByRole("button", {name:"取消", exact:true}).click();
  race.end = await phase();
  const cases = {
    doubleClickSingleFlight: ordinary.onlyBusy && ordinary.resetDisabled && ordinary.duringDoubleClick.requests.join() === "initial:1" && ordinary.duringDoubleClick.pickerCalls === 1,
    sameNamePreviewAndCancel: ordinary.confirmationInPlace && ordinary.snapshot.requests.join() === "initial:1",
    noStaleDialogOffPage: !left.crossedRoute && !left.staleDialogOnReturn && left.snapshot.requests.join() === "initial:1" && race.noStaleConfirmation,
    pickerCancellation: pickerCancel.restored && pickerCancel.snapshot.requests.length === 0 && pickerCancel.snapshot.pickerCalls === 1,
    rejectedPreviewUnblocks: reject.restored && reject.snapshot.requests.join() === "initial:1",
    priorVisitBlocksNewAdd: race.onReturn.pending.join() === "1" && race.secondAddDisabledOnReturn && race.blockedAttempt.requests.join() === "initial:1" && race.releasedAfterCompletion === true,
    preserveResetGuard: race.resetDisabledOnReturn && race.resetLockedWhileStillPending && race.resetLockedDuringNew && race.pendingNew.pending.join() === "2",
    explicitFreshPreview: race.currentConfirmation && race.end.requests.join() === "initial:1,initial:2" && !race.end.pending.length,
    strictlySynthetic: [ordinary.snapshot,left.snapshot,pickerCancel.snapshot,reject.snapshot,race.end].every(x => x.unexpectedBridgeCommands === 0)
  };
  return { passed:Object.values(cases).every(Boolean), cases, ordinary, left, pickerCancel, reject, race,
    boundary:"Exact R26 Chromium production UI plus single-file overlay on fixed run. Mocked native picker and in-browser initial plugin selection replies only; no actual file, plugin install/replace/reset, account, credential, or network."
  };
}
