// The real Settings page, backed only by synthetic responses.
import { installDemoApi } from "/src/demo/api";
installDemoApi();
const demoFetch = window.fetch;
const fixture = window.externalApiReadFixture = {
  reads: 0, writes: 0, release: null as ((succeeded: boolean) => void) | null,
};
window.fetch = async (input, init) => {
  const requestUrl = input instanceof Request ? input.url : input.toString();
  if (new URL(requestUrl, location.href).pathname !== "/__byok-api__/api/settings/external-api") {
    return demoFetch(input, init);
  }
  if ((init?.method ?? (input instanceof Request ? input.method : "GET")) !== "GET") {
    fixture.writes++;
    throw new Error("unexpected external API write during read recovery");
  }
  fixture.reads++;
  const succeeded = await new Promise<boolean>(resolve => { fixture.release = resolve; });
  fixture.release = null;
  return succeeded
    ? Response.json({ enabled: false, api_key: "" })
    : Response.json({ error: "Synthetic read failure" }, { status: 503 });
};
localStorage.setItem("cursor-byok.locale", "zh-CN");
void import("/src/index");
