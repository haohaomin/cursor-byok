import { installDemoApi } from "/src/demo/api";
import type { Model, ModelInput } from "/src/shared/api";

const root = "/__byok-api__/api";
installDemoApi();
const demo = window.fetch;
const seeds = await (await demo(`${root}/models`)).json() as Model[];
const makeModel = (type: "openai" | "anthropic", id: string, name: string) => ({
  ...seeds[0],
  model_hash: id, model_id: id, display_name: name, type, group_name: null,
  base_url: "https://fixture.invalid", api_key: "inert-synthetic-value", tooltip_data: "initial note",
  context_window_tokens: 512,
  max_completion_tokens: type === "openai" ? 512 : null,
  anthropic_max_tokens: type === "anthropic" ? 512 : null,
  thinking_budget_tokens: type === "anthropic" ? 512 : null,
  openai_extra_params_enabled: false, anthropic_extra_params_enabled: false, custom_headers_enabled: false,
  openai_extra_params: {}, anthropic_extra_params: {}, custom_headers: {},
  system_prompt: "", system_prompt_enabled: false,
} satisfies Model);
const rows = [makeModel("openai", "fixture-alpha", "Fixture OpenAI limits"), makeModel("anthropic", "fixture-beta", "Fixture Anthropic limits")];
const snapshot = (model: ModelInput) => ({
  model_id: model.model_id, type: model.type, note: model.tooltip_data,
  context_window_tokens: model.context_window_tokens,
  max_completion_tokens: model.max_completion_tokens,
  anthropic_max_tokens: model.anthropic_max_tokens,
  thinking_budget_tokens: model.thinking_budget_tokens,
});
const fixture = {
  models: () => rows.map(snapshot),
  writes: [] as { action: "edit" | "create"; inputs: ReturnType<typeof snapshot>[] }[],
  tests: 0,
  discoveries: 0,
  unexpected: [] as string[],
  events: [] as { value: string; badInput: boolean; trusted: boolean }[],
};
Object.assign(window, { tokenLimitsFixture: fixture });
// Capture the native number input state before the controlled React update.
document.addEventListener("input", (event) => {
  const node = event.target;
  if (node instanceof HTMLInputElement && node.type === "number" && node.closest('[role="dialog"]')) {
    fixture.events.push({ value: node.value, badInput: node.validity.badInput, trusted: event.isTrusted });
  }
}, true);
window.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input, location.href);
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  if (url.origin !== location.origin || !url.pathname.startsWith(root + "/")) {
    fixture.unexpected.push("unexpected origin or route");
    return Response.json({ message: "Local fixture only" }, { status: 400 });
  }
  const path = url.pathname.slice(root.length);
  if (path === "/models" && method === "GET") return Response.json(rows);
  if (path === "/models/discover" && method === "POST") {
    fixture.discoveries++;
    return Response.json({ models: ["fiction-one", "fiction-two"] });
  }
  if (path === "/models" && method === "POST") {
    const { models } = JSON.parse(String(init?.body)) as { models: ModelInput[] };
    fixture.writes.push({ action: "create", inputs: models.map(snapshot) });
    const created = models.map((model, index): Model => ({
      ...model, model_hash: `fixture-created-${index}`, created_at_ms: 1, updated_at_ms: 1,
    }));
    rows.push(...created);
    return Response.json(created, { status: 201 });
  }
  if (/^\/models\/fixture-(?:alpha|beta)\/test\/[^/]+$/.test(path) && method === "POST") {
    fixture.tests++;
    return Response.json({ duration_ms: 8, first_valid_response_ms: 3, output_tokens: 1,
      tokens_per_second: 1, tokens_estimated: false, output: "Synthetic fixture response" });
  }
  if (/^\/models\/fixture-(?:alpha|beta)$/.test(path) && method === "PUT") {
    const model = JSON.parse(String(init?.body)) as ModelInput;
    const index = rows.findIndex(row => path === `/models/${row.model_hash}`);
    if (index >= 0) {
      fixture.writes.push({ action: "edit", inputs: [snapshot(model)] });
      rows[index] = { ...rows[index], ...model };
      return Response.json(rows[index]);
    }
  }
  if (method === "GET") return demo(input, init);
  fixture.unexpected.push("unexpected application write");
  return Response.json({ message: "Local fixture did not allow the operation" }, { status: 400 });
};
void import("/src/index");
