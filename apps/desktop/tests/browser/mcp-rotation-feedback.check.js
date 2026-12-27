// Synthetic rotation receipts only. No real configuration, credential, backend or bridge.
async page => {
  const fixture = new URL("/__byok-api__/tests/browser/aliases.html", page.url());
  fixture.searchParams.set("locale", "zh-CN");
  fixture.hash = "/model-groups";
  await page.setViewportSize({ width: 820, height: 700 });
  await page.goto(fixture.href, { timeout: 60000 });
  await page.locator('html[lang="zh-CN"]').waitFor({ state: "attached", timeout: 60000 });
  const problem = "Synthetic rotation persistence temporarily unavailable";
  const conflict = "MCP settings changed; reload settings before saving again";
  const conflictText = "MCP 配置已变更，请刷新后再试。";
  await page.evaluate(({ problem, conflict }) => {
    const previous = window.fetch;
    const f = {
      settings: { revision: "synthetic-initial", enabled: true, backends: [] },
      reads: 0, configs: 0, rotations: 0, attempts: [], denied: 0, plan: "success", release: null,
    };
    window.mcpRotateReceiptFixture = f;
    window.fetch = async (input, init) => {
      const path = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href).pathname;
      const method = init?.method || (input instanceof Request ? input.method : "GET");
      if (path === "/__byok-api__/api/mcp" && method === "GET") {
        f.reads++;
        return Response.json(f.settings);
      }
      if (path === "/__byok-api__/api/mcp/config" && method === "GET") {
        f.configs++;
        return Response.json({ fixtureOnly: "inert-config-generation-" + f.rotations });
      }
      if (path === "/__byok-api__/api/mcp" && method === "PUT") {
        const body = JSON.parse(String(init?.body));
        if (body.rotate_token !== true || body.enabled !== true || !Array.isArray(body.backends) || body.backends.length !== 0
          || typeof body.revision !== "string") {
          f.denied++;
          return Response.json({ message: "Unexpected synthetic rotation payload" }, { status: 400 });
        }
        const plan = f.plan;
        f.plan = "success";
        const attempt = { revision: body.revision, status: 0 };
        f.attempts.push(attempt);
        const reply = () => {
          if (body.revision !== f.settings.revision) {
            attempt.status = 400;
            return Response.json({ message: conflict }, { status: 400 });
          }
          if (plan === "fail") {
            attempt.status = 503;
            return Response.json({ message: problem }, { status: 503 });
          }
          attempt.status = 200;
          f.rotations++;
          f.settings = { ...f.settings, revision: "synthetic-rotation-" + f.rotations };
          return Response.json(f.settings);
        };
        if (plan === "hold") return new Promise(resolve => {
          f.release = () => { f.release = null; resolve(reply()); };
        });
        return reply();
      }
      if (path.startsWith("/__byok-api__/api/mcp") || method !== "GET") {
        f.denied++;
        return Response.json({ message: "Unexpected synthetic operation" }, { status: 400 });
      }
      return previous(input, init);
    };
    location.hash = "/mcp";
  }, { problem, conflict });

  const exportButton = page.getByRole("button", { name: "连接配置", exact: true });
  const config = page.getByRole("dialog", { name: "连接 MCP 网关", exact: true });
  const rotate = config.getByRole("button", { name: "重置网关密钥", exact: true });
  const confirmation = page.getByRole("alertdialog", { name: "重置网关密钥？", exact: true });
  const yes = confirmation.getByRole("button", { name: "确认", exact: true });
  const no = confirmation.getByRole("button", { name: "取消", exact: true });
  const alerts = page.getByRole("alert");
  const local = confirmation.getByRole("alert");
  const instructions = confirmation.getByText("取消 → 刷新 → 连接配置", { exact: true });
  const snapshot = () => page.evaluate(() => {
    const f = window.mcpRotateReceiptFixture;
    return { reads: f.reads, configs: f.configs, rotations: f.rotations, attempts: f.attempts, denied: f.denied };
  });
  const setPlan = plan => page.evaluate(plan => { window.mcpRotateReceiptFixture.plan = plan; }, plan);
  const checks = {};
  const evidence = {};
  const openConfig = async generation => {
    await exportButton.click();
    await config.waitFor();
    const expected = JSON.stringify({ fixtureOnly: "inert-config-generation-" + generation }, null, 2);
    if (await config.getByRole("textbox").inputValue() !== expected) throw new Error("Wrong inert fixture configuration generation");
  };
  const openRotate = async () => { await rotate.click(); await confirmation.waitFor(); await config.waitFor({ state: "hidden" }); };
  const failure = async (message, key) => {
    await alerts.filter({ hasText: message }).waitFor();
    const alert = alerts.filter({ hasText: message }).first();
    evidence[key] = { local: await local.filter({ hasText: message }).count(), total: await alerts.filter({ hasText: message }).count(),
      inDialog: await alert.evaluate(el => !!el.closest('[role="alertdialog"]')),
      hit: await alert.evaluate(el => {
        const box = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
      }), ...await snapshot() };
    return evidence[key].local === 1 && evidence[key].total === 1 && evidence[key].inDialog && evidence[key].hit;
  };

  await openConfig(0);
  await openRotate();
  checks["first confirmation starts with no stale error"] = await local.count() === 0;
  await setPlan("fail");
  await yes.click();
  checks["503 shows one visible local alert and keeps confirmation open"] = await failure(problem, "firstFailure")
    && await confirmation.isVisible() && evidence.firstFailure.rotations === 0 && evidence.firstFailure.attempts.length === 1;
  await setPlan("hold");
  await yes.click();
  await page.waitForFunction(() => !!window.mcpRotateReceiptFixture.release);
  checks["one explicit retry has no stale announcement and locks controls"] =
    await local.count() === 0 && await confirmation.getByRole("button", { name: "处理中…", exact: true }).isDisabled()
    && await no.isDisabled() && (await snapshot()).attempts.length === 2
    && await alerts.filter({ hasText: problem }).count() === 0;
  await page.evaluate(() => window.mcpRotateReceiptFixture.release());
  await confirmation.waitFor({ state: "hidden" });
  await config.waitFor();
  checks["successful retry confirms once and shows new config"] =
    (await snapshot()).rotations === 1 && (await snapshot()).configs === 2
    && (await config.getByRole("textbox").inputValue()).includes("inert-config-generation-1");

  await openRotate();
  await setPlan("fail");
  await yes.click();
  checks["second independent failure remains local"] = await failure(problem, "secondFailure");
  await no.click();
  await confirmation.waitFor({ state: "hidden" });
  checks["cancel does not retry or rotate"] = (await snapshot()).attempts.length === 3 && (await snapshot()).rotations === 1;
  await openConfig(1);
  await openRotate();
  checks["reopening omits old modal error"] = await local.count() === 0 && await instructions.count() === 0;

  await page.evaluate(() => { window.mcpRotateReceiptFixture.settings.revision = "synthetic-external"; });
  await yes.click();
  checks["revision rejection is local and gives a safe refresh path"] = await failure(conflictText, "staleFailure")
    && await instructions.isVisible() && (await snapshot()).rotations === 1;
  await no.click();
  await confirmation.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await alerts.filter({ hasText: conflictText }).waitFor({ state: "hidden" });
  await openConfig(1);
  await openRotate();
  await yes.click();
  await confirmation.waitFor({ state: "hidden" });
  await config.waitFor();
  const end = await snapshot();
  checks["explicit fresh confirmation after refresh rotates once"] = end.rotations === 2
    && end.attempts.length === 5 && end.attempts.map(x => x.status).join(",") === "503,200,503,400,200"
    && end.attempts.at(-1).revision === "synthetic-external" && end.configs === 5
    && (await config.getByRole("textbox").inputValue()).includes("inert-config-generation-2");
  await openRotate();
  await setPlan("hold");
  await yes.click();
  await page.waitForFunction(() => !!window.mcpRotateReceiptFixture.release);
  await page.goBack();
  await page.getByRole("heading", { name: "模型组", exact: true }).waitFor();
  await page.goForward();
  await page.getByRole("heading", { name: "MCP 网关", exact: true }).waitFor();
  await page.evaluate(() => window.mcpRotateReceiptFixture.release());
  await confirmation.waitFor({ state: "hidden" });
  await page.waitForFunction(() => window.mcpRotateReceiptFixture.rotations === 3);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const returned = await snapshot();
  evidence.returned = returned;
  const disposed = await config.count() === 0 && await page.locator('textarea[aria-label="MCP 连接配置"]').count() === 0;
  checks["returning during rotation does not automatically export the new configuration"] =
    returned.attempts.length === 6 && returned.configs === end.configs && disposed && await exportButton.isEnabled();
  if (disposed) await openConfig(3);
  const final = await snapshot();
  checks["explicit export after returning uses the saved rotation without another write"] =
    final.configs === returned.configs + 1 && final.rotations === 3 && final.attempts.length === 6;
  checks["only intended synthetic receipts were touched"] = final.denied === 0;
  if (Object.values(checks).some(x => !x)) throw new Error("MCP rotation feedback regressions: " + JSON.stringify({ checks, evidence, end, final }));
  return { passed: true, checks, evidence, end: final };
}
