// Open tests/browser/overview-chart-motion.html on the desktop Vite server.
// Query the live ECharts series, not CSS or a snapshot of the React props.
async (page) => {
  const cases = [];
  const check = async (name, animation, value) => {
    await page.waitForFunction(({ animation, value }) => {
      const charts = window.readOverviewCharts?.() ?? [];
      return charts.length === 2 && charts.some(chart => chart.type === "bar")
        && charts.some(chart => chart.type === "gauge")
        && charts.every(chart => chart.animation === animation && chart.value === value);
    }, { animation, value }, { timeout: 4_000 });
    cases.push(name);
  };
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  await check("both charts respect reduced motion on first paint", false, 10);
  await page.getByRole("button", { name: "Update synthetic metrics" }).click();
  await check("data updates still reach both charts", false, 20);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await check("normal motion can be restored without reload", true, 20);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await check("both charts follow a live preference change", false, 20);
  return { passed: true, cases };
}
