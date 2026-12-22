// Exercise the real management UI with synthetic data, not a user or provider backend.
import { installDemoApi } from "/src/demo/api";
import type { Overview } from "/src/shared/api";

function overview(count: number): Overview {
  return {
    metrics: {
      llm_calls: count, successful_calls: count, failed_calls: 0,
      token_usage: 0, prompt_tokens: 0, input_tokens: 0,
      cache_read_tokens: 0, cache_write_tokens: 0, output_tokens: 0,
    },
    model_usage: [],
    token_usage_granularity: "day",
    token_usage_series: [],
  };
}

installDemoApi();
const demoFetch = window.fetch;
const fixture = window.overviewFixture = {
  hold: false,
  requests: [] as { query: string; respond: (count: number | "error") => void }[],
};
window.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input, location.href);
  if (url.pathname !== "/__byok-api__/api/overview") return demoFetch(input, init);
  if (!url.searchParams.has("start_ms")) return Promise.resolve(Response.json(overview(101)));
  if (url.searchParams.get("bucket_ms") === "86400000") {
    const start = Number(url.searchParams.get("start_ms"));
    const data = overview(9);
    data.token_usage_series = Array.from({ length: 365 }, (_, offset) => ({
      bucket_start_ms: start + offset * 86400000,
      input_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, output_tokens: 0,
    }));
    return Promise.resolve(Response.json(data));
  }
  if (!fixture.hold) return Promise.resolve(Response.json(overview(9)));
  return new Promise<Response>((resolve) => fixture.requests.push({
    query: url.search,
    respond: (count) => resolve(count === "error"
      ? Response.json({ message: "Fixture overview unavailable" }, { status: 503 })
      : Response.json(overview(count))),
  }));
};

localStorage.setItem("cursor-byok.locale", "zh-CN");
void import("/src/index");
