async page => {
  const check = (test, why) => { if (!test) throw new Error(why); };
  const parent = new URL("/__byok-api__/tests/browser/model-json-drafts.html#/harness/cursor", page.url()).href;
  const emptyId = "fixture-focustabs-empty", populatedId = "fixture-focustabs-populated";
  const rawId = "fixture-focustabs-raw";
  const panel = (label) => page.getByRole("tabpanel", { name: label, exact: true });
  const tab = (label) => page.getByRole("tab", { name: label, exact: true });
  const hasFocus = (locator) => locator.evaluate((node) => node === document.activeElement);
  const scrollTop = (locator) => locator.evaluate((node) => {
    for (let parent = node.parentElement; parent; parent = parent.parentElement) {
      if (getComputedStyle(parent).overflowY === "auto" && parent.scrollHeight > parent.clientHeight) {
        return { top: parent.scrollTop, max: parent.scrollHeight - parent.clientHeight };
      }
    }
    return null;
  });
  const syntheticImage = /\/api\/llm-calls\/fixture-focustabs-empty\/images\/[12]$/;
  const imageReads = [];
  await page.setViewportSize({ width: 960, height: 600 });
  const fakeImage = async (route) => {
    check(route.request().method() === "GET", "An image must only be read");
    const image = new URL(route.request().url());
    check(image.origin === new URL(parent).origin, "An image must only use the fixture origin");
    imageReads.push(image.pathname.slice(-1));
    await route.fulfill({ contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2" fill="blue"/></svg>' });
  };
  await page.route(syntheticImage, fakeImage);
  await page.goto(parent);
  await page.getByText("Synthetic JSON fixture model", { exact: true }).waitFor();
  await page.evaluate(({ emptyId, populatedId, rawId }) => {
    const previous = window.fetch;
    const prefix = "/__byok-api__/api/llm-calls/";
    const reads = window.fixtureDetailPaneReads = [];
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      if (!url.pathname.startsWith(prefix)) return previous(input, init);
      if ((init?.method ?? "GET") !== "GET") throw new Error("A fixture detail must only be read");
      const suffix = url.pathname.slice(prefix.length);
      reads.push(suffix);
      if (suffix === emptyId + "/images") return Promise.resolve(Response.json([1, 2]));
      if (suffix !== emptyId && suffix !== populatedId && suffix !== rawId) throw new Error("Unexpected fixture detail URL");
      const sample = {
        call_id: suffix, run_id: "fixture", conversation_id: "fixture", call_kind: "provider_llm", route: "local_byok", provider_call_index: 1,
        display_name: "Keyboard Details " + suffix, model_id: "fixture", model_hash: null, provider_type: "fixture", provider_url: "",
        request_type: "fixture", request_url: "", created_at_ms: 0, status: "failed", finish_reason: null, http_status: 503,
        reasoning_effort: null, fast: null, ttfb_ms: null, ttfr_ms: null, ttft_ms: null, duration_ms: 30, input_tokens: null,
        output_tokens: null, total_tokens: null, cache_read_tokens: null, cache_write_tokens: null, reasoning_tokens: null, message_count: 0,
        tool_count: 0, detailed: false, error_kind: "fixture",
        error_message: Array.from({ length: 32 }, (_, i) => "Synthetic line " + i).join("\n"), alias: null,
      };
      const populated = suffix === populatedId || suffix === rawId;
      const data = suffix === rawId ? 'event: sample\ndata: {"sequence":9007199254740993}\n\n' : '{"sample":23}';
      return Promise.resolve(Response.json({
        call: sample, request: populated ? { headers: {}, body: { fixture: "request" }, byte_count: 8 } : null,
        response_chunks: populated ? [{ seq: 0, received_offset_ms: 0, data, byte_count: new TextEncoder().encode(data).length }] : [], cursor_trace: null,
      }));
    };
  }, { emptyId, populatedId, rawId });
  const open = async (id) => {
    await page.evaluate((id) => { location.hash = "#/calls/" + id; }, id);
    await page.getByRole("heading", { name: "Keyboard Details " + id, exact: true }).waitFor();
    await tab("调用信息").waitFor();
  };
  const textStop = async (label, why) => {
    await page.keyboard.press("Tab");
    const active = panel(label);
    check(await hasFocus(active), why);
    const outline = await active.evaluate((el) => {
      const style = getComputedStyle(el);
      return el.matches(":focus-visible") && style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0;
    });
    check(outline, "Keyboard panel must show a visible focus indicator");
  };
  try {
    await open(emptyId);
    await page.keyboard.press("Tab");
    check(await hasFocus(tab("调用信息")), "Normal Tab must first enter the selected tab");
    const before = await scrollTop(panel("调用信息"));
    check(before?.max > 100, "Synthetic detail metadata must overflow its viewport");
    await textStop("调用信息", "Tab skipped the plain metadata panel");
    await page.keyboard.press("PageDown");
    const panelId = await panel("调用信息").getAttribute("id");
    await page.waitForFunction((id) => {
      for (let el = document.getElementById(id)?.parentElement; el; el = el.parentElement)
        if (getComputedStyle(el).overflowY === "auto" && el.scrollTop > 100) return true;
      return false;
    }, panelId);
    const after = await scrollTop(panel("调用信息"));
    await page.keyboard.press("Shift+Tab");
    check(await hasFocus(tab("调用信息")), "Shift+Tab must return to the tab");

    await page.keyboard.press("ArrowRight");
    check(await hasFocus(tab("请求")), "Right arrow must still select and focus the next tab");
    await textStop("请求", "Tab skipped the empty request panel");
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("ArrowRight");
    await textStop("响应流", "Tab skipped the empty response panel");
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("ArrowRight");
    const gallery = panel("对话图片");
    await gallery.getByText("1 / 2", { exact: true }).waitFor();
    check(await gallery.getAttribute("tabindex") === null, "Interactive gallery must not gain a wrapper tab stop");
    await page.keyboard.press("Tab");
    check(await hasFocus(gallery.getByRole("button", { name: "上一张", exact: true })), "First gallery control must retain normal Tab access");
    await page.keyboard.press("ArrowRight");
    await gallery.getByText("2 / 2", { exact: true }).waitFor();
    check(await tab("对话图片").getAttribute("aria-selected") === "true", "Gallery arrows must not change tabs");

    await open(populatedId);
    await tab("请求").click();
    const request = panel("请求");
    const originalFormat = request.getByRole("button", { name: "格式化", exact: true }).first();
    await originalFormat.waitFor();
    check(await request.getAttribute("tabindex") === null, "Populated request must not gain a wrapper tab stop");
    await page.keyboard.press("Tab");
    check(await hasFocus(originalFormat), "The existing request editor control must remain the next Tab stop");

    for (const [id, canFormat] of [[populatedId, true], [rawId, false]]) {
      if (!canFormat) await open(id);
      await tab("响应流").click();
      const response = panel("响应流");
      const formatter = response.getByRole("checkbox", { name: "格式化", exact: true });
      const editor = response.locator(".monaco-editor");
      await editor.waitFor();
      check(await response.getAttribute("tabindex") === null, "Populated response must not gain a wrapper tab stop");
      check(await formatter.isEnabled() === canFormat, "Only losslessly formattable responses should offer formatting");
      await page.keyboard.press("Tab");
      if (canFormat) {
        check(await hasFocus(formatter), "A usable formatter should be the next Tab stop");
      } else {
        check(await editor.evaluate(el => el.contains(document.activeElement)), "A disabled formatter should leave the response editor as the next Tab stop");
      }
    }
    const reads = await page.evaluate(() => [...window.fixtureDetailPaneReads]);
    check(JSON.stringify(reads) === JSON.stringify([emptyId, emptyId + "/images", populatedId, rawId]), "Only synthetic fixture reads are allowed");
    return { passed: true, metadataScroll: [before.top, after.top], textPanels: 3, existingGalleryFocus: true,
      populatedEditors: 3, imageReads, reads };
  } finally {
    await page.unroute(syntheticImage, fakeImage);
  }
}
