async page => {
  const goto = locale => page.goto(new URL("/__byok-api__/tests/browser/proxy-field-labels.html?locale=" + locale, page.url()).href);
  const card = title => page.getByText(title, { exact: true }).locator("xpath=ancestor::section[1]");
  const cdp = await page.context().newCDPSession(page);
  const cases = {};
  const details = {};
  const namedFields = section => section.locator('input:not([type="checkbox"])');
  const getNames = async (section, labels) => {
    const root = (await cdp.send("DOM.getDocument", { depth: 0 })).root.nodeId;
    const actual = [];
    for (const [index, label] of labels.entries()) {
      const input = namedFields(section).nth(index);
      const marker = "proxy-test-" + index;
      const labelAttached = await input.evaluate((node, marker) => {
        node.setAttribute("data-proxy-label-fixture", marker);
        return node.labels?.length === 1;
      }, marker);
      const selected = await cdp.send("DOM.querySelector", { nodeId: root, selector: '[data-proxy-label-fixture="' + marker + '"]' });
      const ax = (await cdp.send("Accessibility.getPartialAXTree", { nodeId: selected.nodeId, fetchRelatives: false })).nodes[0];
      actual.push({ visuallyNamed: await section.getByText(label, { exact: true }).isVisible(), labelAttached,
        axNameMatches: ax.name?.value === label });
    }
    return actual;
  };

  try {
    await goto("zh-CN");
    const proxy = card("代理设置");
    const titleLabels = ["代理地址", "用户名", "密码"];
    await proxy.getByRole("button", { name: "编辑", exact: true }).click();
    await namedFields(proxy).last().waitFor();
    const fieldStates = await getNames(proxy, titleLabels);
    cases["visible Chinese labels exactly name the controls in the Chrome accessibility tree"] =
      fieldStates.every(x => x.visuallyNamed && x.labelAttached && x.axNameMatches);
    details.chinese = fieldStates;

    const clicks = [];
    for (const [index, label] of titleLabels.entries()) {
      await proxy.getByText(label, { exact: true }).click();
      const currentFocus = await page.evaluate(() => document.activeElement.getAttribute("data-proxy-label-fixture"));
      clicks.push(currentFocus === "proxy-test-" + index);
    }
    cases["each visible label focuses its own existing input"] = clicks.every(Boolean);

    const mode = proxy.getByRole("button", { name: "代理方式", exact: true });
    const auth = proxy.getByRole("checkbox", { name: "代理需要认证", exact: true });
    const tabOrder = [];
    await mode.focus();
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("Tab");
      tabOrder.push(await page.evaluate(() => {
        const focused = document.activeElement;
        return focused.getAttribute("data-proxy-label-fixture")
          ?? (focused.type === "checkbox" ? "auth" : focused.tagName);
      }));
    }
    cases["real Tab order and password masking are unchanged"] =
      tabOrder.join(",") === "proxy-test-0,auth,proxy-test-1,proxy-test-2"
      && await namedFields(proxy).nth(2).getAttribute("type") === "password"
      && await namedFields(proxy).nth(2).getAttribute("autocomplete") === "new-password";
    details.tabOrder = tabOrder;

    await auth.press("Space");
    const hiddenByAuth = await namedFields(proxy).count() === 1;
    await auth.press("Space");
    await mode.click();
    await page.getByRole("option", { name: "默认", exact: true }).click();
    const hiddenByMode = await namedFields(proxy).count() === 0;
    await mode.click();
    await page.getByRole("option", { name: "自定义", exact: true }).click();
    cases["existing custom/auth conditions still hide and restore controls"] =
      hiddenByAuth && hiddenByMode && await namedFields(proxy).count() === 3;
    await page.getByRole("button", { name: "Lock fixture", exact: true }).click();
    const disabled = await Promise.all([0, 1, 2].map(index => namedFields(proxy).nth(index).isDisabled()));
    cases["saving still disables fields and selectors without changing password input type"] =
      disabled.every(Boolean) && await mode.isDisabled() && await auth.isDisabled()
      && await namedFields(proxy).nth(2).getAttribute("type") === "password";
    await page.getByRole("button", { name: "Unlock fixture", exact: true }).click();
    await proxy.getByRole("button", { name: "取消", exact: true }).click();
    cases["staged visibility changes and cancel never invoke save"] =
      await page.evaluate(() => window.proxyLabelsFixture.saves) === 0 && await namedFields(proxy).count() === 0;

    await goto("en-US");
    const english = card("Proxy settings");
    await english.getByRole("button", { name: "Edit", exact: true }).click();
    const englishStates = await getNames(english, ["Proxy address", "Username", "Password"]);
    cases["English visible labels match the same three names and associations"] =
      englishStates.every(x => x.visuallyNamed && x.labelAttached && x.axNameMatches);
    details.english = englishStates;
  } finally {
    await cdp.detach();
  }

  return { passed: Object.values(cases).every(value => value === true), cases, details,
    boundary: "Chrome accessibility tree and keyboard, blank in-memory settings only; no real settings, credentials, network proxy or write" };
}
