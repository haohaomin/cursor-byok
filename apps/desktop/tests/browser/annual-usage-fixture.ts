// Real React and charts on synthetic management responses only.
import { installDemoApi } from "/src/demo/api";
import type { Overview } from "/src/shared/api";

const DAY_MS = 86_400_000;
type DailyMode = "full" | "truncated" | "error";
const fixture = {
  main: [] as string[],
  daily: [] as { query: string; response?: Response; respond: (mode: DailyMode) => void }[],
};
Object.assign(window, { annualUsageFixture: fixture });

function overview(calls: number, series: Overview["token_usage_series"]): Overview {
  const tokens = series.reduce((sum, bucket) => sum + bucket.input_tokens, 0);
  return {
    metrics: {
      llm_calls: calls, successful_calls: calls, failed_calls: 0,
      token_usage: tokens, prompt_tokens: tokens, input_tokens: tokens,
      cache_read_tokens: 0, cache_write_tokens: 0, output_tokens: 0,
    },
    model_usage: [],
    token_usage_granularity: "day",
    token_usage_series: series,
  };
}

const bucket = (bucket_start_ms: number, input_tokens: number) =>
  ({ bucket_start_ms, input_tokens, cache_read_tokens: 0, cache_write_tokens: 0, output_tokens: 0 });

installDemoApi();
const demoFetch = window.fetch;
window.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input, location.href);
  if (url.pathname !== "/__byok-api__/api/overview") return demoFetch(input, init);
  if (!url.searchParams.has("start_ms")) return Promise.resolve(Response.json(overview(101, [])));
  const params = url.searchParams;
  const start = Number(params.get("start_ms"));
  const end = Number(params.get("end_ms"));
  const lastDay = Math.floor((end - 1) / DAY_MS) * DAY_MS;
  const selected = params.get("model_hashes") === '["mock-gpt"]';
  if (params.get("bucket_ms") === String(DAY_MS)) {
    return new Promise<Response>((resolve) => {
      const record: (typeof fixture.daily)[number] = {
        query: url.search,
        respond: (mode) => {
          if (mode === "error") {
            record.response = Response.json({ message: "Fixture calendar unavailable" }, { status: 503 });
          } else {
            const series = Array.from({ length: mode === "truncated" ? 60 : 365 }, (_, offset) => {
              const stamp = start + offset * DAY_MS;
              return bucket(stamp, stamp === lastDay - 90 * DAY_MS ? (selected ? 110 : 610)
                : stamp === lastDay - 10 * DAY_MS ? 220 : 0);
            });
            record.response = Response.json(overview(selected ? 7 : 9, series));
          }
          resolve(record.response);
        },
      };
      fixture.daily.push(record);
    });
  }
  fixture.main.push(url.search);
  const recent = lastDay - 10 * DAY_MS;
  return Promise.resolve(Response.json(overview(selected ? 7 : 9, [bucket(recent >= start ? recent : lastDay, 220)])));
};

localStorage.setItem("cursor-byok.locale", "zh-CN");
void import("/src/index");
