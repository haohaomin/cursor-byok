async (page, { mode = "candidate" } = {}) => {
  const check = (ok, why) => { if (!ok) throw new Error(why); };
  const alpha = "Fixture OpenAI limits", beta = "Fixture Anthropic limits";
  const keys = {
    context_window_tokens: "上下文窗口 Token",
    max_completion_tokens: "最大输出 Token",
    anthropic_max_tokens: "最大输出 Token",
    thinking_budget_tokens: "思考预算 Token",
  };
  const status = () => page.getByRole("status").filter({ hasText: "必须是大于 0 的整数" });
  const waitFor = (fn, ...params) => page.waitForFunction(fn, ...params);
  const state = () => page.evaluate(() => {
    const x = window.tokenLimitsFixture;
    return { writes: x.writes, tests: x.tests, discoveries: x.discoveries, models: x.models(), events: x.events, unexpected: x.unexpected };
  });
  const resetEvents = () => page.evaluate(() => { window.tokenLimitsFixture.events.length = 0; });
  const paint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const open = async (name) => {
    await page.getByText(name, { exact: true }).locator("xpath=..").getByRole("button", { name: "编辑", exact: true }).click();
    const modal = page.getByRole("dialog", { name: "编辑模型", exact: true });
    await modal.waitFor(); return modal;
  };
  const reload = async () => { await page.reload(); await page.getByText(alpha, { exact: true }).waitFor(); };
  const field = (modal, key) => modal.getByRole("spinbutton", { name: new RegExp(keys[key]) });
  const note = (modal) => modal.getByRole("textbox", { name: /^备注/ });
  const typeNumber = async (input, sample) => {
    await resetEvents();
    if (sample === "incomplete") {
      await input.press("End");
      await input.press("e");
    } else if (sample === "blank-incomplete") {
      check((await input.inputValue()) === "", "Blank incomplete control must start empty");
      await input.press("Minus");
    } else if (sample === "clear") {
      await input.press("ControlOrMeta+a");
      await input.press("Backspace");
    } else {
      await input.fill(sample);
    }
    const native = (await state()).events.at(-1);
    if (sample === "incomplete" || sample === "blank-incomplete") {
      check(native?.trusted && native.badInput && native.value === "", `Browser did not produce trusted badInput for ${sample}: ${JSON.stringify(native)}`);
    } else if (sample === "clear") {
      check(native?.trusted && !native.badInput && native.value === "", `Browser did not report a genuine clear: ${JSON.stringify(native)}`);
    } else {
      check(native?.trusted && !native.badInput && native.value === sample, `Browser did not expose input ${sample}: ${JSON.stringify(native)}`);
    }
    return native;
  };
  const results = {};
  const attempts = [];
  const compareBlocked = async (modal, name, key, sample, action) => {
    const input = field(modal, key);
    const native = await typeNumber(input, sample);
    const sentinel = "inert note after invalid " + key;
    await note(modal).fill(sentinel);
    const old = await state();
    const invalidAnnounced = (await input.getAttribute("aria-invalid")) === "true";
    const invalidVisibleText = await input.inputValue();
    await modal.getByRole("button", { name: action, exact: true }).click();
    if (mode === "baseline") {
      await waitFor(([writes, tests, testing]) => {
        const v = window.tokenLimitsFixture;
        return v.writes.length > writes && (!testing || v.tests > tests);
      }, [old.writes.length, old.tests, action === "保存并测试"]);
      const next = await state();
      attempts.push({ name, key, sample, action, native, posted: next.writes.at(-1).inputs[0][key], tests: next.tests - old.tests });
      return;
    }
    await status().waitFor(); await paint();
    const next = await state();
    check(invalidAnnounced && (sample === "incomplete" || sample === "blank-incomplete" || invalidVisibleText === sample),
      `Invalid numeric draft lost its presentation for ${name}/${key}/${sample}: ${invalidVisibleText}`);
    check(await modal.isVisible() && (await note(modal).inputValue()) === sentinel,
      `Blocked ${action} should keep the same draft including unrelated edits`);
    check(next.writes.length === old.writes.length && next.tests === old.tests && JSON.stringify(old.models) === JSON.stringify(next.models),
      `Invalid ${action} sent a mutation/test or changed a confirmed model`);
    attempts.push({ name, key, sample, action, native, writes: 0, tests: 0 });
  };
  const validSave = async (modal, key, sample, expected, { action = "保存", expectedNote } = {}) => {
    await typeNumber(field(modal, key), sample);
    const previous = await state();
    check(!await field(modal, key).getAttribute("aria-invalid"), `Correcting ${key} stayed invalid`);
    await modal.getByRole("button", { name: action, exact: true }).click();
    await waitFor(([writes, tests, testing]) => {
      const f = window.tokenLimitsFixture;
      return f.writes.length > writes && (!testing || f.tests > tests);
    }, [previous.writes.length, previous.tests, action === "保存并测试"]);
    if (action === "保存") await modal.waitFor({ state: "hidden" });
    else await modal.getByText(/速度：/).waitFor();
    const next = await state();
    const input = next.writes.at(-1).inputs[0];
    check(next.writes.length === previous.writes.length + 1 && input[key] === expected &&
      (expectedNote === undefined || input.note === expectedNote) && next.tests === previous.tests + (action === "保存并测试" ? 1 : 0),
      `Valid ${key} did not send exactly the intended fake payload: ${JSON.stringify(input)}`);
  };

  for (const [name, key] of [[alpha, "context_window_tokens"], [alpha, "max_completion_tokens"], [beta, "anthropic_max_tokens"], [beta, "thinking_budget_tokens"]]) {
    for (const sample of ["512.25", "incomplete"]) {
      await reload();
      const modal = await open(name);
      await compareBlocked(modal, name, key, sample, "保存");
      if (mode === "candidate" && sample === "incomplete") {
        await validSave(modal, key, "clear", null, { expectedNote: "inert note after invalid " + key });
      }
    }
  }
  results.allFourFields = true;

  let modal;
  for (const sample of ["655.75", "incomplete"]) {
    await reload(); modal = await open(alpha);
    await compareBlocked(modal, alpha, "max_completion_tokens", sample, "保存并测试");
    if (mode === "candidate" && sample === "incomplete") {
      await validSave(modal, "max_completion_tokens", "1e3", 1000,
        { action: "保存并测试", expectedNote: "inert note after invalid max_completion_tokens" });
    }
  }
  results.saveAndTest = true;

  const bulkName = "批量添加 2 个模型";
  for (const sample of ["512.25", "blank-incomplete"]) {
    await reload();
    await page.getByRole("button", { name: "添加模型", exact: true }).click();
    modal = page.getByRole("dialog", { name: "添加模型", exact: true });
    await modal.getByRole("textbox", { name: /^服务器地址/ }).fill("https://fixture.invalid");
    await modal.locator('input[type="password"]').fill("unused-synthetic-value");
    await modal.getByRole("button", { name: "获取模型", exact: true }).click();
    await modal.getByRole("button", { name: bulkName, exact: true }).waitFor();
    await compareBlocked(modal, "bulk", "context_window_tokens", sample, bulkName);
    if (mode === "candidate" && sample === "blank-incomplete") {
      const before = await state();
      await typeNumber(field(modal, "context_window_tokens"), "clear");
      await modal.getByRole("button", { name: bulkName, exact: true }).click();
      await modal.waitFor({ state: "hidden" });
      const after = await state();
      check(after.writes.length === before.writes.length + 1 && after.writes[0].action === "create" &&
        after.writes[0].inputs.length === 2 && after.writes[0].inputs.every(x => x.context_window_tokens === null)
        && after.tests === 0 && after.discoveries === 1, "An intentional clear did not produce one fake bulk payload with nulls");
    }
  }
  results.bulk = true;

  if (mode === "candidate") {
    for (const sample of ["0", "-1", "9007199254740992", "9007199254740990.9", "1.0000000000000001"]) {
      await reload(); modal=await open(alpha);
      await compareBlocked(modal, alpha, "context_window_tokens", sample, "保存");
      await validSave(modal,"context_window_tokens","9007199254740991",9007199254740991);
    }
    await reload(); modal=await open(alpha);
    await validSave(modal,"context_window_tokens","0001",1);
    await reload(); modal=await open(alpha);
    await validSave(modal,"context_window_tokens","8.00",8);
    results.integerLexemesAndPrecision = true;

    // A choice of another protocol must not copy an invalid hidden output into
    // its field or silently replace the prior valid stored number.
    await reload(); modal = await open(alpha);
    await typeNumber(field(modal,"max_completion_tokens"),"512.25");
    const select = modal.getByRole("button", { name: "模型类型", exact: true });
    await select.click(); await page.getByRole("option", { name: "Anthropic", exact: true }).click();
    check(!(await field(modal,"anthropic_max_tokens").getAttribute("aria-invalid")), "A validation flag leaked across model types");
    await select.click(); await page.getByRole("option", { name: "OpenAI", exact: true }).click();
    check(await field(modal,"max_completion_tokens").getAttribute("aria-invalid") === "true" &&
      await field(modal,"max_completion_tokens").inputValue() === "512.25", "The edited protocol's raw draft was lost");
    await select.click(); await page.getByRole("option", { name: "Anthropic", exact: true }).click();
    await validSave(modal,"anthropic_max_tokens","1024",1024);
    check((await state()).writes.at(-1).inputs[0].max_completion_tokens === 512, "The hidden field did not retain its last valid saved value");
    // Closing and opening an independent row never transfers the old raw edit.
    modal = await open(beta);
    check(await field(modal,"anthropic_max_tokens").inputValue() === "512" && !await field(modal,"anthropic_max_tokens").getAttribute("aria-invalid"),
      "An independent model inherited another editor's raw value");
    results.protocolAndIndependentDraft = true;

    await reload(); modal = await open(alpha);
    await typeNumber(field(modal, "max_completion_tokens"), "incomplete");
    const typePicker = modal.getByRole("button", { name: "模型类型", exact: true });
    await typePicker.click(); await page.getByRole("option", { name: "Anthropic", exact: true }).click();
    await typePicker.click(); await page.getByRole("option", { name: "OpenAI", exact: true }).click();
    const remounted = field(modal,"max_completion_tokens");
    const dom = await remounted.evaluate(el => ({ value: el.value, badInput: el.validity.badInput }));
    check(dom.value === "" && !dom.badInput && await remounted.getAttribute("aria-invalid") === "true",
      "The browser did not remount a visually blank input while retaining the invalid draft");
    await modal.getByRole("button", { name: "保存", exact: true }).click(); await status().waitFor();
    check(!(await state()).writes.length, "A blank appearance after remount silently saved an incomplete limit");
    await remounted.press("Delete");
    check(!await remounted.getAttribute("aria-invalid"), "Explicit Delete on the remounted blank input did not clear the draft");
    await modal.getByRole("button", { name: "保存", exact: true }).click(); await modal.waitFor({ state: "hidden" });
    const afterClear = await state();
    check(afterClear.writes.length === 1 && afterClear.writes[0].inputs[0].max_completion_tokens === null,
      "An explicit Delete on the remounted blank input should save the default exactly once");
    results.remountedIncompleteExplicitClear = true;

    await open(alpha);
    await typeNumber(field(page.getByRole("dialog"), "max_completion_tokens"), "512.25");
    await page.getByRole("dialog").getByRole("button", { name: "取消", exact: true }).click();
    modal=await open(alpha);
    check(await field(modal,"max_completion_tokens").inputValue() === "" && !await field(modal,"max_completion_tokens").getAttribute("aria-invalid"),
      "Closing and reopening the same model revived a discarded numeric draft");
    check((await state()).writes.length === 1, "Cancel and reopen should not save the draft");
    results.cancelSameDraft = true;
  } else {
    check(attempts.length === 12 && attempts.every(a => a.posted === (a.sample === "incomplete" || a.sample === "blank-incomplete" ? null : Math.trunc(Number(a.sample))))
      && attempts.some(a => a.action === "保存并测试" && a.tests === 1), "Baseline did not prove truncation/false clear on the same three UI paths");
  }
  check((await state()).unexpected.length === 0, "Fixture hit an unapproved route");
  return { passed: true, mode, results, attempts, syntheticOnly: true };
}
