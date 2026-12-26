// Real app settings with one synthetic port endpoint; never contacts the user's service.
import { installDemoApi } from "/src/demo/api";
import type { PortSettings } from "/src/shared/api";

installDemoApi();
const fallback = window.fetch;
const zero = new URLSearchParams(location.search).has("zero");
let settings: PortSettings = zero ? { proxy_port: 0, service_port: 0 } : { proxy_port: 51000, service_port: 51001 };
const fixture = {
  responses: [] as ((ok: boolean) => void)[],
  writes: [] as PortSettings[],
};
Object.assign(window, { portsFirstRead: fixture });
window.fetch = (input, init) => {
  const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
  if (path !== "/__byok-api__/api/settings/ports") return fallback(input, init);
  if (!init?.method || init.method === "GET") {
    return new Promise(resolve => fixture.responses.push(ok => resolve(ok
      ? Response.json(settings) : Response.json({ message: "Synthetic ports read failed" }, { status: 503 }))));
  }
  if (init.method !== "PUT") throw Error("Unexpected synthetic port settings operation");
  const body = JSON.parse(String(init.body)) as PortSettings;
  fixture.writes.push(body);
  // Keep a mistaken unconfirmed-value write observable but do not accept it.
  if (body.service_port !== settings.service_port) return Promise.resolve(Response.json({ message: "Synthetic guard rejects changed untouched port" }, { status: 409 }));
  settings = body;
  return Promise.resolve(Response.json(settings));
};
localStorage.setItem("cursor-byok.locale", "zh-CN");
void import("/src/index");
