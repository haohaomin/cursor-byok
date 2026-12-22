async (page) => {
  // Run from the existing settings fixture; only the legacy preview is replaced.
  const trigger = page.getByRole("button", { name: "查看并导入", exact: true });
  await trigger.waitFor();
  const names = ["Short", "Research" + "LongModelName".repeat(12), "Studio" + "PreviouslyImported".repeat(9)];
  const results = [];
  await page.evaluate((names) => {
    const original = window.fetch;
    const models = names.map((display_name, i) => ({
      display_name, model_hash: "example-" + i, model_id: "model-" + i,
      type: "openai", existing: i === 2,
    }));
    window.fetch = (input, init) => {
      const target = input instanceof Request ? input.url : String(input);
      if (new URL(target, location.href).pathname.endsWith("/models/import-v0049")) {
        if ((init?.method || "GET") !== "GET") throw Error("Unexpected import write");
        return Promise.resolve(Response.json({
          source: "fixture/config.json", total: models.length, new_models: 2, existing_models: 1, models,
        }));
      }
      return original(input, init);
    };
  }, names);
  for (const width of [820, 390]) {
    await page.setViewportSize({ width, height: 690 });
    await trigger.click();
    const dialog = page.getByRole("alertdialog");
    await dialog.waitFor();
    await page.evaluate(async () => { await document.fonts.ready; });
    for (const [index, name] of names.entries()) {
      const metrics = await dialog.getByText(name, { exact: true }).evaluate((el) => {
        const group = el.parentElement;
        const row = group.parentElement;
        const badge = row.querySelector(":scope > span").getBoundingClientRect();
        const groupBox = group.getBoundingClientRect();
        const rowBox = row.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(el);
        const lines = Array.from(range.getClientRects()).filter(box => box.width > 0);
        return {
          lines: lines.length,
          overflow: Math.max(0, ...lines.map(box => Math.ceil(box.right - Math.min(groupBox.right, rowBox.right)))),
          intersectsBadge: lines.some(box => box.right > badge.left && box.left < badge.right && box.top < badge.bottom && box.bottom > badge.top),
          badgeOverflow: Math.ceil(Math.max(0, badge.right - rowBox.right)),
        };
      });
      results.push({ width, index, ...metrics });
    }
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
  }
  if (results.some(r => r.overflow > 1 || r.intersectsBadge || r.badgeOverflow > 1 || (r.index ? r.lines < 2 : r.lines !== 1))) {
    throw Error("Import preview did not keep model names and statuses readable: " + JSON.stringify(results));
  }
  return results;
}
