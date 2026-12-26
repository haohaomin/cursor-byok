// Run against the built product demo: /product-demo/demo/index.html?locale=en-US#/calls
async page => {
  const pager = page.getByRole("button", { name: "Items per page", exact: true });
  const rows = page.locator("tbody tr");
  const list = page.getByRole("listbox");
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const expectRows = async count => {
    await page.waitForFunction(n => document.querySelectorAll("tbody tr").length === n, count);
  };
  await expectRows(20);
  await pager.press("Space");
  await list.waitFor();
  await pager.press("ArrowDown");
  check(await list.getByRole("option", { name: "50 per page", exact: true }).getAttribute("data-active") === "true",
    "ArrowDown did not highlight 50");
  check(await rows.count() === 20, "Highlighting should not commit");
  await pager.press("Space");
  await list.waitFor({ state: "detached" });
  check((await pager.innerText()).trim() === "50 per page", "Space closed the menu without selecting the highlight");
  await expectRows(24); // The demo has 24 calls.
  check(await pager.evaluate(el => el === document.activeElement), "Space should leave focus on the trigger");

  await pager.press("Space");
  await pager.press("ArrowUp");
  await pager.press("Escape");
  await list.waitFor({ state: "detached" });
  check((await pager.innerText()).trim() === "50 per page", "Escape should cancel, not commit");

  await pager.press("Space");
  await pager.press("ArrowUp");
  await pager.press("Enter");
  await list.waitFor({ state: "detached" });
  await expectRows(20);
  check((await pager.innerText()).trim() === "20 per page", "Enter should still select normally");
  return { passed: true, syntheticOnly: true, pages: [20, 50, 20] };
}
