// Real React settings page; synthetic management data, no provider requests.
import { installDemoApi } from "/src/demo/api";
import type { CompactionSettings } from "/src/shared/api";
installDemoApi();
const original = window.fetch;
const fixture = window.compactionFixture = {
  settings: { auto_compaction_prompt_file: "", auto_compaction_timeout_secs: 180, auto_compaction_output_tokens: 16384, auto_compaction_reserve_tokens: null } as CompactionSettings,
  patches: [] as Partial<CompactionSettings>[],
  failSave: false,
  files: ["brief.md", "tasks.md"],
  failList: false,
  openRequests: [] as Array<{method?: string; hasBody: boolean}>,
  failOpen: false,
};
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
  if (url.pathname === "/__byok-api__/api/desktop/compaction-prompts/open") {
    fixture.openRequests.push({ method: init?.method, hasBody: init?.body != null || !!url.search });
    if (fixture.failOpen) return Response.json({ error: "Fixture open folder failed" }, { status: 500 });
    return new Response(null, { status: 204 });
  }
  if (url.pathname === "/__byok-api__/api/settings/compaction/prompt-files") {
    if (fixture.failList) return Response.json({ error: "File list failed" }, { status: 500 });
    return Response.json({ directory: "~/.cursor-byok-v3/prompts", files: fixture.files });
  }
  if (url.pathname === "/__byok-api__/api/settings/compaction") {
    if (init?.method === "PATCH") {
      const body = JSON.parse(String(init.body));
      fixture.patches.push(body);
      if (fixture.failSave) {
        fixture.failSave = false;
        return Response.json({ error: "Fixture compaction save failed" }, { status: 500 });
      }
      fixture.settings = { ...fixture.settings, ...body };
    }
    return Response.json(fixture.settings);
  }
  return original(input, init);
};
localStorage.setItem("cursor-byok.locale", new URLSearchParams(location.search).get("locale") || "zh-CN");
document.documentElement.dataset.themePreference = "default-dark";
document.documentElement.dataset.platform = "macos";
void import("/src/index");
