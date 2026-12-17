// Real React UI/store with synthetic management responses. No provider or OS changes.
import { installDemoApi } from "/src/demo/api";
import type { Model, ModelInput, ModelChannel, ModelChannelCatalog } from "/src/shared/api";
installDemoApi();
const original = window.fetch;
const seed: Model[] = await (await original("/__byok-api__/api/models")).json();
const fixture = window.channelFixture = {
  models: [{ ...seed[2], model_hash: "standalone", display_name: "Standalone" }] as Model[],
  catalog: { channels: [], selection: { mode: "all" } } as ModelChannelCatalog,
  events: [] as string[], failSave: false, failMeasure: false, holdMeasurement: false, finishMeasurement: null as (() => void) | null,
};
const json = Response.json;
const empty = () => new Response(null, { status: 204 });
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
  const path = url.pathname.replace("/__byok-api__/api", "");
  const method = init?.method || "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  if ((path.startsWith("/channels") || path.startsWith("/models")) && method !== "GET") fixture.events.push(`${method} ${path}`);
  if (path === "/channels" && method === "GET") return json(fixture.catalog);
  if (path === "/channels" && method === "POST") {
    if (fixture.failSave) { fixture.failSave = false; return json({ message: "Fixture channel save failed" }, { status: 400 }); }
    const channel: ModelChannel = { ...body, id: `channel_${crypto.randomUUID()}`, sort_order: fixture.catalog.channels.length, model_hashes: [], created_at_ms: 1, updated_at_ms: 1 };
    fixture.catalog.channels.push(channel); return json(channel, { status: 201 });
  }
  if (path === "/channels/selection") { fixture.catalog.selection = body; return json(fixture.catalog); }
  if (path === "/channels/order") { fixture.catalog.channels.sort((a, b) => body.ids.indexOf(a.id) - body.ids.indexOf(b.id)); return json(fixture.catalog); }
  if (path === "/channels/move-models") {
    for (const c of fixture.catalog.channels) c.model_hashes = c.model_hashes.filter((hash) => !body.model_hashes.includes(hash));
    const channel = fixture.catalog.channels.find((c) => c.id === body.channel_id);
    if (channel) channel.model_hashes.push(...body.model_hashes);
    return json(fixture.models.filter((m) => body.model_hashes.includes(m.model_hash)));
  }
  const match = path.match(/^\/channels\/([^/]+)(?:\/(models|reasoning|discover))?$/);
  if (match) {
    const channel = fixture.catalog.channels.find((c) => c.id === match[1]);
    if (!channel) return json({ message: "Missing channel" }, { status: 404 });
    if (match[2] === "discover") {
      if (fixture.holdMeasurement) await new Promise<void>((resolve) => { fixture.finishMeasurement = resolve; });
      if (fixture.failMeasure) return json({ message: "Fixture catalog unavailable" }, { status: 502 });
      return json({ models: ["catalog-a", "catalog-b", "catalog-c"], elapsed_ms: 17 });
    }
    if (match[2] === "reasoning") { for (const model of fixture.models.filter((m) => channel.model_hashes.includes(m.model_hash))) model.reasoning_effort = body.effort; return json(channel); }
    if (match[2] === "models") {
      const result = body.models.map((model: ModelInput) => ({ ...model, model_hash: crypto.randomUUID(), created_at_ms: 1, updated_at_ms: 1 }));
      fixture.models.push(...result); channel.model_hashes.push(...result.map((m: Model) => m.model_hash)); return json(result, { status: 201 });
    }
    if (method === "PUT") {
      if (fixture.failSave) { fixture.failSave = false; return json({ message: "Fixture channel save failed" }, { status: 400 }); }
      Object.assign(channel, body);
      for (const model of fixture.models.filter((m) => channel.model_hashes.includes(m.model_hash))) Object.assign(model, { type: channel.type, base_url: channel.base_url, api_key: channel.api_key, custom_headers: channel.custom_headers, custom_headers_enabled: channel.custom_headers_enabled, group_name: channel.name });
      return json(channel);
    }
    if (method === "DELETE") {
      fixture.models = fixture.models.filter((m) => !channel.model_hashes.includes(m.model_hash));
      fixture.catalog.channels = fixture.catalog.channels.filter((c) => c.id !== channel.id);
      if (fixture.catalog.selection.mode === "channel" && fixture.catalog.selection.channel_id === channel.id) fixture.catalog.selection = { mode: "none" };
      return empty();
    }
  }
  if (path === "/models" && method === "GET") return json(fixture.models);
  if (path === "/models/order") { fixture.models.sort((a,b) => body.model_hashes.indexOf(a.model_hash)-body.model_hashes.indexOf(b.model_hash)); return json(fixture.models); }
  if (path === "/models/backup") return json({ format:"cursor-byok-models", version:2, models:fixture.models, ...fixture.catalog });
  if (path === "/models/backup/import") return json({ imported:0, skipped:body.models.length, total:body.models.length });
  if (path.startsWith("/models/") && method === "PUT") {
    const model = fixture.models.find((m) => m.model_hash === path.split("/").pop());
    if (model) { Object.assign(model,body); return json(model); }
  }
  return original(input, init);
};
localStorage.setItem("cursor-byok.locale", new URLSearchParams(location.search).get("locale") || "zh-CN");
document.documentElement.dataset.themePreference = "default-dark";
document.documentElement.dataset.platform = "macos";
void import("/src/index");
