import type { NetworkResponse, PluginContext } from "cursor-byok:plugin";
import { ModelListAuthError } from "cursor-byok:model";
import type { ResourceSnapshot } from "cursor-byok:resource";
import { ANTIGRAVITY_ENDPOINTS, antigravityModels, parseAntigravityModels } from "./models.ts";

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

Deno.test("an empty account model map stays empty", () => {
  const models = parseAntigravityModels({ models: {} });
  assert(models.length === 0, "empty account directory was populated from static entries");
});

Deno.test("account model discovery does not add models absent from the response", () => {
  const models = parseAntigravityModels({
    models: { "synthetic-model": { displayName: "Synthetic", supportsImages: false } },
  });
  assert(
    models.length === 1 && models[0].id === "synthetic-model",
    "unreported models were appended",
  );
});

Deno.test("failed model discovery rejects instead of publishing a static success", async () => {
  let requests = 0;
  let rejected = false;
  let count: number | null = null;
  try {
    const models = await antigravityModels.list({
      resource: {
        id: "synthetic-resource",
        type: "google-account",
        key: "synthetic-account",
        state: { status: "ready" },
        privateData: { accessToken: "synthetic-access", projectId: "synthetic-project" },
      },
    }, {
      signal: new AbortController().signal,
      network: {
        fetch: () => {
          requests++;
          return Promise.resolve({ status: 503, headers: {}, body: "temporarily unavailable" });
        },
        stream: () => Promise.reject(new Error("unexpected stream")),
      },
    });
    count = models.length;
  } catch {
    rejected = true;
  }
  assert(rejected, "failed account discovery was reported as a successful static directory");
  assert(count === null && requests === 3, "temporary failures should try each endpoint once");
});

function resource(projectId?: string): ResourceSnapshot {
  return {
    id: "test",
    type: "antigravity-account",
    key: "test",
    state: { status: "ready" },
    privateData: { accessToken: "synthetic-access", ...(projectId ? { projectId } : {}) },
  };
}

function response(status: number, payload: unknown = { models: {} }): NetworkResponse {
  return { status, headers: {}, body: JSON.stringify(payload) };
}

function fixture(
  fetch: PluginContext["network"]["fetch"],
  signal = new AbortController().signal,
): PluginContext {
  return {
    signal,
    network: { fetch, stream: () => Promise.reject(new Error("unexpected stream")) },
  };
}

async function rejects(task: () => Promise<unknown>, message: string): Promise<void> {
  try {
    await task();
  } catch (error) {
    assert(error instanceof Error && error.message.includes(message), `unexpected error: ${error}`);
    return;
  }
  throw new Error(`expected rejection containing ${message}`);
}

Deno.test("discovery requires an account and token before sending requests", async () => {
  let requests = 0;
  const context = fixture(() => {
    requests++;
    return Promise.resolve(response(200));
  });
  await rejects(() => antigravityModels.list({ resource: null }, context), "Add a Google account");
  await rejects(
    () => antigravityModels.list({ resource: { ...resource(), privateData: {} } }, context),
    "access token",
  );
  assert(requests === 0, "invalid credentials must not reach the network");
});

Deno.test("discovery returns each account's response without cross-account state", async () => {
  for (const id of ["synthetic-a", "synthetic-b"]) {
    const models = await antigravityModels.list(
      { resource: resource() },
      fixture((_url, init) => {
        assert(init?.body === "{}", "missing project must not be replaced by a hardcoded project");
        assert(init?.headers?.authorization === "Bearer synthetic-access", "account token missing");
        return Promise.resolve(
          response(200, { models: { [id]: { displayName: id, maxOutputTokens: 1234 } } }),
        );
      }),
    );
    assert(
      models.length === 1 && models[0].id === id,
      "catalog included models from another source",
    );
    assert(models[0].maxOutputTokens === 1234, "advertised output budget was lost");
  }
});

Deno.test("empty discovery is authoritative and does not probe more endpoints", async () => {
  let requests = 0;
  const models = await antigravityModels.list(
    { resource: resource("project") },
    fixture(() => {
      requests++;
      return Promise.resolve(response(200));
    }),
  );
  assert(
    models.length === 0 && requests === 1,
    "empty account map was replaced by another response",
  );
});

Deno.test("terminal HTTP errors are reported without endpoint retries", async () => {
  for (const status of [400, 401, 403, 429]) {
    let requests = 0;
    await rejects(() =>
      antigravityModels.list(
        { resource: resource() },
        fixture(() => {
          requests++;
          return Promise.resolve(response(status, { error: "synthetic-sensitive-body" }));
        }),
      ), `HTTP ${status}`);
    assert(requests === 1, `HTTP ${status} was retried`);
  }
});

