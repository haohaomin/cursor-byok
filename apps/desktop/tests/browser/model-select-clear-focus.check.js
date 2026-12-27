// Static prep for real keyboard paths in two actual ModelSelect owners.
// No save, apply, provider/model action, or real API. The application fixture
// installs local synthetic data before React. The harness must deny real traffic.
async page => {
  const origin = new URL(page.url()).origin;
  const assert = (ok, message, details) => { if (!ok) throw new Error(message + (details === undefined ? "" : ": " + JSON.stringify(details))); };
  const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const cases = [];
  for (const owner of ["alias", "overview"]) {
    for (const key of ["Enter", "Space", "pointer"]) {
      const entry = new URL("/__byok-api__/tests/browser/aliases.html?locale=zh-CN", origin);
      entry.hash = owner === "alias" ? "/model-groups" : "/";
      entry.searchParams.set("clearFocusMode", owner + "-" + key);
      await page.setViewportSize({ width: 1100, height: 720 });
      await page.goto(entry.href);
      const open = page.getByRole("button", { name: owner === "alias" ? "新建模型组" : "自定义", exact: true });
      await open.waitFor();
      await page.evaluate(() => {
        const original = window.fetch.bind(window);
        const probe = window.modelClearFocusProbe = { denied: [], filteredReads: [] };
        window.fetch = (input, init) => {
          const url = new URL(input instanceof Request ? input.url : input, location.href);
          const method = String(init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
          if (method !== "GET" || url.origin !== location.origin) {
            probe.denied.push([method, url.pathname]);
            return Promise.resolve(Response.json({ message: "Synthetic read-only draft" }, { status: 405 }));
          }
          if (url.searchParams.has("model_hashes")) {
            probe.filteredReads.push("unexpected applied model filter");
          }
          return original(input, init);
        };
      });
      await open.click();
      const dialog = page.getByRole("dialog", { name: owner === "alias" ? "编辑模型组" : "自定义概览筛选", exact: true });
      await dialog.waitFor();
      const modelLabel = owner === "alias" ? "选择模型" : "模型";
      const emptyLabel = owner === "alias" ? "未选择模型" : "全部";
      const trigger = dialog.getByRole("button", { name: new RegExp("^筛选项：" + modelLabel + "，") });
      const empty = dialog.getByRole("button", { name: "筛选项：" + modelLabel + "，" + emptyLabel, exact: true });
      const one = dialog.getByRole("button", { name: "筛选项：" + modelLabel + "，已选 1 项", exact: true });
      const clear = dialog.getByRole("button", { name:"清除" + modelLabel + "筛选", exact: true });
      const cancel = dialog.getByRole("button", { name: "取消", exact: true });
      const name = dialog.getByRole("textbox", { name: "模型组名称", exact: true });
      const start = dialog.getByRole("textbox", { name: "开始时间", exact: true });
      const end = dialog.getByRole("textbox", { name: "结束时间", exact: true });
      const draftName = "Synthetic unsaved model group";
      const time = ["2026-12-01 10:00", "2026-12-01 11:00"];
      if (owner === "alias") await name.fill(draftName);
      else { await start.fill(time[0]); await end.fill(time[1]); }
      await empty.waitFor();
      const original = await trigger.elementHandle();
      assert(original, "Missing stable picker trigger");
      const isOriginalFocused = () => original.evaluate(el => el === document.activeElement);
      const selection = async () => {
        await empty.focus(); await page.keyboard.press("Enter");
        const list = page.getByRole("listbox", { name: modelLabel, exact: true });
        await list.waitFor();
        await list.getByRole("option", { name: "GPT-5.2", exact: true }).click();
        await page.keyboard.press("Escape");
        await list.waitFor({ state: "hidden" }); await one.waitFor(); await frame();
        assert(await isOriginalFocused(), "Ordinary Escape should restore the same model picker trigger");
      };
      await selection();
      // After the trigger's normal Tab step, use the actual clear control.
      // Do not focus or reopen anything between clearing and the following Tab.
      if (key === "pointer") await clear.click();
      else {
        await page.keyboard.press("Tab");
        assert(await clear.evaluate(el => el === document.activeElement), "Clear must be reachable by real Tab");
        await page.keyboard.press(key);
      }
      await frame();
      const observation = { clearRemoved: !await clear.isVisible(), remainedOpen: await dialog.isVisible(),
        focusAfter: await page.evaluate(() => ({ tag:document.activeElement?.tagName, name:document.activeElement?.getAttribute("aria-label"), text:(document.activeElement?.textContent||"").trim().slice(0,80) })) };
      assert(observation.clearRemoved, "Clear must remove the selected-count action");
      if (observation.remainedOpen) {
        observation.clearedSelection = await empty.isVisible();
        observation.sameTrigger = await trigger.evaluate((el, orig) => el === orig && el.isConnected && !el.disabled, original);
        observation.returnedToTrigger = await isOriginalFocused();
        assert(observation.clearedSelection && observation.sameTrigger, "Clear must retain the same trigger with an empty model draft", observation);
      }
      if (key !== "pointer") {
        await page.keyboard.press("Tab"); await frame();
        observation.openAfterTab = await dialog.isVisible();
        observation.nextIsCancel = observation.openAfterTab && await cancel.evaluate(el => el === document.activeElement);
        observation.focusAfterTab = await page.evaluate(() => ({ tag: document.activeElement?.tagName,
          name: document.activeElement?.getAttribute("aria-label"), text: (document.activeElement?.textContent || "").trim().slice(0, 80) }));
        if (owner === "alias" && observation.openAfterTab) observation.nextIsName = await name.evaluate(el => el === document.activeElement);
      }
      if (await dialog.isVisible()) {
        observation.otherDraftRetained = owner === "alias" ? await name.inputValue() === draftName
          : await start.inputValue() === time[0] && await end.inputValue() === time[1];
        // Ordinary pointer clear and reselection/cancellation remain functional.
        if (key === "pointer") await selection();
        await cancel.click(); await dialog.waitFor({ state:"hidden" });
      } else observation.otherDraftRetained = false;
      // No save/apply. New explicit opening uses an empty model draft, and no
      // synthetic management mutations or model-filter queries escaped.
      await open.click(); await dialog.waitFor(); await empty.waitFor();
      observation.cleanReopen = owner === "alias" ? await name.inputValue() === ""
        : (await start.inputValue()) !== time[0] && (await end.inputValue()) !== time[1];
      await cancel.click(); await dialog.waitFor({ state:"hidden" });
      const audit = await page.evaluate(() => ({ ...window.modelClearFocusProbe,
        aliasCount: window.aliasFixture.aliases.length }));
      assert(audit.denied.length === 0 && audit.filteredReads.length === 0 && audit.aliasCount === 0, "Draft-only fixture boundary violated", audit);
      const passed = key === "pointer" ? observation.remainedOpen && observation.clearedSelection && observation.otherDraftRetained && observation.cleanReopen
        : observation.remainedOpen && observation.clearedSelection && observation.sameTrigger && observation.returnedToTrigger &&
          observation.openAfterTab && observation.nextIsCancel && observation.otherDraftRetained && observation.cleanReopen;
      cases.push({ owner, key, passed, observation, audit });
    }
  }
  return { passed: cases.every(c => c.passed), cases, boundary: "Only fictional alias and range drafts; no save, apply, backend writes or real data/services" };
}
