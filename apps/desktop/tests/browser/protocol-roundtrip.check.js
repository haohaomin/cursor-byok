async page => {
  const check = (condition, detail) => { if (!condition) throw new Error(detail); };
  const original = "Synthetic JSON fixture model";
  const row = page.getByText(original, { exact: true });
  const dialog = page.getByRole("dialog", { name: "编辑模型", exact: true });
  const modelType = dialog.getByRole("button", { name: "模型类型", exact: true });
  const openaiProtocol = dialog.getByRole("button", { name: "请求协议", exact: true });
  const anthropicEffort = dialog.getByRole("button", { name: "思考强度", exact: true });
  const openaiEffort = dialog.getByRole("button", { name: "推理强度", exact: true });
  const cancel = dialog.getByRole("button", { name: "取消", exact: true });
  const summary = () => page.evaluate(() => {
    const { model, writes } = window.modelJsonDraftFixture;
    return { type: model.type, protocol: model.openai_endpoint, effort: model.anthropic_thinking_effort, reasoning: model.reasoning_effort,
      connection: model.base_url, headers: model.custom_headers, modelId: model.model_id, writes };
  });
  async function openWith(kind) {
    await row.waitFor();
    await page.evaluate(async kind => {
      const f = window.modelJsonDraftFixture;
      f.model = { ...f.model, type: kind, base_url: "http://127.0.0.1:9",
        openai_endpoint: kind === "openai" ? "/v1/chat/completions" : "",
        anthropic_thinking_effort: kind === "anthropic" ? "low" : null,
        reasoning_effort: kind === "openai" ? "high" : null };
      const { appStore } = await import("/__byok-api__/src/shared/store/appStore.ts");
      await appStore.refresh();
    }, kind);
    await row.locator("xpath=..").getByRole("button", { name: "编辑", exact: true }).click();
    await dialog.waitFor();
  }
  async function pickType(label) {
    await modelType.click();
    await page.getByRole("option", { name: label, exact: true }).click();
  }
  async function saveAs(name) {
    await dialog.getByRole("textbox", { name: "显示名称", exact: true }).fill(name);
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    const result = await summary();
    check(result.connection === "http://127.0.0.1:9" && result.modelId === "fixture-model" &&
      result.headers["X-Fixture"] === "saved" && result.writes === 1,
      "Synthetic fixture changed connection, unrelated settings, or write count");
    return result;
  }

  await openWith("openai");
  await openaiProtocol.getByText("Chat Completions API", { exact: true }).waitFor();
  const plain = await saveAs("Synthetic plain rename");
  check(plain.protocol === "/v1/chat/completions" && plain.reasoning === "high", "An ordinary rename changed saved protocol or reasoning");

  await page.reload();
  await openWith("openai");
  await openaiEffort.click();
  await page.getByRole("option", { name: "不设置", exact: true }).click();
  await pickType("Anthropic");
  await anthropicEffort.waitFor();
  await pickType("OpenAI");
  await openaiProtocol.waitFor();
  check(await openaiProtocol.getByText("Chat Completions API", { exact: true }).isVisible(),
    "Switching OpenAI -> Anthropic -> OpenAI lost the saved Chat Completions selection");
  await openaiEffort.getByText("不设置", { exact: true }).waitFor();
  const roundtrip = await saveAs("Synthetic same OpenAI type after round trip");
  check(roundtrip.type === "openai" && roundtrip.protocol === "/v1/chat/completions"
    && roundtrip.effort === null && roundtrip.reasoning === null, "The payload changed an untouched protocol or undid an explicit clear");

  await page.reload();
  await openWith("anthropic");
  await anthropicEffort.getByText("Low", { exact: true }).waitFor();
  await pickType("OpenAI");
  await openaiProtocol.waitFor();
  await pickType("Anthropic");
  await anthropicEffort.waitFor();
  check(await anthropicEffort.getByText("Low", { exact: true }).isVisible(), "Switching Anthropic -> OpenAI -> Anthropic lost the saved effort");
  const think = await saveAs("Synthetic same Anthropic type after round trip");
  check(think.type === "anthropic" && think.effort === "low" && think.protocol === "", "Saved Anthropic thinking or inapplicable field was incorrect");

  await page.reload();
  await openWith("openai");
  await openaiProtocol.click();
  await page.getByRole("option", { name: "Responses API", exact: true }).click();
  await pickType("Anthropic");
  await pickType("OpenAI");
  await openaiProtocol.getByText("Responses API", { exact: true }).waitFor();
  const intentional = await saveAs("Synthetic deliberate protocol change");
  check(intentional.protocol === "/v1/responses", "An explicit protocol choice was not preserved");

  await page.reload();
  await openWith("openai");
  await pickType("Anthropic");
  await anthropicEffort.getByText("Extra High", { exact: true }).waitFor();
  const oneWayAnthropic = await saveAs("Synthetic intentional change to Anthropic");
  check(oneWayAnthropic.type === "anthropic" && oneWayAnthropic.protocol === "" && oneWayAnthropic.effort === "xhigh",
    "An intentional one-way change exposed an inapplicable saved OpenAI endpoint");

  await page.reload();
  await openWith("anthropic");
  await pickType("OpenAI");
  await openaiProtocol.getByText("Responses API", { exact: true }).waitFor();
  const oneWayOpenAI = await saveAs("Synthetic intentional change to OpenAI");
  check(oneWayOpenAI.type === "openai" && oneWayOpenAI.effort === null && oneWayOpenAI.protocol === "/v1/responses",
    "An intentional one-way change exposed an inapplicable Anthropic effort");

  await page.reload();
  await openWith("openai");
  await pickType("Anthropic");
  await anthropicEffort.click();
  await page.getByRole("option", { name: "Low", exact: true }).click();
  await cancel.click();
  await dialog.waitFor({ state: "hidden" });
  check((await summary()).writes === 0, "Cancelling a model type draft must never save it");
  await row.locator("xpath=..").getByRole("button", { name: "编辑", exact: true }).click();
  await openaiProtocol.getByText("Chat Completions API", { exact: true }).waitFor();
  await pickType("Anthropic");
  await anthropicEffort.getByText("Extra High", { exact: true }).waitFor();
  await cancel.click();
  await dialog.waitFor({ state: "hidden" });

  await page.evaluate(async () => {
    const fixture = window.modelJsonDraftFixture;
    const previous = window.fetch;
    const another = { ...fixture.model, model_hash: "fixture-independent-model", model_id: "fixture-independent-model",
      display_name: "Synthetic independent model settings", type: "anthropic", openai_endpoint: "", anthropic_thinking_effort: "medium" };
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      if (url.pathname === "/__byok-api__/api/models" && (init?.method ?? "GET") === "GET") {
        return Promise.resolve(Response.json([fixture.model, another]));
      }
      return previous(input, init);
    };
    const { appStore } = await import("/__byok-api__/src/shared/store/appStore.ts");
    await appStore.refresh();
  });
  await page.getByText("Synthetic independent model settings", { exact: true }).locator("xpath=..").getByRole("button", { name: "编辑", exact: true }).click();
  await anthropicEffort.getByText("Medium", { exact: true }).waitFor();
  await pickType("OpenAI");
  await openaiProtocol.getByText("Responses API", { exact: true }).waitFor();
  await pickType("Anthropic");
  await anthropicEffort.getByText("Medium", { exact: true }).waitFor();
  await cancel.click();
  await dialog.waitFor({ state: "hidden" });
  check((await summary()).writes === 0, "Another model's preview or cancel caused a write");

  return { passed: true, syntheticOnly: true, scenarios: [
    "plain rename preserves original protocol and reasoning",
    "OpenAI round-trip keeps Chat Completions and an explicitly cleared optional reasoning field",
    "Anthropic round-trip keeps the saved Low effort",
    "explicitly chosen Responses survives a round-trip",
    "intentional one-way type switches keep each inapplicable wire field empty or null",
    "cancelled draft does not leak on reopen or into a different model",
  ] };
}
