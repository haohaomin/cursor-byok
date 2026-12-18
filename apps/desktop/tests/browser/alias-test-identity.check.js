// Only the real model-group UI and synthetic responses. No providers, credentials, or live writes.
async page => {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const alias = "alias:fixture-test-identity";
  const A = "mock-claude-sonnet", B = "mock-gpt";
  const groupName = "Synthetic group identity";
  const label = text => page.getByRole("button", { name: text, exact: true });
  const dialog = page.getByRole("dialog", { name: "编辑模型组", exact: true });
  const meter = n => page.getByText(n + " tokens/s", { exact: true });
  const spinner = page.getByText("测试中…", { exact: true });
  const cancelled = page.getByText("测试已取消", { exact: true });
  const frames = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.getByRole("button", { name: "新建模型组", exact: true }).waitFor();
  await page.evaluate(({ alias, A, B, groupName }) => {
    const fixture = window.aliasFixture, original = window.fetch;
    fixture.aliases = [{
      id: alias, display_name: groupName, description: "", enabled: true, sticky: true,
      return_mode: "new_sessions", sort_order: 0, created_at_ms: 1, updated_at_ms: 1,
      targets: [
        { id: "fixture-member-a", source: { type: "api", model_hash: A }, enabled: true },
        { id: "fixture-member-b", source: { type: "api", model_hash: B }, enabled: false },
      ],
    }];
    const prefix = "/__byok-api__/api/models/" + encodeURIComponent(alias) + "/test/";
    const gates = new Map();
    const f = window.syntheticAliasIdentity = {
      posts: [], cancels: [], unexpected: [], implicitAborts: 0,
      release(id, value) {
        const done = gates.get(id);
        if (!done) throw Error("Missing synthetic pending test");
        done(value);
      },
    };
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      const method = init?.method ?? (input instanceof Request ? input.method : "GET");
      if (!url.pathname.includes("/test/")) return original(input, init);
      if (url.origin !== location.origin || !url.pathname.startsWith(prefix)) {
        f.unexpected.push(url.pathname);
        return Promise.reject(new Error("Only the invented alias id may use the simulated test route"));
      }
      const id = url.pathname.slice(prefix.length);
      if (!/^[0-9a-f-]{36}$/i.test(id) || url.search) throw Error("Expected an inert operation nonce");
      if (method === "DELETE") {
        f.cancels.push(id);
        f.release(id, null);
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      if (method !== "POST" || gates.has(id) || init?.body != null) throw Error("Unexpected synthetic testing request");
      f.posts.push({ id, targets: fixture.aliases[0].targets.filter(t => t.enabled).map(t => t.source.model_hash) });
      return new Promise((resolve, reject) => {
        gates.set(id, speed => {
          gates.delete(id);
          resolve(speed == null
            ? Response.json({ code: "aborted", message: "Fixture test cancelled" }, { status: 409 })
            : Response.json({ duration_ms: 100, first_valid_response_ms: 10, output_tokens: 4, tokens_per_second: speed,
              tokens_estimated: false, output: "Fixture result, no external provider" }));
        });
        init?.signal?.addEventListener("abort", () => {
          if (!gates.has(id)) return;
          gates.delete(id); f.implicitAborts++;
          reject(new DOMException("Cancelled local fixture", "AbortError"));
        }, { once: true });
      });
    };
  }, { alias, A, B, groupName });
  await label("刷新").click();
  await page.getByText(groupName, { exact: true }).waitFor();
  const receipt = () => page.evaluate(() => {
    const { posts, cancels, unexpected, implicitAborts } = window.syntheticAliasIdentity;
    return { posts, cancels, unexpected, implicitAborts };
  });
  const targetsEqual = async expected => {
    await page.waitForFunction(keys => window.aliasFixture.aliases[0].targets
      .filter(t => t.enabled).map(t => t.source.model_hash).join() === keys.join(), expected);
  };
  async function editTargets(active, { reverse = false } = {}) {
    await label("编辑").click();
    const switches = dialog.getByRole("switch", { name: "启用目标", exact: true });
    await switches.nth(1).waitFor();
    check(await switches.count() === 2, "The fixture should keep two member identities");
    for (const [i, key] of [A, B].entries()) {
      const toggle = switches.nth(i), checked = await toggle.getAttribute("aria-checked") === "true";
      if (checked !== active.includes(key)) await toggle.click();
    }
    if (reverse) await dialog.getByRole("button", { name: "下移", exact: true }).first().click();
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await targetsEqual(reverse ? [...active].reverse() : active);
    await frames();
  }
  async function start(targets) {
    const before = (await receipt()).posts.length;
    await label("测试").click();
    await page.waitForFunction(n => window.syntheticAliasIdentity.posts.length === n, before + 1);
    await spinner.waitFor();
    const post = (await receipt()).posts.at(-1);
    check(post.targets.join() === targets.join(), "Test snapshots a different target order");
    return post.id;
  }
  const release = (id, speed) => page.evaluate(({ id, speed }) => window.syntheticAliasIdentity.release(id, speed), { id, speed });
  async function finish(id, speed) {
    await release(id, speed);
    await label("测试").waitFor();
    await frames();
  }
  async function wholeGroup() {
    await page.getByRole("switch", { name: "启用模型组", exact: true }).click();
    await frames();
  }
  const idA = await start([A]);
  await editTargets([B]);
  const staleCanStillCancel = await label("取消测试").isEnabled();
  const oldProgressNeverShownForB = !await spinner.isVisible();
  await finish(idA, 27.5);
  const oldAResultNeverShownForB = !await meter("27.5").isVisible();

  const idB = await start([B]);
  await finish(idB, 84);
  await meter("84.0").waitFor();
  await label("编辑").click();
  await dialog.getByRole("textbox", { name: "模型组名称", exact: true }).fill("Synthetic group renamed");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByText("Synthetic group renamed", { exact: true }).waitFor();
  const cosmeticPreservedResult = await meter("84.0").isVisible();
  await editTargets([A]);
  const previousScopeCleared = !await meter("84.0").isVisible();

  const idOldA = await start([A]);
  await editTargets([B]);
  await editTargets([A]);
  const repeatedConfigCanCancel = await label("取消测试").isEnabled();
  const oldProgressNeverResurrected = !await spinner.isVisible();
  await finish(idOldA, 31.25);
  const oldResultNeverResurrected = !await meter("31.3").isVisible();
  const idNewA = await start([A]);
  await finish(idNewA, 88);
  await meter("88.0").waitFor();

  const cancellationOfOldA = await start([A]);
  await editTargets([B]);
  await label("取消测试").click();
  await label("测试").waitFor();
  await frames();
  const canceledOldConfigNotShownAsCurrent = !await cancelled.isVisible();
  const cancellationReachedOldIdentity = (await receipt()).cancels.at(-1) === cancellationOfOldA;

  const ordinaryCancel = await start([B]);
  await wholeGroup();
  await page.waitForFunction(() => window.aliasFixture.aliases[0].enabled === false);
  check(await label("取消测试").isEnabled(), "Still present after disabling the whole group");
  await label("取消测试").click();
  await cancelled.waitFor();
  await wholeGroup();
  await page.waitForFunction(() => window.aliasFixture.aliases[0].enabled === true);
  const legacyCancelRetained = await cancelled.isVisible() && (await receipt()).cancels.at(-1) === ordinaryCancel;

  await editTargets([A,B]);
  const both = await start([A,B]);
  await finish(both, 58);
  await meter("58.0").waitFor();
  await editTargets([A,B], { reverse: true });
  const reorderInvalidatedResult = !await meter("58.0").isVisible();
  const log = await receipt();
  const cases = {
    staleCanStillCancel,
    oldProgressNeverShownForB,
    oldAResultNeverShownForB,
    cosmeticPreservedResult,
    previousScopeCleared,
    repeatedConfigCanCancel,
    oldProgressNeverResurrected,
    oldResultNeverResurrected,
    freshCurrentResults: true,
    canceledOldConfigNotShownAsCurrent,
    cancellationReachedOldIdentity,
    legacyCancelRetained,
    reorderInvalidatedResult,
    noImplicitCancelOrUnexpectedTarget: log.posts.length === 7 &&
      new Set(log.posts.map(p => p.id)).size === 7 && log.cancels.length === 2 && log.implicitAborts === 0 && log.unexpected.length === 0,
  };
  return { passed: Object.values(cases).every(Boolean), cases,
    syntheticTests: log.posts.length, syntheticCancelRequests: log.cancels.length, implicitAborts: log.implicitAborts,
    syntheticPostTargetOrder: log.posts.map(p => p.targets) };
}
