// Real import dialog against labels and opaque tickets, with no actual user file or provider.
import { installDemoApi } from "/src/demo/api";

const legacyPath = "/__byok-api__/api/models/import-v0049";
const confirmPath = `${legacyPath}/confirm`;
const tickets = new Map<string, number>();
let nextTicket = 0;
installDemoApi();
const demoFetch = window.fetch;
const fixture = window.legacyImportFixture = {
  revision: 1,
  label: "Fixture model before rename",
  imported: [] as string[],
  reads: [] as (RequestCache | undefined)[],
  posts: [] as { path: string; status: number }[],
  expire() { tickets.clear(); },
  failNextConfirm: false,
  omitTicket: false,
};
window.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input, location.href);
  const method = init?.method ?? "GET";
  if (method === "GET" && url.pathname === legacyPath) {
    fixture.reads.push(init?.cache);
    const ticket = `fixture-preview-${++nextTicket}`;
    tickets.set(ticket, fixture.revision);
    const exists = fixture.imported.includes(fixture.label);
    return Promise.resolve(Response.json({
      source: "Synthetic legacy configuration",
      ...(fixture.omitTicket ? {} : { preview_ticket: ticket }),
      total: 1,
      new_models: exists ? 0 : 1,
      existing_models: exists ? 1 : 0,
      models: [{ row_id: 0, model_id: "fixture-model", type: "openai", display_name: fixture.label, existing: exists }],
    }));
  }
  if (method === "POST" && (url.pathname === legacyPath || url.pathname === confirmPath)) {
    const reply = (body: unknown, status: number) => {
      fixture.posts.push({ path: url.pathname, status });
      return Promise.resolve(Response.json(body, { status }));
    };
    if (url.pathname === confirmPath) {
      const body = JSON.parse(String(init?.body)) as { preview_ticket?: string };
      const ticket = body.preview_ticket ?? "";
      const revision = tickets.get(ticket);
      tickets.delete(ticket);
      if (revision !== fixture.revision) {
        return reply({ code: "legacy_import_preview_stale", message: "Fixture preview needs refresh" }, 409);
      }
      if (fixture.failNextConfirm) {
        fixture.failNextConfirm = false;
        return reply({ message: "Fixture temporary import failure" }, 503);
      }
    }
    const exists = fixture.imported.includes(fixture.label);
    if (!exists) fixture.imported.push(fixture.label);
    return reply({ imported: exists ? 0 : 1, skipped: exists ? 1 : 0, total: 1 }, 200);
  }
  return demoFetch(input, init);
};

localStorage.setItem("cursor-byok.locale", "zh-CN");
void import("/src/index");
