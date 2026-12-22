// An inert UI fixture: no connection tests, backend hosts, configuration export, or tokens.
import { installDemoApi } from "/src/demo/api";
import type { McpSettings, McpSettingsInput } from "/src/shared/api";

installDemoApi();
const original = window.fetch;
const a = {id:"fixture-a",name:"Fixture backend A",url:"https://fixture.invalid/a",enabled:false,has_token:false};
const b = {id:"fixture-b",name:"Fixture backend B",url:"https://fixture.invalid/b",enabled:false,has_token:false};
const fixture = {
  settings: {revision:"fixture-initial",enabled:false,backends:[a,b]} as McpSettings,
  reads:0, holdNext:false, releaseMissing:null as null | (() => void), failNextSave:false,
  attempts:[] as Array<{revision:string;ids:(string|null)[];names:string[];status:number}>,
  rejectedUnsupportedOperations:0,
};
Object.assign(window,{mcpMissingEditFixture:fixture});

window.fetch = async (input, init) => {
  const path = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href).pathname;
  const method = init?.method ?? "GET";
  if (path === "/__byok-api__/api/mcp" && method === "GET") {
    fixture.reads++;
    if (fixture.holdNext) {
      fixture.holdNext = false;
      return new Promise<Response>(resolve => {
        fixture.releaseMissing = () => {
          fixture.settings = {revision:"fixture-current",enabled:false,backends:[b]};
          fixture.releaseMissing = null;
          resolve(Response.json(fixture.settings));
        };
      });
    }
    return Response.json(fixture.settings);
  }
  if (path === "/__byok-api__/api/mcp" && method === "PUT") {
    const data = JSON.parse(String(init?.body)) as McpSettingsInput;
    if (data.enabled || data.rotate_token || data.backends.some(item => item.enabled || item.token !== undefined || !item.url.startsWith("https://fixture.invalid/"))) {
      fixture.rejectedUnsupportedOperations++;
      return Response.json({message:"Unsupported synthetic operation"}, {status:400});
    }
    const status = fixture.failNextSave ? 503 : data.revision === fixture.settings.revision ? 200 : 400;
    fixture.failNextSave = false;
    fixture.attempts.push({revision:data.revision,ids:data.backends.map(x=>x.id??null),names:data.backends.map(x=>x.name),status});
    if (status !== 200) return Response.json({message:status === 503 ? "Fixture MCP save rejected" : "Fixture revision mismatch"},{status});
    fixture.settings = {
      revision:"fixture-ack-"+fixture.attempts.length, enabled:false,
      backends:data.backends.map((x,index)=>({id:x.id??"fixture-new-"+index,name:x.name,url:x.url,enabled:false,has_token:false})),
    };
    return Response.json(fixture.settings);
  }
  if (path.startsWith("/__byok-api__/api/mcp/")) {
    fixture.rejectedUnsupportedOperations++;
    return Response.json({message:"Synthetic fixture forbids connection/configuration operations"}, {status:400});
  }
  return original(input,init);
};
localStorage.setItem("cursor-byok.locale","zh-CN");
document.documentElement.dataset.themePreference="default-dark";
document.documentElement.dataset.platform="macos";
void import("/src/index");
