import type { NetworkResponse, PluginContext } from "cursor-byok:plugin";
import { codexDeviceOAuth } from "./oauth.ts";
const session = { deviceAuthId: "synthetic-device", userCode: "TEST-CODE" };
function response(status: number, body: unknown): NetworkResponse {
  return { status, headers: {}, body: JSON.stringify(body) };
}
function context(
  fetch: PluginContext["network"]["fetch"],
  signal = new AbortController().signal,
): PluginContext {
  return {
    signal,
    network: {
      fetch,
      stream: () => {
        throw new Error("unexpected stream");
      },
    },
  };
}
function equal(actual: unknown, expected: unknown) {
  if (actual !== expected) throw new Error(`Expected ${expected}, observed ${actual}`);
}
Deno.test("cancellation must not retry device token request", async () => {
  let calls = 0;
  const abort = new AbortController();
  try {
    await codexDeviceOAuth.poll(
      session,
      context(() => {
        calls++;
        abort.abort();
        return Promise.reject(new DOMException("cancelled", "AbortError"));
      }, abort.signal),
    );
  } catch {}
  equal(calls, 1);
});
Deno.test("explicit access_denied must terminate even on HTTP 403", async () => {
  const result = await codexDeviceOAuth.poll(
    session,
    context(() => Promise.resolve(response(403, { error: "access_denied" }))),
  );
  equal(result.status, "denied");
});
Deno.test("HTTP error with access_token must not complete authorization", async () => {
  const result = await codexDeviceOAuth.poll(
    session,
    context(() =>
      Promise.resolve(
        response(401, {
          access_token: "synthetic-access-token",
          refresh_token: "synthetic-refresh-token",
        }),
      )
    ),
  );
  equal(result.status, "failed");
});
Deno.test("authorization code exchange must reject non-success HTTP status", async () => {
  let calls = 0;
  const result = await codexDeviceOAuth.poll(
    session,
    context(() =>
      Promise.resolve(
        ++calls === 1
          ? response(200, {
            authorization_code: "synthetic-code",
            code_verifier: "synthetic-verifier",
          })
          : response(401, {
            access_token: "synthetic-access-token",
            refresh_token: "synthetic-refresh-token",
          }),
      )
    ),
  );
  equal(result.status, "failed");
  equal(calls, 2);
});
Deno.test("bare pending responses and explicit polling states remain usable", async () => {
  for (
    const [status, body, expected] of [
      [403, {}, "pending"],
      [403, {
        error: { code: "deviceauth_authorization_pending", message: "Waiting for confirmation" },
      }, "pending"],
      [403, {
        error: {
          code: "unexpected_deviceauth_authorization_pending",
          message: "Waiting for confirmation",
        },
      }, "failed"],
      [404, {}, "pending"],
      [400, { error: "authorization_pending" }, "pending"],
      [403, { error: { message: "device authorization is pending" } }, "pending"],
      [403, { error: "slow_down" }, "slow-down"],
      [403, { error: "expired_token" }, "failed"],
      [403, { error: "deviceauth_expired" }, "failed"],
      [404, { error: "access_denied", error_description: "authorization is pending" }, "denied"],
    ] as const
  ) {
    const result = await codexDeviceOAuth.poll(
      session,
      context(() => Promise.resolve(response(status, body))),
    );
    equal(result.status, expected);
  }
});

Deno.test("device-code begin honors an absolute expires_at timestamp", async () => {
  const expected = Date.parse("2099-03-01T00:00:00.000Z");
  const begun = await codexDeviceOAuth.begin(
    context(() => Promise.resolve(response(200, {
      device_auth_id: "synthetic-device",
      user_code: "TEST-CODE",
      expires_at: "2099-03-01T00:00:00.000Z",
      interval: "5",
    }))),
  );
  equal(begun.expiresAtMs, expected);
});
Deno.test("unknown errors and non-success statuses cannot create credentials", async () => {
  for (
    const [status, body] of [
      [200, { error: "invalid_grant", access_token: "synthetic-token" }],
      [400, {
        error: "invalid_client",
        message: "authorization is pending",
        access_token: "synthetic-token",
      }],
      [302, { access_token: "synthetic-token" }],
      [500, { access_token: "synthetic-token" }],
      [401, {}],
      [200, {}],
    ] as const
  ) {
    const result = await codexDeviceOAuth.poll(
      session,
      context(() => Promise.resolve(response(status, body))),
    );
    equal(result.status, "failed");
  }
});
Deno.test("already cancelled begin and poll do not contact the host", async () => {
  const abort = new AbortController();
  abort.abort();
  let calls = 0;
  const ctx = context(() => {
    calls++;
    return Promise.resolve(response(200, { access_token: "synthetic-token" }));
  }, abort.signal);
  for (
    const operation of [
      () => codexDeviceOAuth.begin(ctx),
      () => codexDeviceOAuth.poll(session, ctx),
    ]
  ) {
    let rejected = false;
    try {
      await operation();
    } catch {
      rejected = true;
    }
    equal(rejected, true);
  }
  equal(calls, 0);
});
Deno.test("late successful token response after cancellation is not completed", async () => {
  const abort = new AbortController();
  let calls = 0;
  const ctx = context(() => {
    calls++;
    abort.abort();
    return Promise.resolve(response(200, { access_token: "synthetic-token" }));
  }, abort.signal);
  let rejected = false;
  try {
    await codexDeviceOAuth.poll(session, ctx);
  } catch {
    rejected = true;
  }
  equal(rejected, true);
  equal(calls, 1);
});
Deno.test("cancellation during authorization code exchange remains cancellation", async () => {
  const abort = new AbortController();
  let calls = 0;
  const ctx = context(() => {
    if (++calls === 1) {
      return Promise.resolve(
        response(200, {
          authorization_code: "synthetic-code",
          code_verifier: "synthetic-verifier",
        }),
      );
    }
    abort.abort();
    return Promise.reject(new DOMException("cancelled", "AbortError"));
  }, abort.signal);
  let rejected = false;
  try {
    await codexDeviceOAuth.poll(session, ctx);
  } catch {
    rejected = true;
  }
  equal(rejected, true);
  equal(calls, 2);
});
Deno.test("authorization code exchange rejects error bodies without retrying the code", async () => {
  for (
    const reply of [
      response(200, { error: "invalid_grant", access_token: "synthetic-token" }),
      response(200, {}),
    ]
  ) {
    let calls = 0;
    const ctx = context(() =>
      Promise.resolve(
        ++calls === 1
          ? response(200, {
            authorization_code: "synthetic-code",
            code_verifier: "synthetic-verifier",
          })
          : reply,
      )
    );
    const result = await codexDeviceOAuth.poll(session, ctx);
    equal(result.status, "failed");
    equal(calls, 2);
  }
});
Deno.test("successful direct token response still returns an account draft", async () => {
  let calls = 0;
  const result = await codexDeviceOAuth.poll(
    session,
    context(() => {
      calls++;
      return Promise.resolve(
        response(200, {
          access_token: "synthetic-token",
          refresh_token: "synthetic-refresh",
          status: "success",
          error: null,
        }),
      );
    }),
  );
  equal(result.status, "completed");
  equal(calls, 1);
});
