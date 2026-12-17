// Real model editor and state store, synthetic HTTP persistence; no provider calls.
import { installDemoApi } from "/src/demo/api";
import type { Model, ModelInput } from "/src/shared/api";
installDemoApi();
const original = window.fetch;
const seed: Model[] = await (await original("/__byok-api__/api/models")).json();
const fixture = window.modelPromptFixture = {
  models: [{ ...seed[0], model_hash: "prompt-fixture", display_name: "Prompt fixture", system_prompt_enabled: false, system_prompt: "", system_prompt_position: "after" }] as Model[],
  saves: [] as ModelInput[],
  failSave: false,
};
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
  const path = url.pathname.replace("/__byok-api__/api", "");
  const method = init?.method || "GET";
  if (path === "/models" && method === "GET") return Response.json(fixture.models);
  if (path === "/models/prompt-fixture" && method === "PUT") {
    const body = JSON.parse(String(init?.body));
    fixture.saves.push(body);
    if (fixture.failSave) { fixture.failSave = false; return Response.json({ error: "Fixture prompt save failed" }, { status: 500 }); }
    fixture.models = [{ ...fixture.models[0], ...body }];
    return Response.json(fixture.models[0]);
  }
  return original(input, init);
};
localStorage.setItem("cursor-byok.locale", new URLSearchParams(location.search).get("locale") || "zh-CN");
document.documentElement.dataset.themePreference = "default-dark";
document.documentElement.dataset.platform = "macos";
void import("/src/index");
