// Use the existing synthetic product fixture. This never opens real call history.
async page => {
  const fixture = new URL("/__byok-api__/tests/browser/aliases.html", page.url());
  fixture.hash = "/calls";
  await page.goto(fixture.href);
  await page.getByText("mock-call-001", { exact: true }).waitFor({ state: "attached" });
  const message = ["Synthetic detail failure", "Diagnostic-ID:" + "abcdefgh01234567".repeat(16), "Retry hint: inspect server logs"].join("\n");
  const callId = "synthetic-detail-error";
  await page.evaluate(({ message, callId }) => {
    const prior = window.fetch;
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      if (url.pathname !== "/__byok-api__/api/llm-calls/" + callId) return prior(input, init);
      if ((init?.method ?? "GET") !== "GET") throw new Error("Fixture only permits reads");
      return Promise.resolve(Response.json({ message }, { status: 503 }));
    };
    location.hash = "/calls/" + callId;
  }, { message, callId });

  const alert = page.getByRole("alert").filter({ hasText: "Synthetic detail failure" });
  await alert.waitFor();
  const samples = [];
  for (const width of [820, 390, 320]) {
    await page.setViewportSize({ width, height: 558 });
    const sample = await alert.evaluate((element, message) => {
      const bounds = element.getBoundingClientRect();
      const text = element.firstChild;
      const range = document.createRange();
      range.selectNodeContents(element);
      const lines = [...range.getClientRects()];
      const tokenTop = (token) => {
        const offset = message.lastIndexOf(token);
        range.setStart(text, offset);
        range.setEnd(text, offset + token.length);
        return range.getClientRects()[0].top;
      };
      return {
        exactMessage: element.textContent === message,
        overflow: Math.ceil(Math.max(0, ...lines.map(line => line.right - bounds.right))),
        newlinesPreserved: tokenTop("Diagnostic-ID:") > tokenTop("Synthetic detail failure")
          && tokenTop("Retry hint:") > tokenTop(message.split("\n")[1].slice(-16)),
      };
    }, message);
    samples.push({ width, ...sample });
  }
  if (samples.some(s => !s.exactMessage || s.overflow > 1 || !s.newlinesPreserved)) {
    throw new Error("Call detail diagnostics are clipped or lose line breaks: " + JSON.stringify(samples));
  }
  return { passed: true, samples };
}
