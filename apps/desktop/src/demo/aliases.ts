import { isAliasSettingsPatch, type Alias, type AliasInput, type AliasSettings } from "../shared/api";

let groups: Alias[] = [];
let settings: AliasSettings = { rate_limit_seconds: 60, transient_seconds: 30, authorization_seconds: 600, connect_timeout_seconds: 10, first_token_timeout_seconds: 60 };

/** In-memory management data for the desktop demo, never a provider request. */
export function aliasResponse(path: string, method: string, body: unknown): Response | null {
  if (path === "/aliases/metrics") return Response.json([]);
  if (path === "/aliases/settings") {
    if (method === "PUT") settings = body as AliasSettings;
    if (method === "PATCH") {
      if (!isAliasSettingsPatch(body)) {
        return Response.json({ code: "invalid_argument", message: "Invalid model group timing settings" }, { status: 400 });
      }
      if (Object.keys(body).length) settings = { ...settings, ...body };
    }
    return Response.json(settings);
  }
  if (path === "/aliases/order") {
    const { ids } = body as { ids: string[] };
    groups = ids.map((id, index) => ({ ...groups.find(group => group.id === id)!, sort_order: index }));
    return Response.json(groups);
  }
  if (path === "/aliases" && method === "GET") return Response.json(groups);
  if (path !== "/aliases" && !path.startsWith("/aliases/")) return null;
  const id = method === "POST" ? `alias:${crypto.randomUUID()}` : decodeURIComponent(path.slice("/aliases/".length));
  if (method === "DELETE") {
    groups = groups.filter(group => group.id !== id);
    return new Response(null, { status: 204 });
  }
  const input = body as AliasInput;
  const existing = groups.find(group => group.id === id);
  const saved: Alias = { ...input, id, enabled: input.enabled && input.targets.length > 0,
    targets: input.targets.map(target => ({ ...target, id: target.id || crypto.randomUUID() })),
    sort_order: existing?.sort_order ?? groups.length, created_at_ms: existing?.created_at_ms ?? Date.now(), updated_at_ms: Date.now(),
  };
  groups = existing ? groups.map(group => group.id === id ? saved : group) : [...groups, saved];
  return Response.json(saved, { status: existing ? 200 : 201 });
}
