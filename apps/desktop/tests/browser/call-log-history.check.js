async (page) => {
  const baseUrl = new URL(page.url()).origin;
  const fixture = "/__byok-api__/tests/browser/call-log-history.html";
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const first = () => page.getByRole("row").nth(1).locator("td").first().textContent();
  const button = (name) => page.getByRole("button", { name, exact: true });
  const text = (value) => page.getByText(value, { exact: true });

  await page.goto(new URL(fixture, baseUrl).href);
  await text("alpha-100").waitFor();
  await button("每页条数").click();
  await page.getByRole("option", { name: "50 条/页", exact: true }).click();
  await button("下一页").click();
  await text("第 2 / 2 页").waitFor();
  check((await first()) === "alpha-50", "Expected second page of the original feed");
  await button("New live call").click();
  check((await first()) === "alpha-50", "An incoming call should not move a historical row");
  await button("Switch filtered source").click();
  await text("第 1 / 2 页").waitFor();
  check((await first()) === "beta-100", "An equally-sized source change must discard the old snapshot");
  check(await text("alpha-50").count() === 0, "The old source should not be shown");
  check(await text("50 条/页").count() === 1, "Changing scope should not change the chosen page size");
  await button("下一页").click();
  await text("第 2 / 2 页").waitFor();
  await button("Confirmed clear").click();
  await text("共 0 条").waitFor();
  await text("第 1 / 1 页").waitFor();
  check(await page.getByRole("row").count() === 1, "A short successful listing must not keep cleared rows");

  await page.goto(new URL(fixture + "?default", baseUrl).href);
  await text("alpha-100").waitFor();
  await button("下一页").click();
  await text("第 2 / 5 页").waitFor();
  check((await first()) === "alpha-80", "Expected the unmodified default pagination");
  await button("New live call").click();
  await text("alpha-81").waitFor();
  check((await first()) === "alpha-81", "A data table without opt-in should remain live on all pages");
  return { scopeChangeKeepsPageSizeAndClearsOldRows: true, successfulClearUnpins: true, defaultDataTableStillLive: true };
}
