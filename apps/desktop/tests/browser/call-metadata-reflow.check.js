// The existing aliases fixture serves the product call detail with synthetic data.
// Start Vite, then run this check in Playwright on the same localhost origin.
async page => {
  const samples = [];
  for (const locale of ["zh-CN", "en-US", "ru-RU"]) {
    const fixture = new URL("/__byok-api__/tests/browser/aliases.html", page.url());
    fixture.searchParams.set("locale", locale);
    fixture.hash = "/calls/mock-call-001";
    await page.goto(fixture.href);
    const grid = page.locator("dl").filter({ has: page.getByText("mock-call-001", { exact: true }) });
    await grid.waitFor();
    for (const width of [820, 390, 320]) {
      await page.setViewportSize({ width, height: 558 });
      const sample = await grid.evaluate(dl => {
        const cells = [...dl.querySelectorAll(":scope > div")];
        const value = cells[0].querySelector("dd");
        const range = document.createRange(); range.selectNodeContents(value.querySelector("code"));
        const overflow = Math.max(0, ...cells.flatMap(cell => {
          const bounds = cell.getBoundingClientRect();
          return [...cell.querySelectorAll("dt, dd code")].flatMap(el => {
            const text = document.createRange(); text.selectNodeContents(el);
            return [...text.getClientRects()].map(line => line.right - bounds.right);
          });
        }));
        return {
          valueWidth: Math.round(value.getBoundingClientRect().width),
          callIdLines: range.getClientRects().length,
          columns: new Set(cells.map(cell => Math.round(cell.getBoundingClientRect().left))).size,
          overflow: Math.ceil(overflow),
        };
      });
      samples.push({ locale, width, ...sample });
    }
  }
  // Even a short synthetic Call ID must fit on a single line, not one character per row.
  if (samples.some(s => s.callIdLines !== 1 || s.overflow > 1 || (s.width === 820 && s.columns !== 2))) {
    throw new Error("Unreadable or clipped call metadata: " + JSON.stringify(samples));
  }
  return { passed: true, samples };
}
