// Real settings UI against deterministic, synthetic versions of the old and combined APIs.
import { installDemoApi } from "/src/demo/api";
import type { ModelTokenPricing, TokenPricingSettings } from "/src/shared/api";

type PricingSnapshot = { global: TokenPricingSettings; models: ModelTokenPricing[] };
const apiRoot = "/__byok-api__/api";
const globalPath = "/settings/pricing";
const modelsPath = "/settings/model-pricing";
const bundledPath = "/settings/token-pricing";
const baseline: PricingSnapshot = {
  global: { input_per_million: 5, output_per_million: 25, cache_read_per_million: 0.5, cache_write_per_million: 6.25 },
  models: [{ model_hash: "mock-gpt", input_per_million: 1.5, output_per_million: 8, cache_read_per_million: 0.15, cache_write_per_million: 1.5 }],
};
installDemoApi();
const demoFetch = window.fetch;
const fixture = window.atomicPricingFixture = {
  state: baseline,
  reads: [] as string[],
  writes: [] as { path: string; body: unknown }[],
  pending: [] as { respond: (success: boolean) => void }[],
};
window.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input, location.href);
  const path = url.pathname.slice(apiRoot.length);
  if (!url.pathname.startsWith(apiRoot) || ![globalPath, modelsPath, bundledPath].includes(path)) return demoFetch(input, init);
  const response = () => Response.json(path === globalPath ? fixture.state.global : path === modelsPath ? fixture.state.models : fixture.state);
  if (!init?.method || init.method === "GET") {
    fixture.reads.push(path);
    return Promise.resolve(response());
  }
  if (init.method !== "PUT") return Promise.resolve(new Response(null, { status: 405 }));
  const body = JSON.parse(String(init.body));
  fixture.writes.push({ path, body });
  // Model the legacy first write committing before the legacy second write finishes.
  if (path === globalPath) {
    fixture.state = { ...fixture.state, global: body };
    return Promise.resolve(response());
  }
  return new Promise<Response>((resolve) => fixture.pending.push({
    respond: (success) => {
      if (!success) {
        resolve(Response.json({ message: "Fixture pricing write failed" }, { status: 503 }));
        return;
      }
      fixture.state = path === bundledPath ? body : { ...fixture.state, models: body };
      resolve(response());
    },
  }));
};

localStorage.setItem("cursor-byok.locale", "zh-CN");
void import("/src/index");
