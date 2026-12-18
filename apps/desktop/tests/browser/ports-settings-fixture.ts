// Real SettingsPage using a delayed, in-memory port settings API.
import { installDemoApi } from "/src/demo/api";
import type { PortSettings } from "/src/shared/api";

type PendingSave = { body: PortSettings; respond: (ok: boolean) => void };

declare global {
  interface Window {
    portsSettingsFixture: {
      requests: PendingSave[];
      portReads: PortSettings[];
      waitingModelReads: number;
      holdModels: () => void;
      releaseModels: () => void;
    };
  }
}

installDemoApi();
const demoFetch = window.fetch;
let settings: PortSettings = { proxy_port: 51000, service_port: 51001 };
let heldModels: Promise<void> | undefined;
let releaseModelResponses: (() => void) | undefined;
const fixture = window.portsSettingsFixture = {
  requests: [] as PendingSave[],
  portReads: [] as PortSettings[],
  waitingModelReads: 0,
  holdModels() {
    heldModels = new Promise(resolve => { releaseModelResponses = resolve; });
  },
  releaseModels() {
    releaseModelResponses?.();
    releaseModelResponses = undefined;
    heldModels = undefined;
  },
};
window.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input, location.href);
  if (url.pathname === "/__byok-api__/api/models" && heldModels) {
    fixture.waitingModelReads++;
    return heldModels.then(() => demoFetch(input, init));
  }
  if (url.pathname !== "/__byok-api__/api/settings/ports") return demoFetch(input, init);
  if (init?.method !== "PUT") {
    fixture.portReads.push({ ...settings });
    return Promise.resolve(Response.json(settings));
  }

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
