// Real settings UI with synthetic management state, never a provider call.
import { installDemoApi } from "/src/demo/api";
import type { Alias, AliasSource, AliasTarget, CommitSettingsPatch, CommitSettingsView, Model } from "/src/shared/api";

const root = "/__byok-api__/api";
installDemoApi();
const demo = window.fetch;
const seed = await (await demo(root + "/models")).json() as Model[];
const model = { ...seed.find(entry => entry.type === "openai")!, model_hash: "fixture-commit-live-api",
  model_id: "fixture-commit-api", display_name: "Synthetic Commit API source", base_url: "http://127.0.0.1:9", api_key: "unused-synthetic-key" };
const ids = {
  existing: "alias:fixture-stored-empty",
  missing: "alias:fixture-missing-api",
  disabledTarget: "alias:fixture-disabled-target",
  disabledGroup: "alias:fixture-disabled-group",
  api: "alias:fixture-live-api-group",
  plugin: "alias:fixture-plugin-compatible",
  mixed: "alias:fixture-mixed-compatible",
};
const api = (hash: string | null): AliasSource => ({ type: "api", model_hash: hash });
const plugin = (id: string): AliasSource => ({ type: "plugin", model_id: id });
const target = (source: AliasSource, enabled = true): AliasTarget => ({ id: crypto.randomUUID(), enabled, source });
const alias = (id: string, label: string, targets: AliasTarget[], enabled = true): Alias => ({
  id, display_name: label, description: "", enabled, sticky: false, return_mode: "new_sessions",
  targets, sort_order: 0, created_at_ms: 1, updated_at_ms: 1,
});
const fixture = window.commitAvailableAliasFixture = {
  ids, models: [model],
  aliases: [
    alias(ids.existing, "Synthetic empty Commit group", [target(api(null))]),
    alias(ids.missing, "Synthetic missing Commit source group", [target(api("fixture-missing-configuration"))]),
    alias(ids.disabledTarget, "Synthetic disabled Commit member group", [target(api(model.model_hash), false)]),
    alias(ids.disabledGroup, "Synthetic disabled Commit group", [target(api(model.model_hash))], false),
    alias(ids.api, "Synthetic selectable API group", [target(api(model.model_hash))]),
    alias(ids.plugin, "Synthetic compatible plugin group", [target(plugin("plugin:fixture:not-installed"))]),
    alias(ids.mixed, "Synthetic mixed Commit group", [target(api(null)), target(plugin("plugin:fixture:mixed-not-installed"))]),
  ],
  commit: { model_id: ids.existing, prompt: "Original synthetic Commit prompt", prompt_locale: "zh-CN",
    default_prompt: "Synthetic default Commit prompt" } as CommitSettingsView,
  reads: 0,
  writes: [] as { body: CommitSettingsPatch; status: number }[],
};
function selectable(id: string) {
  if (!id) return true;
  if (fixture.models.some(entry => entry.model_hash === id)) return true;
  return fixture.aliases.some(group => group.id === id && group.enabled && group.targets.some(({ enabled, source }) =>
    enabled && (source.type === "api" ? fixture.models.some(entry => entry.model_hash === source.model_hash) : typeof source.model_id === "string")));
}
window.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input, location.href);
  const method = init?.method ?? "GET";
  if (method === "GET" && url.pathname === root + "/models") return Promise.resolve(Response.json(fixture.models));
  if (method === "GET" && url.pathname === root + "/aliases") return Promise.resolve(Response.json(fixture.aliases));
  if (url.pathname === root + "/settings/commit") {
    if (method === "GET") {
      fixture.reads++;
      return Promise.resolve(Response.json(fixture.commit));
    }
    if (method === "PATCH") {
      const body = JSON.parse(String(init?.body)) as CommitSettingsPatch;
      if (body.model_id !== undefined && !selectable(body.model_id)) {
        fixture.writes.push({ body, status: 409 });
        return Promise.resolve(Response.json({ code: "commit_model_unavailable", message: "Synthetic group no longer has a selectable target" }, { status: 409 }));
      }
      fixture.writes.push({ body, status: 200 });
      fixture.commit = { ...fixture.commit, ...body };
      return Promise.resolve(Response.json(fixture.commit));
    }
  }
  return demo(input, init);
};
localStorage.setItem("cursor-byok.locale", "zh-CN");
void import("/src/index");
