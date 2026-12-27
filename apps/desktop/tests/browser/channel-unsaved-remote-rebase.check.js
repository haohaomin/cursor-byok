// Actual Channel editor, synthetic accepted remote reads. No actual network write.
// Only one exact in-memory PUT per explicit Save, always 503. No real keys/output.
async page => {
  const check = (ok, why) => { if (!ok) throw Error(why); };
  const origin = new URL(page.url()).origin, root = "/__byok-api__/api";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), "Isolated loopback synthetic fixture required");
  const actualTransport = [], popups = [], downloads = [], pickers = [], results = [];
  const onPopup = p => { popups.push("unexpected popup"); void p.close(); };
  const onDownload = d => { downloads.push("unexpected download"); void d.cancel(); };
  const onPicker = () => pickers.push("unexpected picker");
  page.on("popup", onPopup);
  page.on("download", onDownload);
  page.on("filechooser", onPicker);
  const routeGuard = async route => {
    const r = route.request(), u = new URL(r.url());
    if (u.origin !== origin || r.method() !== "GET" || u.pathname === root || u.pathname.startsWith(root + "/")) {
      actualTransport.push({ method: r.method(), kind: u.origin !== origin ? "external" : "actual-api-or-write" });
      return route.abort("blockedbyclient");
    }
    await route.continue();
  };
  await page.route("**/*", routeGuard);
  await page.addInitScript(() => {
    const b = window.channelRebaseBoundary = { openAttempts: 0, clipboardAttempts: 0 };
    window.open = () => { b.openAttempts++; return null; };
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      async writeText() { b.clipboardAttempts++; throw Error("Synthetic fixture forbids clipboard"); },
      async readText() { b.clipboardAttempts++; throw Error("Synthetic fixture forbids clipboard"); },
    } });
  });
  const frames = () => page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done))));
  });
  const modes = ["ordinary", "local-name-remote-connection", "local-name-remote-connection-hidden",
    "local-connection-remote-name", "same-name-conflict", "connection-conflict"];
  const originalName = "Original synthetic rebase channel";
  const localName = "Local synthetic rebase rename";
  const remoteName = "Remote synthetic rebase rename";
  // URLs are artificial .invalid. The invented key and Header values are
  // generated INSIDE the page; only versions/booleans are returned.
  const localAddress = "https://channel-rebase-fixture.invalid/local-address";
  const fixtureError = "Synthetic channel rebase write deliberately refused";
  try {
    for (const mode of modes) {
      const begin = { transport: actualTransport.length, downloads: downloads.length, popups: popups.length, pickers: pickers.length };
      const hidden = mode.endsWith("-hidden"), conflict = mode.endsWith("-conflict");
      const localEditsName = mode !== "local-connection-remote-name" && mode !== "connection-conflict";
      const remoteChangesName = mode === "local-connection-remote-name" || mode === "same-name-conflict";
      const remoteChangesConnection = mode === "local-name-remote-connection" || hidden || mode === "connection-conflict";
      const remoteChanges = remoteChangesName || remoteChangesConnection;
      const entry = new URL("/__byok-api__/tests/browser/channels.html", origin);
      entry.searchParams.set("locale", "zh-CN");
      entry.searchParams.set("channelRebase", mode);
      entry.hash = "/model-groups";
      await page.setViewportSize({ width: 1100, height: 900 });
      await page.goto(entry.href, { waitUntil: "domcontentloaded", timeout: 60000 });
      await page.getByRole("navigation").getByRole("link", { name: /^Cursor/ }).waitFor({ state: "visible", timeout: 60000 });
      const setup = await page.evaluate(async ({
        mode, localEditsName, remoteChangesName, remoteChangesConnection, remoteChanges,
        originalName, localName, remoteName, localAddress, fixtureError, root
      }) => {
        if (!window.channelFixture || "__TAURI_INTERNALS__" in window) throw Error("Fictional web-only channels fixture required");
        const f = window.channelFixture, prior = window.fetch.bind(window);
        if (f.events.length) throw Error("Synthetic channels fixture has unexpected preexisting writes");
        const id = "fictional-channel-rebase";
        const original = {
          id, name: originalName, type: "openai", base_url: "https://channel-rebase-fixture.invalid/original-address",
          use_full_url: false,
          api_key: "SYNTHETIC_ONLY_" + "original_" + "not_a_credential",
          openai_endpoint: "/v1/responses", custom_headers_enabled: true,
          custom_headers: { "x-fixture-rebase": "SYNTHETIC_ORIGINAL_HEADER" },
          model_hashes: [], sort_order: 0, created_at_ms: 100, updated_at_ms: 100,
        };
        const remote = {
          ...structuredClone(original), name: remoteChangesName ? remoteName : originalName,
          ...(remoteChangesConnection ? {
            base_url: "https://channel-rebase-fixture.invalid/remote-address",
            api_key: "SYNTHETIC_ONLY_" + "remote_" + "not_a_credential",
            openai_endpoint: "/v1/chat/completions",
            custom_headers: { "x-fixture-rebase": "SYNTHETIC_REMOTE_HEADER" },
          } : {}),
          updated_at_ms: remoteChanges ? 200 : 100,
        };
        const local = {
          ...structuredClone(original), name: localEditsName ? localName : originalName,
          ...(localEditsName ? {} : { base_url: localAddress }),
        };
        const fields = ["type", "base_url", "use_full_url", "api_key", "openai_endpoint", "custom_headers_enabled", "custom_headers"];
        const connection = value => Object.fromEntries(fields.map(field => [field, value?.[field]]));
        const eqConnection = (a, b) => JSON.stringify(connection(a)) === JSON.stringify(connection(b));
        const version = value => eqConnection(value, remote) && remoteChangesConnection ? "remote" :
          eqConnection(value, local) && !localEditsName ? "local" :
            eqConnection(value, original) ? "original" : "unrecognized";
        const nameVersion = value => value === localName ? "local" : value === remoteName ? "remote" :
          value === originalName ? "original" : "unrecognized";
        const addressVersion = value => value === localAddress ? "local" :
          remoteChangesConnection && value === remote.base_url ? "remote" :
          value === original.base_url ? "original" : "unrecognized";
        const keyVersion = value => remoteChangesConnection && value === remote.api_key ? "remote" :
          value === original.api_key ? "original" : "unrecognized";
        const headerVersion = value => {
          // Compare actual valid JSON string map, not the presence of a marker.
          // Whitespace and object key order are semantically irrelevant.
          let parsed;
          try { parsed = JSON.parse(String(value ?? "").replaceAll("\u00a0", " ")); }
          catch { return "unrecognized"; }
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
              Object.values(parsed).some(value => typeof value !== "string")) return "unrecognized";
          const signature = map => JSON.stringify(Object.entries(map).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0));
          const actual = signature(parsed);
          if (remoteChangesConnection && actual === signature(remote.custom_headers)) return "remote";
          if (actual === signature(original.custom_headers)) return "original";
          return "unrecognized";
        };
        // Clear only disposable fixture catalog. An empty channel is valid.
        f.catalog = { selection: { mode: "all" }, channels: [structuredClone(original)] };
        const a = window.channelRebaseAudit = {
          mode, attempts: [], blocked: [], reads: [], published: null,
          nameVersion, addressVersion, keyVersion, headerVersion,
        };
        // No original invented connection details are allowed in emitted evidence.
        // Compare the serialized version-only report to the actual page-memory fixture values.
        a.reportSafe = report => {
          const emitted = JSON.stringify(report);
          const forbidden = [original.base_url, remote.base_url, localAddress, original.api_key, remote.api_key,
            original.custom_headers["x-fixture-rebase"], remote.custom_headers["x-fixture-rebase"]];
          return forbidden.every(value => typeof value === "string" && value.length > 0 && !emitted.includes(value));
        };
        // Exact finite known body combinations. Old stale payload and intended
        // rebased payload are both captured as refusal, never delegated.
        const versionFields = new Set([...fields, "name", "id", "model_hashes", "sort_order", "created_at_ms", "updated_at_ms"]);
        const safeBody = body => body && typeof body === "object" && !Array.isArray(body) &&
          Object.keys(body).every(k => versionFields.has(k)) &&
          nameVersion(body.name) !== "unrecognized" && version(body) !== "unrecognized" &&
          (body.id === undefined || body.id === id) &&
          (body.model_hashes === undefined || Array.isArray(body.model_hashes) && body.model_hashes.length === 0) &&
          (body.sort_order === undefined || body.sort_order === 0) &&
          (body.created_at_ms === undefined || body.created_at_ms === 100) &&
          (body.updated_at_ms === undefined || body.updated_at_ms === 100 || body.updated_at_ms === 200);
        window.fetch = (input, init) => {
          const u = new URL(input instanceof Request ? input.url : input instanceof URL ? input.href : input, location.href);
          const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
          const path = u.pathname;
          if (u.origin !== location.origin || !path.startsWith(root + "/")) {
            a.blocked.push({ method, kind: "external-or-nonfixture" });
            return Promise.resolve(Response.json({ message: "Synthetic fixture forbids actual transport" }, { status: 403 }));
          }
          if (method !== "GET") {
            if (method !== "PUT" || path !== root + "/channels/" + id || u.search || a.attempts.length !== 0) {
              a.blocked.push({ method, kind: "unexpected-write-path-or-count" });
              return Promise.resolve(Response.json({ message: "Synthetic fixture blocks unexpected operation" }, { status: 403 }));
            }
            let body;
            try { body = JSON.parse(String(init?.body ?? "")); } catch {}
            if (!safeBody(body)) {
              a.blocked.push({ method, kind: "unknown-body" });
              return Promise.resolve(Response.json({ message: "Synthetic fixture refuses unknown body" }, { status: 403 }));
            }
            a.attempts.push({ method: "PUT", target: "fictional-reviewed-channel", name: nameVersion(body.name),
              connection: version(body), keyVersion: keyVersion(body.api_key),
              headerVersion: headerVersion(JSON.stringify(body.custom_headers)), protocol:
                body.openai_endpoint === "/v1/chat/completions" ? "chat" : "responses", status: 503 });
            // Never mutate even the synthetic catalog on this observed submission.
            return Promise.resolve(Response.json({ message: fixtureError }, { status: 503 }));
          }
          if (/\/(?:discover|test|export|import|open-external-url|actions)(?:\/|$)/u.test(path)) {
            a.blocked.push({ method, kind: "forbidden-read-action" });
            return Promise.resolve(Response.json({ message: "Synthetic fixture forbids action" }, { status: 403 }));
          }
          a.reads.push({ path: path.slice(root.length), route: location.hash });
          if (path === root + "/settings/commit") return Promise.resolve(Response.json({
            model_id: "", prompt: "FIXTURE ONLY", prompt_locale: "zh-CN", default_prompt: "FIXTURE ONLY",
          }));
          return prior(input, init);
        };
        const { appStore } = await import("/__byok-api__/src/shared/store/appStore.ts");
        const observed = () => {
          const snap = appStore.getSnapshot(), list = snap.modelChannels.channels;
          const current = list.find(c => c.id === id);
          return { exactCount: list.length === 1, present: !!current, sameGeneration: current?.created_at_ms === original.created_at_ms,
            stableMembership: Array.isArray(current?.model_hashes) && current.model_hashes.length === 0,
            name: nameVersion(current?.name), connection: version(current), latestTimestamp: current?.updated_at_ms === (remoteChanges && a.published ? 200 : 100),
            cursorBusy: snap.cursorBusy, readError: !!snap.error };
        };
        a.snapshot = () => ({
          attempts: structuredClone(a.attempts), blocked: structuredClone(a.blocked),
          reads: a.reads.length, catalogReads: a.reads.filter(x => x.path === "/channels").length,
          accepted: observed(), published: a.published,
          syntheticCatalogUnchanged: f.catalog.channels.length === 1 &&
            f.catalog.channels[0].id === id && f.catalog.channels[0].created_at_ms === original.created_at_ms &&
            Array.isArray(f.catalog.channels[0].model_hashes) && f.catalog.channels[0].model_hashes.length === 0 &&
            nameVersion(f.catalog.channels[0].name) === (a.published && remoteChangesName ? "remote" : "original") &&
            eqConnection(f.catalog.channels[0], a.published && remoteChanges ? remote : original),
          originalFixtureWrites: f.events.length,
        });
        a.publishRemote = async () => {
          if (!remoteChanges || a.published) throw Error("Invalid synthetic remote publication step");
          const before = a.reads.filter(x => x.path === "/channels").length;
          // This is an independent accepted directory read, not a product write.
          f.catalog = { selection: { mode: "all" }, channels: [structuredClone(remote)] };
          await appStore.refresh();
          const snap = appStore.getSnapshot(), list = snap.modelChannels.channels;
          const current = list.find(c => c.id === id);
          a.published = {
            exactCount: list.length === 1, sameId: !!current && current.id === id,
            sameGeneration: current?.created_at_ms === original.created_at_ms,
            stableMembership: Array.isArray(current?.model_hashes) && current.model_hashes.length === 0,
            latestTimestamp: current?.updated_at_ms === 200,
            nameCorrect: current?.name === remote.name,
            connectionCorrect: eqConnection(current, remote),
            noReadFailure: !snap.error,
            newCatalogRead: a.reads.filter(x => x.path === "/channels").length > before,
            route: location.hash,
          };
          return structuredClone(a.published);
        };
        await appStore.refresh();
        return a.snapshot();
      }, { mode, localEditsName, remoteChangesName, remoteChangesConnection, remoteChanges,
        originalName, localName, remoteName, localAddress, fixtureError, root });
      check(setup.accepted.exactCount && setup.accepted.present && setup.accepted.sameGeneration && setup.accepted.stableMembership &&
        setup.accepted.name === "original" &&
        setup.accepted.connection === "original" && setup.accepted.latestTimestamp && !setup.accepted.readError &&
        setup.catalogReads > 0 && setup.attempts.length === 0 && setup.blocked.length === 0 &&
        setup.originalFixtureWrites === 0, "Original synthetic channel not accepted");

      await page.getByRole("navigation").getByRole("link", { name: /^Cursor/ }).click();
      await page.waitForURL(u => u.hash === "#/harness/cursor");
      const openExisting = label => page.getByRole("button", { name: label + " · 0", exact: true }).locator("../..")
        .getByRole("button", { name: "编辑渠道", exact: true }).click();
      await openExisting(originalName);
      const dialog = page.getByRole("dialog", { name: "编辑渠道", exact: true });
      const name = dialog.getByRole("textbox", { name: "渠道名称", exact: true });
      const address = dialog.getByRole("textbox", { name: "服务器地址", exact: true });
      const secret = dialog.getByRole("textbox", { name: /^API Key(?: 显示敏感内容)?$/ });
      const headers = dialog.locator(".monaco-editor .view-lines");
      const save = dialog.getByRole("button", { name: "保存", exact: true });
      const cancel = dialog.getByRole("button", { name: "取消", exact: true });
      const headerToggle = dialog.getByRole("checkbox", { name: "自定义 Headers", exact: true });
      const protocol = dialog.getByRole("button", { name: /^请求协议/ });
      const modelType = dialog.getByRole("button", { name: /^模型类型/ });
      const fullUrl = dialog.getByRole("checkbox", { name: "使用完整请求地址", exact: true });
      const snapshot = () => page.evaluate(() => window.channelRebaseAudit.snapshot());
      const inspectDraft = async () => ({
        name: await name.evaluate(el => window.channelRebaseAudit.nameVersion(el.value)),
        address: await address.evaluate(el => window.channelRebaseAudit.addressVersion(el.value)),
        key: await secret.evaluate(el => window.channelRebaseAudit.keyVersion(el.value)),
        header: await headers.evaluate(el => {
          // Real rendered Monaco lines (small fixture fits editor), assembled
          // entirely in page memory. Never return the Header text itself.
          const lines = [...el.querySelectorAll(".view-line")];
          if (!lines.length) return "unrecognized";
          return window.channelRebaseAudit.headerVersion(lines.map(line => line.textContent ?? "").join("\n"));
        }),
        headersEnabled: await headerToggle.isChecked(),
        type: /OpenAI/.test((await modelType.textContent()) ?? "") ? "openai" : "unrecognized",
        useFullUrl: await fullUrl.isChecked(),
        protocol: /Chat Completions API/.test((await protocol.textContent()) ?? "") ? "chat" : "responses",
        editable: await name.isEditable() && await address.isEditable(),
      });
      await dialog.waitFor({ state: "visible", timeout: 60000 });
      await headers.waitFor({ state: "visible", timeout: 60000 });
      const initial = await inspectDraft();
      check(initial.name === "original" && initial.address === "original" && initial.key === "original" &&
        initial.header === "original" && initial.headersEnabled && initial.type === "openai" && !initial.useFullUrl &&
        initial.protocol === "responses", "Wrong original synthetic draft");
      const editedField = localEditsName ? name : address;
      await editedField.fill(localEditsName ? localName : localAddress);
      await editedField.focus();
      const activeHandle = await editedField.elementHandle();
      check(!!activeHandle && await activeHandle.evaluate(el => el === document.activeElement), "Local edit focus not established");
      const localBefore = await inspectDraft();
      check(localBefore.name === (localEditsName ? "local" : "original") &&
        localBefore.address === (localEditsName ? "original" : "local") &&
        (await snapshot()).attempts.length === 0, "Local edit not accepted or auto-saved");

      let publication = null;
      if (remoteChanges) {
        if (hidden) {
          await page.evaluate(() => { location.hash = "/model-groups"; });
          await page.waitForURL(u => u.hash === "#/model-groups");
          await dialog.waitFor({ state: "hidden" });
          await page.waitForTimeout(700);
          check(await page.locator('[role="dialog"]').count() === 0, "Channel editor still mounted after full synthetic Activity hide");
        }
        publication = await page.evaluate(() => window.channelRebaseAudit.publishRemote());
        check(publication.exactCount && publication.sameId && publication.sameGeneration && publication.stableMembership && publication.latestTimestamp &&
          publication.nameCorrect && publication.connectionCorrect && publication.noReadFailure && publication.newCatalogRead &&
          publication.route === (hidden ? "#/model-groups" : "#/harness/cursor"), "Actual new same-ID directory publication not accepted");
        if (hidden) {
          await page.evaluate(() => { location.hash = "/harness/cursor"; });
          await page.waitForURL(u => u.hash === "#/harness/cursor");
          await dialog.waitFor({ state: "visible", timeout: 60000 });
          await headers.waitFor({ state: "visible", timeout: 60000 });
        }
      }
      await frames();
      const focusRetained = hidden ? null : await activeHandle.evaluate(el => el.isConnected && el === document.activeElement);
      await activeHandle.dispose();
      const afterRead = await inspectDraft();
      const beforeSave = await snapshot();
      check(beforeSave.attempts.length === 0 && beforeSave.blocked.length === 0 && beforeSave.accepted.sameGeneration &&
        beforeSave.accepted.stableMembership, "Accepted same-generation read must not dispatch any save");
      const localRetained = localEditsName ? afterRead.name === "local" : afterRead.address === "local";
      const expectedName = remoteChangesName && !localEditsName ? "remote" : localEditsName ? "local" : "original";
      const expectedConnection = !localEditsName ? "local" : remoteChangesConnection ? "remote" : "original";
      const expectedDOM = {
        name: expectedName,
        address: expectedConnection,
        key: expectedConnection === "remote" ? "remote" : "original",
        header: expectedConnection === "remote" ? "remote" : "original",
        protocol: expectedConnection === "remote" ? "chat" : "responses",
      };
      const matchesDraft = draft => Object.entries(expectedDOM).every(([k, v]) => draft[k] === v) &&
        draft.headersEnabled && draft.type === "openai" && !draft.useFullUrl && draft.editable;
      const visibleConflict = async () => {
        const text = (await dialog.locator('[role="alert"],[role="status"]').allTextContents()).join(" ");
        return !text.includes(fixtureError) && /配置/.test(text) && /变化|变更|冲突|更新|重新|刷新/.test(text);
      };
      let saveClicked = false, conflictNotice = false, localError = false;
      if (await save.isEnabled()) {
        // Explicit user Save. Baseline may emit stale synthetic PUT; candidate
        // may guard a conflict locally. No actual operation ever reaches network.
        await save.click();
        saveClicked = true;
        await frames();
        // Wait for ordinary refused receipt OR a local conflict warning.
        await page.waitForFunction(() => {
          const a = window.channelRebaseAudit, d = document.querySelector('[role="dialog"]');
          return a.attempts.length > 0 || a.blocked.length > 0 ||
            [...(d?.querySelectorAll('[role="alert"],[role="status"]') ?? [])].some(el => /配置/.test(el.textContent ?? "") &&
              /变化|变更|冲突|更新|重新|刷新/.test(el.textContent ?? ""));
        }, null, { timeout: 10000 });
      }
      const outcome = await snapshot();
      check(outcome.blocked.length === 0, "Unexpected mocked body or operation; fixture is inconclusive rather than authorized");
      if (outcome.attempts.length) {
        await dialog.getByRole("alert").filter({ hasText: fixtureError }).waitFor({ state: "visible", timeout: 10000 });
        await page.waitForFunction(() => !window.channelRebaseAudit.snapshot().accepted.cursorBusy);
        localError = true;
      } else if (conflict) {
        await frames();
        conflictNotice = await visibleConflict();
        // A transient global toast is not the proposed recoverable conflict state.
        if (conflictNotice) { await page.waitForTimeout(3300); conflictNotice = await visibleConflict(); }
      }
      const afterAttempt = await inspectDraft();
      const atomicLocalConflictDraft = draft => draft.name === (localEditsName ? "local" : "original") &&
        draft.address === (localEditsName ? "original" : "local") && draft.key === "original" && draft.header === "original" &&
        draft.protocol === "responses" && draft.headersEnabled && draft.type === "openai" && !draft.useFullUrl && draft.editable;
      const atomicConflictDraftRetained = conflict ? [afterRead, afterAttempt].every(atomicLocalConflictDraft) : null;
      const attempted = outcome.attempts[0];
      // Core actual baseline witness. Only the unchanged, non-overlapping
      // field being overwritten in a real intercepted PUT counts as stale.
      // A proposed conflict-policy difference or mere UI display is not this evidence.
      const staleUntouchedWrite = !conflict && remoteChanges && !!publication && saveClicked &&
        outcome.attempts.length === 1 && attempted?.method === "PUT" && attempted?.status === 503 &&
        (localEditsName && remoteChangesConnection && attempted.name === "local" && attempted.connection === "original" ||
          !localEditsName && remoteChangesName && attempted.name === "original" && attempted.connection === "local");
      let pass;
      if (conflict) {
        pass = localRetained && atomicConflictDraftRetained &&
          outcome.attempts.length === 0 && conflictNotice && afterAttempt.editable && (hidden || focusRetained);
      } else {
        const attempt = outcome.attempts[0];
        pass = saveClicked && localRetained && matchesDraft(afterRead) && matchesDraft(afterAttempt) &&
          outcome.attempts.length === 1 && attempt?.method === "PUT" && attempt?.status === 503 &&
          attempt?.name === expectedName && attempt?.connection === expectedConnection &&
          localError && (hidden || focusRetained);
      }
      // Outcome evidence is version-only. Explicit cancel then fresh reopen:
      // latest accepted remote config must remain intact, no stale local error.
      await cancel.click(); await dialog.waitFor({ state: "hidden", timeout: 10000 });
      const currentName = remoteChangesName ? remoteName : originalName;
      await openExisting(currentName);
      await dialog.waitFor({ state: "visible", timeout: 10000 });
      await headers.waitFor({ state: "visible", timeout: 10000 });
      const reopened = await inspectDraft();
      const recovered = reopened.name === (remoteChangesName ? "remote" : "original") &&
        reopened.address === (remoteChangesConnection ? "remote" : "original") &&
        reopened.key === (remoteChangesConnection ? "remote" : "original") &&
        reopened.header === (remoteChangesConnection ? "remote" : "original") &&
        reopened.protocol === (remoteChangesConnection ? "chat" : "responses") &&
        reopened.headersEnabled && reopened.type === "openai" && !reopened.useFullUrl && reopened.editable && await dialog.getByRole("alert").count() === 0;
      check(recovered, "Cancel/reopen failed to recover accepted remote channel or leaked stale alert");
      await cancel.click(); await dialog.waitFor({ state: "hidden", timeout: 10000 });
      const final = await snapshot();
      const boundary = await page.evaluate(() => ({ ...window.channelRebaseBoundary }));
      const safe = final.blocked.length === 0 && final.originalFixtureWrites === 0 && final.accepted.sameGeneration &&
        final.accepted.stableMembership && final.syntheticCatalogUnchanged && final.attempts.length === outcome.attempts.length &&
        boundary.openAttempts === 0 && boundary.clipboardAttempts === 0 &&
        actualTransport.length === begin.transport && popups.length === begin.popups &&
        downloads.length === begin.downloads && pickers.length === begin.pickers;
      check(safe, "Any real transport, synthetic catalog mutation, opener, clipboard, picker, download or extra write invalidates fixture");
      const evidence = {
        mode, passed: pass && recovered, publication, initial, localBefore, afterRead, afterAttempt, reopened,
        expectedName, expectedConnection, focusRetained, localRetained, saveClicked, conflictNotice, localError,
        staleUntouchedWrite, atomicConflictDraftRetained,
        conflictPolicyAttemptObserved: conflict && outcome.attempts.length > 0,
        outgoing: outcome.attempts, recovered, catalogReads: final.catalogReads, noFakeMutation: final.syntheticCatalogUnchanged,
        denied: final.blocked.length, actualTransport: actualTransport.length - begin.transport,
      };
      check(await page.evaluate(report => window.channelRebaseAudit.reportSafe(report), evidence),
        "Refused report containing invented raw connection detail");
      results.push(evidence);
      console.log("SYNTHETIC CHANNEL UNSAVED REBASE", JSON.stringify(evidence));
    }
  } finally {
    await page.unroute("**/*", routeGuard);
    page.off("popup", onPopup); page.off("download", onDownload); page.off("filechooser", onPicker);
  }
  return { passed: results.length === modes.length && results.every(r => r.passed),
    actualStaleUntouchedWriteModes: results.filter(r => r.staleUntouchedWrite).map(r => r.mode),
    // The root must see >=1 real witness above on exact baseline before
    // declaring the non-overlapping stale PUT defect reproduced. These policy
    // attempts are separate and never evidence of real backend mutation.
    conflictPolicyAttemptModes: results.filter(r => r.conflictPolicyAttemptObserved).map(r => r.mode),
    results, actualTransport: actualTransport.length, popups: popups.length, downloads: downloads.length,
    pickers: pickers.length, actualProviderCalls: 0, actualChannelWrites: 0, syntheticOnly: true };
}
