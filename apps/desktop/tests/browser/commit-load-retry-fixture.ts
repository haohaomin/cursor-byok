import { installDemoApi } from "../../src/demo/api";
import type { CommitSettingsView, Model } from "../../src/shared/api";

installDemoApi();
const root = "/__byok-api__/api";
const demo = window.fetch;
const seed = (await (await demo(root + "/models")).json() as Model[])[0];
const models = ["a", "b"].map(letter => ({
  ...seed, model_id: "fixture-commit-model-" + letter, model_hash: "fixture-commit-" + letter,
  display_name: "Fixture Commit model " + letter.toUpperCase(), api_key: "", base_url: "http://fixture.invalid",
}));
const reads: Array<{ finish: (tag?: string, error?: string) => void }> = [];
const writes: Array<Record<string, unknown>> = [];
const view = (tag: string): CommitSettingsView => ({
  prompt_locale: "zh-CN", prompt: "", default_prompt: "", model_id: "fixture-commit-" + tag,
});
Object.assign(window, { commitLoadRetryFixture: { reads, writes } });
window.fetch = (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
  const method = init?.method ?? "GET";
  if (url.pathname === root + "/models" && method === "GET") return Promise.resolve(Response.json(models));
  if (url.pathname !== root + "/settings/commit") return demo(input, init);
  if (method === "GET") {
    return new Promise(resolve => reads.push({
      finish: (tag, error) => resolve(error
        ? Response.json({ message: error }, { status: 503 })
        : Response.json(view(tag ?? "a"))),
    }));
  }
  const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
  writes.push(body);
  if (method !== "PATCH" || Object.keys(body).length !== 1 || body.model_id !== "fixture-commit-b") {
    return Promise.resolve(Response.json({ message: "Fixture blocks any other write" }, { status: 400 }));
  }
  return Promise.resolve(Response.json(view("b")));
};
localStorage.setItem("cursor-byok.locale", "zh-CN");
void import("../../src/index");
