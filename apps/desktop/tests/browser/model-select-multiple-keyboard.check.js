// Exercise the real overview multi-select with a synthetic 64-model catalog on the local product demo.
async page => {
  const url = new URL(page.url());
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !url.pathname.endsWith("/product-demo/demo/index.html"))
    throw new Error("Open the local product demo first");
  const check = (ok, reason) => { if (!ok) throw new Error(reason); };
  const name = n => "Fixture model " + String(n).padStart(2, "0");
  await page.setViewportSize({ width: 820, height: 558 });
  url.search = "?locale=zh-CN"; url.hash = "/";
  await page.goto(url.href);
  const refresh = page.getByRole("button", { name: "刷新", exact: true });
  await refresh.waitFor();
  await page.evaluate(() => {
    const original = window.fetch;
    window.multiCatalogReads = 0;
    window.multiFilterRequests = [];
    window.fetch = async (input, init) => {
      const target = new URL(input instanceof Request ? input.url : String(input), location.href);
      const method = init?.method ?? (input instanceof Request ? input.method : "GET");
      const response = await original(input, init);
      if (method === "GET" && target.pathname.endsWith("/api/models")) {
        const originalModels = await response.json();
        window.multiCatalogReads++;
        return Response.json(Array.from({ length: 64 }, (_, i) => ({
          ...originalModels[0], model_hash: "multi-fixture-" + (i + 1),
          model_id: "Fixture model " + String(i + 1).padStart(2, "0"),
          display_name: "Fixture model " + String(i + 1).padStart(2, "0"),
          group_name: "Fixture group " + (1 + Math.trunc(i / 8)),
          sort_order: i,
        })));
      }
      if (method === "GET" && target.pathname.endsWith("/api/aliases")) return Response.json([]);
      if (target.pathname.endsWith("/api/overview")) window.multiFilterRequests.push(target.searchParams.toString());
      return response;
    };
  });
  await refresh.click();
  await page.waitForFunction(() => window.multiCatalogReads > 0);
  const compact = page.getByRole("combobox", { name: "概览时间范围", exact: true });
  await compact.selectOption("custom");
  const dialog = page.getByRole("dialog", { name: "自定义概览筛选", exact: true });
  const trigger = dialog.getByRole("button", { name: /^筛选项：模型/ });
  const menu = page.getByRole("listbox", { name: "模型", exact: true });
  const option = n => menu.getByRole("option", { name: name(n), exact: true });
  const focused = async n => {
    try {
      await page.waitForFunction(label => {
        const el = document.activeElement;
        return el?.getAttribute("role") === "option" && el.textContent.trim() === label;
      }, name(n), { timeout: 1800 });
    } catch (cause) { throw new Error(name(n) + " was not reachable by keyboard", { cause }); }
    const visible = await option(n).evaluate(el => {
      const outer = el.closest('[role="listbox"]').getBoundingClientRect(), r = el.getBoundingClientRect();
      return r.height > 0 && r.top >= Math.max(0, outer.top) - 1 && r.bottom <= Math.min(innerHeight, outer.bottom) + 1;
    });
    check(visible, name(n) + " got focus outside the visible list");
  };
  const selected = async (n, yes) => check(await option(n).getAttribute("aria-selected") === String(yes),
    "Unexpected selection for " + name(n));
  const summary = async count => check((await trigger.getAttribute("aria-label")).includes(count ? "已选 " + count + " 项" : "全部"),
    "Unexpected selection summary: " + await trigger.getAttribute("aria-label"));

  await trigger.press("Enter"); await menu.waitFor();
  await focused(1);
  check(await option(64).count() === 0, "The terminal model is not virtualized");
  const visited = [1];
  for (let n = 2; n <= 64; n++) {
    await page.keyboard.press("ArrowDown"); await focused(n); visited.push(n);
    if (n === 2 || n === 37) {
      await page.keyboard.press(n === 2 ? "Space" : "Enter"); await selected(n, true);
      check(await menu.isVisible(), "Selecting a model closed the multiple menu");
    }
  }
  await page.keyboard.press("ArrowDown"); await focused(64);
  await page.keyboard.press("Space"); await selected(64, true); await summary(3);
  await page.keyboard.press("Home"); await focused(1);
  await page.keyboard.press("ArrowUp"); await focused(1);
  await page.keyboard.press("End"); await focused(64);
  await page.keyboard.press("Enter"); await selected(64, false); await summary(2);

  // Focusing the group can scroll the viewport before the scroll event runs.
  // Return in the same task so the last option cannot rely on that event.
  const groupFocused = await page.evaluate(() => {
    const tab = shiftKey => document.activeElement.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true }),
    );
    tab(false);
    const landed = document.activeElement.matches('input[type="checkbox"]');
    tab(true);
    return landed;
  });
  check(groupFocused, "Fast Tab did not reach the group checkbox");
  await focused(64);

  // The one list Tab stop and the group checkboxes / bulk actions all remain reachable.
  await page.keyboard.press("Tab");
  check(await page.evaluate(() => document.activeElement.tagName === "INPUT" && document.activeElement.type === "checkbox"),
    "Tab did not reach a group checkbox");
  await page.keyboard.press("Space");
  check((await trigger.getAttribute("aria-label")).includes("已选"), "Group selection lost all choices");
  await page.keyboard.press("Shift+Tab"); await focused(64);
  for (let i = 0; i < 20 && !(await page.evaluate(() => document.activeElement.textContent.trim() === "全选")); i++) {
    await page.keyboard.press("Tab");
  }
  check(await page.evaluate(() => document.activeElement.textContent.trim()) === "全选", "Select all not keyboard reachable");
  await page.keyboard.press("Space"); await summary(64);
  await page.keyboard.press("Tab");
  check(await page.evaluate(() => document.activeElement.textContent.trim()) === "全不选", "Select none not keyboard reachable");
  await page.keyboard.press("Enter"); await summary(0);
  await page.keyboard.press("Tab"); await focused(64);

  // Wheel scrolling away from a focused virtual row must not strand focus on the document.
  const area = await menu.boundingBox();
  await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
  await page.mouse.wheel(0, -5000);
  await page.waitForFunction(() => ![...document.querySelectorAll('[role="option"]')].some(el => el.textContent.trim() === "Fixture model 64"));
  check(await menu.evaluate(el => el === document.activeElement || el.contains(document.activeElement)),
    "Wheel scrolling the virtual list stranded focus");
  await page.keyboard.press("Home"); await focused(1);
  await option(1).click(); await selected(1, true);
  await option(1).click(); await selected(1, false);
  await page.keyboard.press("Home"); await focused(1);
  await page.keyboard.press("ArrowDown"); await focused(2);
  await page.keyboard.press("Space"); await selected(2, true);
  await page.keyboard.press("End"); await focused(64);
  await page.keyboard.press("Enter"); await selected(64, true);
  await summary(2);
  await page.keyboard.press("Escape"); await menu.waitFor({ state: "hidden" });
  check(await dialog.isVisible() && await trigger.evaluate(el => el === document.activeElement), "Escape did not return to the model trigger");
  await dialog.getByRole("button", { name: "应用", exact: true }).click();
  await page.waitForFunction(() => window.multiFilterRequests.some(text =>
    new URLSearchParams(text).get("model_hashes") === '["multi-fixture-2","multi-fixture-64"]'));
  return { passed: true, visited: visited.length, terminalVirtualized: true, groupAndBulk: true,
    focusAfterWheel: true, mousePreserved: true, exactFilter: ["multi-fixture-2", "multi-fixture-64"] };
}
