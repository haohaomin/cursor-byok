async (page) => {
  // Use compaction.html#/settings: all management requests are local demo data.
  const ports = page.getByText("端口设置", { exact: true }).locator("xpath=ancestor::section[1]");
  const address = page.getByText("外部 API", { exact: true }).locator("xpath=ancestor::section[1]").locator("code");
  const origin = new URL(page.url()).origin;
  const current = new URL(origin);
  const boundPort = Number(current.port || (current.protocol === "https:" ? 443 : 80));
  const otherPort = boundPort === 40123 ? 40124 : 40123;
  const expected = new URL("/byok/v1", origin).href;
  const reads = [];
  const edits = [];
  const edit = ports.getByRole("button", { name: "编辑", exact: true });
  for (const requested of [boundPort, otherPort, 0]) {
    await edit.click();
    await ports.getByRole("spinbutton", { name: /服务端口/ }).fill(String(requested));
    await ports.getByRole("button", { name: "保存", exact: true }).click();
    await edit.waitFor();
    const saved = await ports.getByText("服务端口", { exact: true }).locator("..").locator("span").innerText();
    edits.push(Number(saved));
    reads.push(await address.innerText());
  }
  if (JSON.stringify(edits) !== JSON.stringify([boundPort, otherPort, 0]) || reads.some(value => value !== expected)) {
    throw Error("Endpoint changed before restart: " + JSON.stringify({ expected, edits, reads }));
  }
  // These are URL values only; do not navigate to them or call an endpoint.
  const cases = await page.evaluate(async () => {
    const { externalApiAddress } = await import("/__byok-api__/src/features/settings/ExternalApiSettingsCard.tsx");
    return [
      ["http://127.0.0.2:4190/path", "http://127.0.0.2:4190/byok/v1"],
      ["http://[::1]:4111/path", "http://[::1]:4111/byok/v1"],
      ["https://localhost/path", "https://localhost/byok/v1"],
      ["https://example.invalid/path", "http://127.0.0.1:4567/byok/v1"],
      ["https://127.0.0.1.example.invalid", "http://127.0.0.1:4567/byok/v1"],
      ["file:///app/index.html", "http://127.0.0.1:4567/byok/v1"],
    ].map(([url, wanted]) => ({ url, wanted, actual: externalApiAddress(new URL(url), 4567) }));
  });
  if (cases.some(c => c.actual !== c.wanted)) throw Error(JSON.stringify(cases));
  return { expected, edits, reads, urlCases: cases.length };
}
