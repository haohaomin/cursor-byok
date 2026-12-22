// Run against the local static build: npm run build:demo, then serve apps/docs/public.
async page => {
  const url = new URL("/product-demo/demo/index.html?locale=en-US", page.url());
  if (url.hostname !== "127.0.0.1") throw new Error("Use a local static demo server");
  const passed = [];
  for (const mode of ["available", "write denied", "access denied"]) {
    const context = await page.context().browser().newContext({ locale: "ru-RU" });
    try {
      await context.route("**/*", route =>
        new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort());
      await context.addInitScript(mode => {
        if (mode === "access denied") {
          Object.defineProperty(window, "localStorage", {
            get() { throw new DOMException("Storage unavailable", "SecurityError"); },
          });
        } else if (mode === "write denied") {
          Storage.prototype.setItem = () => { throw new DOMException("Storage full", "QuotaExceededError"); };
        }
      }, mode);
      const demo = await context.newPage();
      await demo.goto(url.href);
      await demo.locator("#root > *").first().waitFor({ state: "attached", timeout: 5000 });
      if (await demo.locator("html").getAttribute("lang") !== "en-US") {
        throw new Error("Demo lost its requested locale with storage " + mode);
      }
      if (mode === "available" && await demo.evaluate(() => localStorage.getItem("cursor-byok.locale")) !== "en-US") {
        throw new Error("Normal locale persistence regressed");
      }
      passed.push(mode);
    } catch (error) {
      throw new Error(mode + ': ' + error.message);
    } finally {
      await context.close();
    }
  }
  return { passed };
};
