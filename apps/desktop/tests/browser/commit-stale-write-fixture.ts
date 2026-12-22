// Real model editor and KeepAlive settings page; all management state is synthetic.
import { installDemoApi } from "/src/demo/api";
import type { CommitSettings, CommitSettingsView, Model, ModelInput } from "/src/shared/api";
const root = "/__byok-api__/api";
installDemoApi();
const demo = window.fetch;
const seed = await (await demo(`${root}/models`)).json() as Model[];
const oldId = "fixture-model-before-rename";
const newId = "fixture-model-after-rename";
const model = seed.find(entry => entry.type === "openai")!;
const localeRace = new URLSearchParams(location.search).get("mode") === "locale-race";
const fixture = window.commitStaleFixture = {
  models: [{ ...model, model_hash: oldId, model_id: "fixture-model", display_name: "Fixture model before rename", base_url: "http://127.0.0.1:9", api_key: "unused-fixture-value" }],
  commit: {
    model_id: oldId, prompt: localeRace ? "" : "Original synthetic custom prompt", prompt_locale: localeRace ? "en-US" : "zh-CN",
    default_prompt: "Synthetic default prompt",
  } as CommitSettingsView,
  holdReads: false,
  oldId, newId,
  heldReads: [] as (() => void)[],
  releasedReads: 0,
  writes: [] as { method: string; body: Partial<CommitSettings>; language: string | null }[],
};
window.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input, location.href);
  const method = init?.method || "GET";
  if (url.pathname === `${root}/models` && method === "GET") return Promise.resolve(Response.json(fixture.models));
  if (url.pathname === `${root}/models/${oldId}` && method === "PUT") {
    const body = JSON.parse(String(init?.body)) as ModelInput;
    const edited = { ...fixture.models[0], ...body, model_hash: newId };
    fixture.models = [edited];
    if (fixture.commit.model_id === oldId) fixture.commit = { ...fixture.commit, model_id: newId };
    return Promise.resolve(Response.json(edited));
  }
  if (url.pathname === `${root}/settings/commit`) {
    if (method === "GET") {
      const read = { ...fixture.commit };
      if (fixture.holdReads) return new Promise<Response>(resolve => fixture.heldReads.push(() => {
        fixture.releasedReads++;
        resolve(Response.json(read));
      }));
      return Promise.resolve(Response.json(read));
    }
    const body = JSON.parse(String(init?.body)) as Partial<CommitSettings>;
    if (method === "PUT" || method === "PATCH") {
      const language = new Headers(init?.headers).get("accept-language");
      fixture.writes.push({ method, body, language });
      if (method === "PATCH" && body.model_id && !fixture.models.some(model => model.model_hash === body.model_id)) {
        return Promise.resolve(Response.json({ code: "commit_model_unavailable", message: "Missing synthetic model" }, { status: 409 }));
      }
      if (localeRace && body.prompt_locale !== undefined && fixture.writes.length === 1) {
        // A separate editor saved a custom prompt between this page's read and write.
        fixture.commit = { ...fixture.commit, prompt: "Parallel custom prompt", prompt_locale: "en-US" };
      }
      const { prompt_locale, ...changes } = body;
      const updateLocale = prompt_locale !== undefined
        && (method === "PUT" || body.prompt !== undefined || !fixture.commit.prompt.trim());
      fixture.commit = {
        ...fixture.commit, ...changes,
        ...(updateLocale ? { prompt_locale } : {}),
      };
      return Promise.resolve(Response.json(fixture.commit));
    }
  }
  return demo(input, init);
};
localStorage.setItem("cursor-byok.locale", "zh-CN");
void import("/src/index");