Deno.test("only rejected renewable credentials request host recovery during discovery", async () => {
  for (
    const [status, renewable] of [[401, true], [401, false], [403, true], [429, true]] as const
  ) {
    let requests = 0;
    const account = resource();
    if (renewable) account.privateData = { accessToken: "test", refreshToken: "synthetic" };
    const result = await antigravityModels.list(
      { resource: account },
      fixture(() => {
        requests++;
        return Promise.resolve(response(status, { error: "private response" }));
      }),
    ).catch((error) => error);
    assert(result instanceof Error && result.message.includes(String(status)), "missing status");
    assert(!result.message.includes("private response"), "error body leaked");
    assert(
      (result instanceof ModelListAuthError) === (renewable && status === 401),
      "wrong recovery signal",
    );
    assert(requests === 1, "the plugin retried before the host rotated credentials");
  }
});

Deno.test("a forbidden project is retried once without the project", async () => {
  const bodies: string[] = [];
  const models = await antigravityModels.list(
    { resource: resource("stored-project") },
    fixture((_url, init) => {
      bodies.push(init?.body ?? "");
      return Promise.resolve(
        bodies.length === 1 ? response(403) : response(200, { models: { discovered: {} } }),
      );
    }),
  );
  assert(
    JSON.stringify(bodies) === JSON.stringify(['{"project":"stored-project"}', "{}"]),
    "unexpected project requests",
  );
  assert(models.length === 1 && models[0].id === "discovered", "account discovery result was lost");
});

Deno.test("network and temporary endpoint failures can recover on the next endpoint", async () => {
  for (const failure of ["network", 503] as const) {
    const urls: string[] = [];
    const models = await antigravityModels.list(
      { resource: resource("project") },
      fixture((url) => {
        urls.push(url);
        if (urls.length === 1) {
          if (failure === "network") {
            return Promise.reject(new Error("synthetic transport failure"));
          }
          return Promise.resolve(response(failure));
        }
        return Promise.resolve(response(200, { models: { recovered: {} } }));
      }),
    );
    assert(
      urls.length === 2 && urls[1].startsWith(ANTIGRAVITY_ENDPOINTS[1]),
      "endpoint did not change",
    );
    assert(models.length === 1 && models[0].id === "recovered", "recovery result missing");
  }
});

Deno.test("malformed successful responses fail instead of replacing the catalog", async () => {
  for (const body of ["not JSON", "{}", '{"models":[]}', '{"models":null}']) {
    let requests = 0;
    await rejects(() =>
      antigravityModels.list(
        { resource: resource() },
        fixture(() => {
          requests++;
          return Promise.resolve({ status: 200, headers: {}, body });
        }),
      ), "invalid");
    assert(requests === 1, "malformed successful response was ignored");
  }
});

Deno.test("cancellation before or during discovery prevents retry and result publication", async () => {
  for (const mode of ["before", "reject", "resolve"]) {
    const controller = new AbortController();
    let requests = 0;
    if (mode === "before") controller.abort(new Error("synthetic cancellation"));
    await rejects(() =>
      antigravityModels.list(
        { resource: resource() },
        fixture(() => {
          requests++;
          controller.abort(new Error("synthetic cancellation"));
          return mode === "reject"
            ? Promise.reject(new Error("fetch aborted"))
            : Promise.resolve(response(200));
        }, controller.signal),
      ), "synthetic cancellation");
    assert(requests === (mode === "before" ? 0 : 1), "cancellation was swallowed");
  }
});

Deno.test("model parsing filters invalid IDs and keeps safe advertised metadata", () => {
  const models = parseAntigravityModels({
    models: {
      " chat_20706 ": {},
      " ": {},
      invalid: null,
      " gemini-test ": { displayName: "Discovered", supportsThinking: true, maxOutputTokens: 1234 },
      "gemini-test": { displayName: "Duplicate" },
      "claude-test": { maxOutputTokens: Infinity },
      "fractional": { maxOutputTokens: 1.5 },
    },
  });
  assert(
    models.length === 3 && models[0].id === "gemini-test",
    "invalid or duplicate entries survived",
  );
  assert(
    models[0].displayName === "Discovered" && models[0].maxOutputTokens === 1234,
    "metadata changed",
  );
  assert(
    JSON.stringify(models[0].privateData) === '{"reasoningEfforts":["low","medium","high"]}',
    "thinking metadata lost",
  );
  assert(
    models[1].maxOutputTokens === 65536 && models[2].maxOutputTokens === 65536,
    "invalid output budgets survived",
  );
});
