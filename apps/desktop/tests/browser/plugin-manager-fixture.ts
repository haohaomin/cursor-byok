import { installDemoApi } from "/src/demo/api";
installDemoApi();
const original = window.fetch;
const makeAccount = (id: string) => ({
  id,
  enabled: true,
  displayName: `Account ${id}`,
  description: null,
  state: { status: "ready" },
  metrics: [{
    id: "weekly",
    label: { "zh-CN": "周额度", "en-US": "Weekly quota" },
    unit: "percent",
    value: 11,
  }],
  createdAtMs: 0,
  automations: {},
});
const plugin = {
  id: "fixture.manager",
  name: "Account refresh fixture",
  version: "0.0.0",
  author: null,
  icon: "data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22/%3E",
  providers: [],
  resources: [{
    type: "account",
    displayName: { "zh-CN": "测试账号", "en-US": "Test accounts" },
    // The ordinary account-manager fixture represents a plugin that supports
    // interactive addition. Capability-specific tests replace this array.
    add: [{ id: "synthetic-add", type: "oauth2.0", displayName: "Synthetic sign-in", description: null }],
    import: null,
    actions: [],
    canRefresh: true,
    canExport: true,
    canRemove: true,
    selection: { resourceId: "a" as string | null, autoSwitch: false },
    resources: [makeAccount("a"), makeAccount("b"), makeAccount("c")],
  }],
};
const fixture = window.managerFixture = {
  plugin,
  events: [] as string[],
  held: new Map<string, () => void>(),
  hold: new Set<string>(),
  fail: new Set<string>(),
  holdSnapshot: false,
  snapshotHeld: null as (() => void) | null,
  add(id: string) {
    plugin.resources[0].resources.push(makeAccount(id));
  },
};
window.fetch = async (input, init) => {
  const path = new URL(
    typeof input === "string"
      ? input
      : input instanceof URL
      ? input.href
      : input.url,
    location.href,
  ).pathname;
  if (path.endsWith("/api/plugins/runtime")) {
    return Response.json({
      state: "ready",
      version: "fixture",
      target: "fixture",
      phase: null,
      downloaded_bytes: 0,
      total_bytes: null,
      error: null,
    });
  }
  if (path.endsWith("/api/plugins")) {
    fixture.events.push("snapshot");
    const body = JSON.stringify([plugin]);
    if (fixture.holdSnapshot) {
      fixture.holdSnapshot = false;
      await new Promise<void>((resolve) => {
        fixture.snapshotHeld = resolve;
      });
    }
    return new Response(body, {
      headers: { "content-type": "application/json" },
    });
  }
  const selection = path.match(/\/resources\/account\/(selection|auto-switch)$/);
  if (selection && init?.method === "PUT") {
    const action = selection[1];
    const body = JSON.parse(String(init.body));
    fixture.events.push(`${action}:${body.resourceId ?? body.enabled}`);
    if (fixture.hold.has(action)) await new Promise<void>((resolve) => fixture.held.set(action, resolve));
    if (fixture.fail.has(action)) return Response.json({error: `${action} failed`}, {status: 503});
    if (action === "selection") plugin.resources[0].selection.resourceId = body.resourceId;
    else plugin.resources[0].selection.autoSwitch = body.enabled;
    return new Response(null, {status: 204});
  }
  const remove = path.match(/\/resources\/account\/([^/]+)$/);
  if (remove && init?.method === "DELETE") {
    fixture.events.push(`delete:${remove[1]}`);
    const group = plugin.resources[0];
    group.resources = group.resources.filter(account => account.id !== remove[1]);
    if (group.selection.resourceId === remove[1]) group.selection.resourceId = group.resources[0]?.id ?? null;
    return new Response(null, {status: 204});
  }
  const refresh = path.match(/\/resources\/account\/([^/]+)\/refresh$/);
  if (refresh) {
    const id = refresh[1];
    fixture.events.push(`refresh:${id}`);
    if (fixture.hold.has(id)) {
      await new Promise<void>((resolve) => fixture.held.set(id, resolve));
    }
    if (fixture.fail.has(id)) {
      return Response.json({ error: `refresh ${id} failed` }, { status: 503 });
    }
    const account = plugin.resources[0].resources.find((item) =>
      item.id === id
    );
    if (account) account.metrics[0].value = 67;
    fixture.events.push(`complete:${id}`);
    return new Response(null, { status: 204 });
  }
  return original(input, init);
};
localStorage.setItem(
  "cursor-byok.locale",
  new URLSearchParams(location.search).get("locale") || "zh-CN",
);
document.documentElement.dataset.themePreference = "default-dark";
document.documentElement.dataset.platform = "macos";
void import("/src/index");
