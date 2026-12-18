import { installDemoApi } from "/src/demo/api";
import type { Model, ModelInput } from "/src/shared/api";

const root = "/__byok-api__/api";
installDemoApi();
const demo = window.fetch;
const seed = await (await demo(`${root}/models`)).json() as Model[];
const modelHash = "fixture-model-json-drafts";
const fixture = window.modelJsonDraftFixture = {
  model: {
    ...seed.find(model => model.type === "openai")!,
    model_hash: modelHash,
    model_id: "fixture-model",
    display_name: "Synthetic JSON fixture model",
    base_url: "http://127.0.0.1:9",
    api_key: "unused-synthetic-value",
    custom_headers_enabled: false,
    custom_headers: { "X-Fixture": "saved" },
    openai_extra_params_enabled: false,
    openai_extra_params: { fixture_number: 7 },
    anthropic_extra_params_enabled: false,
    anthropic_extra_params: { fixture_untouched: true },
  } as Model,
  writes: 0,
};
window.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input, location.href);
  const method = init?.method || "GET";
  if (url.pathname === `${root}/models` && method === "GET") return Promise.resolve(Response.json([fixture.model]));
  if (url.pathname === `${root}/models/${modelHash}` && method === "PUT") {
    const body = JSON.parse(String(init?.body)) as ModelInput;
    fixture.model = { ...fixture.model, ...body };
    fixture.writes++;
    return Promise.resolve(Response.json(fixture.model));
  }
  return demo(input, init);
};
localStorage.setItem("cursor-byok.locale", "zh-CN");
void import("/src/index");
