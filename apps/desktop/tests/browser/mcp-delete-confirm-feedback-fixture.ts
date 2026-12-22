import { installDemoApi } from "../../src/demo/api";
import type { McpSettings, McpSettingsInput } from "../../src/shared/api";

installDemoApi();
const demoFetch = window.fetch;
const settings: McpSettings = {
  revision: "dummy-rev-a", enabled: false, backends: [
    { id: "synthetic-item", name: "Fixture dummy backend", url: "http://local-fixture.invalid/mcp", enabled: false, has_token: false },
  ],
};
const fixture = {
  reads: 0, writes: 0, committed: 0, failOnce: false, racing: false, commands: 0,
  deferNext: false, release: null as (() => void) | null,
  count: () => settings.backends.length,
};
Object.assign(window, { mcpDeleteFeedbackFixture: fixture });
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
  if (url.pathname === "/__byok-api__/api/mcp") {
    if (init?.method !== "PUT") {
      fixture.reads++;
      return Response.json(settings);
    }
    fixture.writes++;
    if (fixture.deferNext) {
      fixture.deferNext = false;
      await new Promise<void>(resolve => { fixture.release = resolve; });
      fixture.release = null;
    }
    const body: McpSettingsInput = JSON.parse(String(init.body));
    if (fixture.racing) { fixture.racing = false; settings.revision = "dummy-rev-other-window"; }
    if (fixture.failOnce) { fixture.failOnce = false; return Response.json({ message: "Fixture persistence temporarily unavailable" }, { status: 503 }); }
    if (body.revision !== settings.revision) {
      return Response.json({ message: "MCP settings changed; reload settings before saving again" }, { status: 400 });
    }
    if (body.backends.length !== 0 || body.enabled || body.rotate_token) {
      return Response.json({ message: "Unexpected fake payload" }, { status: 400 });
    }
    settings.backends = [];
    settings.revision = "dummy-rev-saved";
    fixture.committed++;
    return Response.json(settings);
  }
  if (url.pathname.startsWith("/__byok-api__/api/mcp/")) {
    fixture.commands++;
    return Response.json({ message: "Real tool operations disabled in the fixture" }, { status: 400 });
  }
  return demoFetch(input, init);
};
localStorage.setItem("cursor-byok.locale", "zh-CN");
void import("../../src/index");
