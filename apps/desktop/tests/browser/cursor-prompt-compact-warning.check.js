// The real full-height prompt editor, all oversized text remains synthetic and unsaved.
async page => {
  const check = (condition, detail) => { if (!condition) throw Error(detail); };
  const locales = [
    { lang: "ru-RU", open: "Изменить инструкции", title: "Инструкции режимов Cursor", editor: "Содержимое инструкций режима", document: "Документ инструкций", prefix: "Общий префикс", cancel: "Отмена" },
    { lang: "pt-BR", open: "Editar instruções", title: "Instruções dos modos do Cursor", editor: "Conteúdo das instruções do modo", document: "Documento de instruções", prefix: "Prefixo comum", cancel: "Cancelar" },
  ];
  const results = [];
  for (const labels of locales) {
    await page.setViewportSize({ width: 820, height: 558 });
    await page.goto(new URL("/__byok-api__/tests/browser/cursor-prompts.html?locale=" + labels.lang + "#/settings", page.url()).href);
    await page.getByRole("button", { name: labels.open, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: labels.title, exact: true });
    const textarea = dialog.getByRole("textbox", { name: labels.editor, exact: true });
    const document = dialog.getByRole("button", { name: labels.document, exact: true });
    const label = dialog.getByRole("alert");
    const files = ["agent", "ask", "plan", "debug", "multitask", "subagent", "compaction"];
    for (const name of [labels.prefix, ...files.map(file => file + "/prompt.md")]) {
      await document.click();
      await page.getByRole("option", { name, exact: true }).click();
      await textarea.fill("a".repeat(65537));
    }
    const measure = () => label.evaluate(node => {
      const rect = node.getBoundingClientRect();
      const clips = [];
      let top = 0, bottom = innerHeight;
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        if (style.overflowY !== "visible") {
          const bounds = parent.getBoundingClientRect();
          clips.push({ overflow: style.overflowY, top: bounds.top, bottom: bounds.bottom, height: parent.clientHeight, scrollHeight: parent.scrollHeight });
          top = Math.max(top, bounds.top);
          bottom = Math.min(bottom, bounds.bottom);
        }
      }
      return { alertTop: rect.top, alertBottom: rect.bottom, alertHeight: rect.height, clippedPixels: Math.max(0, top - rect.top) + Math.max(0, rect.bottom - bottom), clips };
    });
    for (const viewport of [{ width: 820, height: 558 }, { width: 640, height: 480 }, { width: 547, height: 372 }]) {
      await page.setViewportSize(viewport);
      // Reset viewport position between independent measurements. The red/green
      // check below still uses an actual wheel event to reach the warning.
      await document.evaluate(node => {
        for (let parent = node.parentElement; parent; parent = parent.parentElement) parent.scrollTop = 0;
      });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const starting = await measure();
      // Genuine wheel over the top of the body, outside the internally scrollable textarea.
      const rect = await document.boundingBox();
      await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
      await page.mouse.wheel(0, 1000);
      await page.waitForTimeout(200);
      const ending = await measure();
      results.push({ locale: labels.lang, viewport, starting, ending });
      check(await dialog.getByRole("button", { name: labels.cancel, exact: true }).isVisible(), "The fixed footer must remain reachable");
    }
    await dialog.getByRole("button", { name: labels.cancel, exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    check(await page.evaluate(() => window.promptFixture.saves.length) === 0, "Layout test must not save prompt settings");
  }
  const failed = results.filter(item => item.ending.clippedPixels > 1);
  check(failed.length === 0, "The oversized-document names cannot be reached by body scrolling: " + JSON.stringify(failed));
  return { passed: true, results };
}
