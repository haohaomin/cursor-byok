// Actual CursorModelEditor and the same virtualized Combobox in the repository
// identity fixture. No provider discovery or changes to real settings.
async page => {
  const results = [];
  const entry = new URL("/__byok-api__/tests/browser/combobox-option-identity.html", page.url()).href;
  if (page.url() !== entry) await page.goto(entry, { waitUntil: "domcontentloaded" });
  const editor = page.getByPlaceholder("gpt-5", { exact: true });
  const bare = page.getByPlaceholder("Synthetic model input", { exact: true });
  const option = name => page.getByRole("option", { name, exact: true });
  const activeOption = page.locator('[role="option"][data-active="true"]');
  const cdp = await page.context().newCDPSession(page);
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const publish = async (channel, values) => {
    await page.evaluate(({ channel, values }) => window.__comboIdentityFixture[channel](values), { channel, values });
    await frames();
  };
  async function inspect(input, selector, label, expected, value) {
    await frames();
    const state = await input.evaluate(element => {
      const id = element.getAttribute("aria-activedescendant");
      const list = document.getElementById(element.getAttribute("aria-controls"));
      const target = id && document.getElementById(id);
      return {
        focused: element === document.activeElement, value: element.value, id,
        visual: list?.querySelector('[role="option"][data-active="true"]')?.textContent ?? null,
        target: target?.textContent ?? null, inList: !!target && !!list?.contains(target),
        validRole: target?.getAttribute("role") === "option",
        expanded: element.getAttribute("aria-expanded"),
      };
    });
    const documentNode = await cdp.send("DOM.getDocument");
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: documentNode.root.nodeId, selector });
    const tree = await cdp.send("Accessibility.getPartialAXTree", { nodeId, fetchRelatives: false });
    const active = tree.nodes[0]?.properties?.find(prop => prop.name.toLowerCase() === "activedescendant");
    const axLinked = active?.value?.relatedNodes?.some(node => node.idref === state.id) ?? false;
    const passed = state.focused && state.value === value && state.visual === expected && (expected === null
      ? state.id === null && !active
      : state.expanded === "true" && state.id && state.target === expected && state.inList && state.validRole && axLinked);
    results.push({ label, passed: Boolean(passed), expected, state, axLinked });
  }
  try {
    await editor.fill("preset");
    await option("alpha-preset").waitFor();
    await inspect(editor, 'input[placeholder="gpt-5"]', "actual model field opens on first suggestion", "alpha-preset", "preset");
    await page.keyboard.press("ArrowDown");
    await inspect(editor, 'input[placeholder="gpt-5"]', "ArrowDown reports next suggestion, not a committed value", "beta-preset", "preset");
    await publish("editor", ["new-preset", "alpha-preset", "beta-preset", "gamma-preset"]);
    await inspect(editor, 'input[placeholder="gpt-5"]', "catalog insertion keeps exact highlighted identity", "beta-preset", "preset");
    await publish("editor", ["new-preset", "alpha-preset", "gamma-preset"]);
    await inspect(editor, 'input[placeholder="gpt-5"]', "removed suggestion clears ARIA reference", null, "preset");
    await page.keyboard.press("ArrowDown");
    await inspect(editor, 'input[placeholder="gpt-5"]', "explicit arrow establishes a new highlighted suggestion", "new-preset", "preset");
    await page.keyboard.press("Enter");
    await inspect(editor, 'input[placeholder="gpt-5"]', "ordinary Enter commits and removes popup reference", null, "new-preset");

    const many = Array.from({ length: 80 }, (_, i) => "fixture-" + String(i).padStart(3, "0"));
    await publish("bare", many);
    await bare.fill("fixture-");
    await option(many[0]).waitFor();
    if (await page.getByRole("option").count() >= many.length) throw new Error("The large list must be virtualized");
    await inspect(bare, 'input[placeholder="Synthetic model input"]', "virtual list initial option", many[0], "fixture-");
    for (let i = 1; i <= 25; i++) {
      await page.keyboard.press("ArrowDown");
      await activeOption.filter({hasText:many[i]}).waitFor();
    }
    await inspect(bare, 'input[placeholder="Synthetic model input"]', "virtual keyboard navigation mounts and references distant option", many[25], "fixture-");
    const list = page.getByRole("listbox");
    // Move the virtual viewport without introducing pointer-hover selection.
    // Real wheel movement over options may legitimately change the highlight.
    await list.evaluate(element => {
      const viewport = [...element.querySelectorAll("div")].find(node =>
        ["auto", "scroll"].includes(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight + 1);
      if (!viewport) throw new Error("Missing virtual scroll viewport");
      viewport.scrollTop = viewport.scrollHeight;
    });
    await activeOption.waitFor({ state: "detached" });
    await inspect(bare, 'input[placeholder="Synthetic model input"]', "viewport scroll evicts highlighted row, no dangling reference", null, "fixture-");
    await bare.fill(many[26]);
    await activeOption.filter({hasText:many[26]}).waitFor();
    await inspect(bare, 'input[placeholder="Synthetic model input"]', "explicit filter remounts exact highlighted row", many[26], many[26]);
    await bare.fill("unmatched");
    await inspect(bare, 'input[placeholder="Synthetic model input"]', "empty filtered options clear reference", null, "unmatched");
    await page.keyboard.press("Escape");
    await inspect(bare, 'input[placeholder="Synthetic model input"]', "Escape leaves typed contents and removes popup reference", null, "unmatched");
    const safety = await page.evaluate(() => window.__comboIdentityFixture.read());
    return {
      passed: results.every(r => r.passed) && safety.emptyAddress && safety.emptyKey && safety.discoveryAttempts === 0,
      results, safety, boundary: "actual model editor and virtual-list DOM/Chromium AX tree; no native screen reader or provider",
    };
  } finally { await cdp.detach(); }
}
