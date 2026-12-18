// Real SettingsPage using a delayed, in-memory port settings API.
import { installDemoApi } from "/src/demo/api";
import type { PortSettings } from "/src/shared/api";

type PendingSave = { body: PortSettings; respond: (ok: boolean) => void };

declare global {
  interface Window {
    portsSettingsFixture: { requests: PendingSave[] };
  }
}

installDemoApi();
const demoFetch = window.fetch;
let settings: PortSettings = { proxy_port: 51000, service_port: 51001 };
const fixture = window.portsSettingsFixture = { requests: [] as PendingSave[] };
window.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input, location.href);
  if (url.pathname !== "/__byok-api__/api/settings/ports") return demoFetch(input, init);
  if (init?.method !== "PUT") return Promise.resolve(Response.json(settings));

  const body = JSON.parse(String(init.body)) as PortSettings;
  return new Promise<Response>((resolve) => fixture.requests.push({
    body,
    respond: (ok) => {
      if (ok) {
        settings = { ...body };
        resolve(Response.json(settings));
      } else {
        resolve(Response.json({ message: "Fixture port save failed" }, { status: 503 }));
      }
    },
  }));
};

localStorage.setItem("cursor-byok.locale", "zh-CN");
void import("/src/index");
