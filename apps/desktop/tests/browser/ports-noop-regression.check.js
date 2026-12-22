// Standard production assets with intercepted startup reads. Use only the
// synthetic loopback origin and outer routes supplied by the browser harness.
async (page, { origin, mode = "candidate", createPage } = {}) => {
  const check = (condition, reason) => { if (!condition) throw new Error(reason); };
  const eq = (actual, expected, label) => check(JSON.stringify(actual) === JSON.stringify(expected),
    label + ": " + JSON.stringify(actual) + " != " + JSON.stringify(expected));
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? ""),
    "Pass the harness's intercepted synthetic loopback origin; do not use a running service");
  check(["baseline", "candidate"].includes(mode), "Unknown test expectation");
  const root = "/__byok-api__/";
  const endpoint = root + "api/settings/ports";
  const matches = (url) => url.origin === origin && url.pathname === endpoint;
  const initial = { proxy_port: 32100, service_port: 32200 };
  const peer = { ...initial, service_port: 32201 };
  const toast = "端口设置已保存，重启软件后生效";
  const pass = {};

  function deferred() {
    let resolve;
    const promise = new Promise((settle) => { resolve = settle; });
    return { resolve, promise };
  }

  async function scenario(name, test) {
    let authority = { ...initial };
    let delayedRead = null, delayedSave = null;
    const opened = [], calls = [], holds = [];

    const hold = (client, status = 200) => {
      const gate = { client, status, received: deferred(), release: deferred() };
      holds.push(gate);
      return gate;
    };
    const open = async (client) => {
      const tab = createPage ? await createPage(client) : await page.context().newPage();
      opened.push(tab);
      await tab.addInitScript(({ endpoint }) => {
        localStorage.setItem("cursor-byok.locale", "zh-CN");
        window.fixturePortsConsumed = [];
        const native = window.fetch.bind(window);
        window.fetch = async (input, init) => {
          const reply = await native(input, init);
          const url = new URL(input instanceof Request ? input.url : input, location.href);
          if (url.pathname === endpoint && (init?.method ?? "GET") === "PUT") {
            for (const reader of ["json", "text"]) {
              const read = reply[reader].bind(reply);
              reply[reader] = async () => {
                const value = await read();
                window.fixturePortsConsumed.push(reply.status);
                return value;
              };
            }
          }
          return reply;
        };
      }, { endpoint });
      await tab.route(matches, async (route) => {
        const request = route.request();
        if (request.method() === "GET") {
          if (delayedRead?.client === client) {
            const gate = delayedRead;
            delayedRead = null;
            gate.received.resolve();
            await gate.release.promise;
          }
          return route.fulfill({ json: authority });
        }
        check(request.method() === "PUT", "Only simulated port settings saves are allowed");
        const body = request.postDataJSON();
        check(Object.keys(body).sort().join(",") === "proxy_port,service_port" &&
          [0, 32100, 32101].includes(body.proxy_port) && [32200, 32201, 32202].includes(body.service_port),
          "Unexpected content in the fake port settings request");
        const gate = delayedSave?.client === client ? delayedSave : null;
        if (gate) delayedSave = null;
        const status = gate?.status ?? 200;
        calls.push({ client, value: body, status });
        if (gate) {
          gate.received.resolve();
          await gate.release.promise;
        }
        if (status === 200) authority = { ...body };
        return route.fulfill({ status, json: status === 200 ? authority : { message: "Fixture port save unavailable" } });
      });
      const entry = new URL(root, origin);
      entry.searchParams.set("portsNoopClient", client);
      entry.hash = "#/settings";
      await tab.goto(entry.href);
      const card = tab.getByText("端口设置", { exact: true }).locator("xpath=ancestor::section[1]");
      const button = (label) => card.getByRole("button", { name: label, exact: true });
      const edit = button("编辑");
      await edit.waitFor();
      await card.getByText(String(authority.service_port), { exact: true }).waitFor();
      return { client, tab, card, edit, save: button("保存"), cancel: button("取消"),
        spinner: button("保存中…"), proxy: card.getByRole("spinbutton", { name: /^代理端口/ }),
        service: card.getByRole("spinbutton", { name: /^服务端口/ }) };
    };
    const nav = async (ui, label, hash) => {
      await ui.tab.getByRole("link", { name: label, exact: true }).click();
      await ui.tab.waitForURL((url) => url.hash === hash);
      await ui.card.waitFor({ state: hash === "#/settings" ? "visible" : "hidden" });
    };
    const away = (ui) => nav(ui, "数据概览", "#/");
    const back = (ui) => nav(ui, "系统设置", "#/settings");

    const response = (ui, method) => ui.tab.waitForResponse((response) =>
      response.request().method() === method && matches(new URL(response.url())));
    const save = async (ui) => {
      const result = response(ui, "PUT");
      await ui.save.click();
      eq((await result).status(), 200, "Explicit fake port save status");
      await ui.edit.waitFor();
    };
    const noChange = async (ui) => {
      const prior = calls.length;
      await ui.save.click();
      await ui.edit.waitFor();
      eq(calls.length, prior, "Untouched or reverted draft emitted PUT");
      eq(await ui.tab.getByText(toast, { exact: true }).count(), 0, "No-op emitted restart notice");
    };
    const refresh = async (ui) => {
      const gate = delayedRead = hold(ui.client);
      const received = ui.tab.waitForRequest((r) => r.method() === "GET" && matches(new URL(r.url())));
      const reply = response(ui, "GET");
      const action = ui.tab.getByRole("button", { name: "刷新", exact: true });
      await action.click();
      await received;
      await gate.received.promise;
      eq(await action.isDisabled(), true, "Refresh remained pending");
      gate.release.resolve();
      eq(await (await reply).json(), authority, "Refresh read the confirmed fake preferences");
      await ui.tab.getByRole("button", { name: "刷新", exact: true, disabled: false }).waitFor();
    };
    const begin = async (ui, status) => {
      const gate = delayedSave = hold(ui.client, status);
      const requested = ui.tab.waitForRequest((r) => r.method() === "PUT" && matches(new URL(r.url())));
      await ui.save.click();
      await requested;
      await gate.received.promise;
      await ui.spinner.waitFor();
      return gate;
    };
    const settle = async (ui, gate, expected) => {
      const reply = response(ui, "PUT");
      gate.release.resolve();
      eq((await reply).status(), gate.status, "Delayed fake save status");
      await ui.tab.waitForFunction((count) => window.fixturePortsConsumed.length === count, expected);
    };

    try {
      pass[name] = await test({ open, away, back, save, noChange, refresh, begin, settle, calls, value: () => authority });
    } finally {
      for (const gate of holds) gate.release.resolve();
      await Promise.all(opened.map((tab) => tab.close()));
    }
  }

  await scenario("no changes, cancel, revert", async ({ open, save, noChange, calls }) => {
    const a = await open("A");
    await a.edit.click();
    await a.cancel.click();
    await a.edit.waitFor();
    eq(calls.length, 0, "Cancel must not submit");
    await a.edit.click();
    if (mode === "baseline") {
      await save(a);
      eq(calls, [{ client: "A", value: initial, status: 200 }], "Old no-op overwrites with the unchanged snapshot");
      await a.tab.getByText(toast, { exact: true }).waitFor();
      return { oldPutAndRestartNotice: true };
    }
    await noChange(a);
    await a.edit.click();
    await a.service.fill("32202");
    await a.service.fill("32200");
    await noChange(a);
    return { zeroPuts: true, noRestartNotice: true };
  });

  await scenario("independent windows, return to untouched draft", async ({ open, away, back, save, noChange, calls, value }) => {
    const a = await open("A"), b = await open("B");
    await a.edit.click();
    await away(a);
    await b.edit.click();
    await b.service.fill("32201");
    await save(b);
    eq(value(), peer, "B's actual edit was confirmed");
    await back(a);
    eq(await a.service.inputValue(), "32200", "A retained the untouched older draft");
    if (mode === "baseline") await save(a);
    else await noChange(a);
    const expected = mode === "baseline" ? initial : peer;
    eq(calls.map((call) => call.client), mode === "baseline" ? ["B", "A"] : ["B"], "Only genuine edits submit");
    const verify = await open("read-back");
    await verify.card.getByText(String(expected.service_port), { exact: true }).waitFor();
    eq(value(), expected, "An independent browser window read the fake authoritative preference");
    return { returningDidNotOverwritePeer: mode === "candidate", readBack: expected.service_port };
  });

  if (mode === "candidate") {
    await scenario("a server refresh does not change edit intent", async ({ open, refresh, save, noChange, calls, value }) => {
      const a = await open("A"), b = await open("B");
      await a.edit.click();
      await b.edit.click();
      await b.service.fill("32201");
      await save(b);
      await refresh(a);
      eq(await a.service.inputValue(), "32200", "The refresh did not change the opening draft behind the user's back");
      await noChange(a);
      await a.card.getByText("32201", { exact: true }).waitFor();
      eq(calls.map((call) => call.client), ["B"], "Late confirmed reads do not create an edit");
      return { unchangedDraft: true, readBack: value().service_port };
    });
    await scenario("one actual change plus an observed newer other field", async ({ open, refresh, save, calls, value }) => {
      const a = await open("A"), b = await open("B");
      await a.edit.click();
      await a.proxy.fill("32101");
      await b.edit.click();
      await b.service.fill("32201");
      await save(b);
      await refresh(a);
      eq(await a.proxy.inputValue(), "32101", "Late read must not discard typed value");
      await save(a);
      await a.tab.getByText(toast, { exact: true }).waitFor();
      eq(value(), { proxy_port: 32101, service_port: 32201 }, "Genuine change plus a known peer value");
      eq(calls.map((call) => call.client), ["B", "A"], "Both genuine edits were submitted");
      return { preservesObservedUntouchedField: true };
    });
    await scenario("validation, failed return, explicit retry and zero", async ({ open, away, back, begin, settle, calls, value }) => {
      const a = await open("A");
      await a.edit.click();
      await a.proxy.fill("0");
      await a.service.fill("1.5");
      await a.save.click();
      await a.tab.getByText(/服务端口.*0–65535/).waitFor();
      eq(calls.length, 0, "Invalid value must not emit a PUT");
      eq(await a.service.inputValue(), "1.5", "Invalid draft stays visible");
      await a.service.fill("32202");
      const fail = await begin(a, 503);
      await away(a);
      await back(a);
      await a.spinner.waitFor();
      check(await a.proxy.isDisabled() && await a.service.isDisabled() && await a.cancel.isDisabled(),
        "An outstanding save unlocked before its return");
      await settle(a, fail, 1);
      await a.save.waitFor();
      eq(value(), initial, "A failed save must not change the synthetic preferences");
      eq([await a.proxy.inputValue(), await a.service.inputValue()], ["0", "32202"], "Failed save must keep entered values");
      const success = await begin(a, 200);
      await away(a);
      await settle(a, success, 2);
      check(new URL(a.tab.url()).hash === "#/", "The retry completed while the editor was away");
      await back(a);
      await a.edit.waitFor();
      await a.card.getByText("32202", { exact: true }).waitFor();
      eq(calls.map((call) => call.status), [503, 200], "Retries require a new explicit save");
      eq(value(), { proxy_port: 0, service_port: 32202 }, "Explicit zero and two real changes persisted in the fixture");
      return { invalidWrites: 0, pendingLockedOnReturn: true, failedDraftPreserved: true, settledAwayRedrew: true, explicitZero: true };
    });
  }

  return { passed: true, mode, scenarios: pass,
    scope: "Only synthetic port preferences. Full PUT remains; concurrent genuine edits are not reconciled." };
}
