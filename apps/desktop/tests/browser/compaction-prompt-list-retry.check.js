// The real prompt-file picker with a synthetic directory-list read failure.
// Recovery stays within the open compaction draft and issues no PATCH.
async page => {
  const check = (condition, detail) => { if (!condition) throw Error(detail); };
  await page.goto(new URL("/__byok-api__/tests/browser/compaction.html#/settings", page.url()).href);
  const card = page.getByText("自动压缩设置", { exact: true }).locator("xpath=ancestor::section[1]");
  const edit = card.getByRole("button", { name: "编辑", exact: true });
  const field = card.getByRole("textbox", { name: "自动压缩超时（秒）", exact: true });
  const picker = card.getByRole("button", { name: "压缩提示词文件", exact: true });
  const retry = card.getByRole("button", { name: "重试", exact: true });
  await edit.waitFor();
  await page.evaluate(() => {
    const previous = window.fetch;
    const f = window.compactionListRead = { attempts: 0, releases: [], writes: 0 };
    window.fetch = (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
      if (path === "/__byok-api__/api/settings/compaction" && (init?.method || "GET") !== "GET") {
        f.writes++;
        throw Error("No compaction save is allowed in the file-list fixture");
      }
      if (path !== "/__byok-api__/api/settings/compaction/prompt-files") return previous(input, init);
      f.attempts++;
      return new Promise(resolve => f.releases.push(ok => resolve(ok
        ? Response.json({ directory: "/fixture/prompts", files: ["retry.md"] })
        : Response.json({ error: "Fixture directory unavailable" }, { status: 503 }))));
    };
  });
  const waitRead = n => page.waitForFunction(n => window.compactionListRead.attempts === n, n);
  const reply = (n, ok) => page.evaluate(({ n, ok }) => window.compactionListRead.releases[n - 1](ok), { n, ok });
  await edit.click();
  await field.fill("660");
  await waitRead(1);
  await reply(1, false);
  await card.getByText("无法刷新文件列表，请检查提示词目录。", { exact: true }).waitFor();
  check(await retry.count() === 1, "Failed prompt-file read has no retry control in the open editor");
  await retry.click();
  await waitRead(2);
  check(await retry.isDisabled(), "Pending retry must not launch duplicate reads");
  await retry.evaluate(button => button.click());
  check(await page.evaluate(() => window.compactionListRead.attempts) === 2, "Pending retry issued a duplicate request");
  await reply(2, false);
  await card.getByText("无法刷新文件列表，请检查提示词目录。", { exact: true }).waitFor();
  await retry.click();
  await waitRead(3);
  await reply(3, true);
  await card.getByText("/fixture/prompts", { exact: true }).waitFor();
  await picker.click();
  await page.getByRole("option", { name: "retry.md", exact: true }).click();
  check(await picker.getByText("retry.md", { exact: true }).count() === 1 && await field.inputValue() === "660",
    "Recovering the file selector lost the rest of the compaction draft");
  const counts = await page.evaluate(() => ({ reads: window.compactionListRead.attempts, writes: window.compactionListRead.writes }));
  check(counts.reads === 3 && counts.writes === 0 && await retry.count() === 0, "Recovery did not return to an ordinary draft");
  return { passed: true, ...counts, directoryRecovered: true, unsavedTimeoutPreserved: true };
}
