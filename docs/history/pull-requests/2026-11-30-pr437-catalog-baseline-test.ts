import { antigravityModels, parseAntigravityModels } from "./models.ts";

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

Deno.test("an empty account model map stays empty", () => {
  const models = parseAntigravityModels({ models: {} });
  console.log(JSON.stringify({ returnedModels: models.length }));
  assert(models.length === 0, "empty account directory was populated from static entries");
});

Deno.test("account model discovery does not add models absent from the response", () => {
  const models = parseAntigravityModels({
    models: { "synthetic-model": { displayName: "Synthetic", supportsImages: false } },
  });
  console.log(JSON.stringify({ returnedModels: models.length }));
  assert(models.length === 1 && models[0].id === "synthetic-model", "unreported models were appended");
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
  console.log(JSON.stringify({ requests, rejected, returnedModels: count }));
  assert(rejected, "failed account discovery was reported as a successful static directory");
});
