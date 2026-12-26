import {
  type ModelDefinition,
  ModelListAuthError,
  type ModelSnapshot,
  type ModelSupport,
} from "cursor-byok:model";
import { accountData } from "./resources.ts";

export const ANTIGRAVITY_PROD_ENDPOINT = "https://cloudcode-pa.googleapis.com";
export const ANTIGRAVITY_DAILY_ENDPOINT = "https://daily-cloudcode-pa.googleapis.com";
export const ANTIGRAVITY_SANDBOX_ENDPOINT = "https://daily-cloudcode-pa.sandbox.googleapis.com";

export const ANTIGRAVITY_ENDPOINTS = [
  ANTIGRAVITY_DAILY_ENDPOINT,
  ANTIGRAVITY_PROD_ENDPOINT,
  ANTIGRAVITY_SANDBOX_ENDPOINT,
];

const FETCH_AVAILABLE_MODELS_PATH = "/v1internal:fetchAvailableModels";
export const ANTIGRAVITY_USER_AGENT =
  "antigravity/hub/2.12.2 (aidev_client; os_type=darwin; arch=arm64; cl=975423596)";

export const ANTIGRAVITY_CLIENT_HEADERS: Record<string, string> = {};

const ANTIGRAVITY_DENYLIST = new Set(["chat_20706", "chat_23310"]);

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function parseAntigravityModels(payload: unknown): ModelDefinition[] {
  const root = object(payload);
  const rawModels = object(root?.models);
  if (!rawModels) throw new Error("Google model discovery returned an invalid model map");

  const models: ModelDefinition[] = [];
  const seen = new Set<string>();

  for (const [modelId, raw] of Object.entries(rawModels)) {
    const model = object(raw);
    if (!model) continue;

    const id = modelId.trim();
    if (!id || ANTIGRAVITY_DENYLIST.has(id) || seen.has(id)) continue;
    seen.add(id);

    const displayName = text(model.displayName) ?? id;
    const supportsThinking = model.supportsThinking === true;
    const reasoningEfforts = supportsThinking ? ["low", "medium", "high"] : [];
    const maxOutputTokens = typeof model.maxOutputTokens === "number" &&
        Number.isSafeInteger(model.maxOutputTokens) && model.maxOutputTokens > 0
      ? model.maxOutputTokens
      : 65_536;

    models.push({
      id,
      displayName,
      capabilities: {
        images: model.supportsImages === true || id.includes("gemini") || id.includes("claude"),
      },
      maxOutputTokens,
      privateData: { reasoningEfforts },
    });
  }

  return models;
}

export function reasoningEfforts(model: ModelSnapshot): string[] {
  const data = object(model.privateData);
  const efforts = data?.reasoningEfforts;
  return Array.isArray(efforts) ? efforts.filter((item) => typeof item === "string") : [];
}

export const antigravityModels: ModelSupport = {
  list: async ({ resource }, context): Promise<ModelDefinition[]> => {
    context.signal.throwIfAborted();
    if (!resource) throw new Error("Add a Google account before syncing models");
    const data = accountData(resource);
    // Discovery only sends a project actually stored on this account.
    const projectId = data.projectId;
    const payloads = projectId ? [{ project: projectId }, {}] : [{}];
    let lastError = new Error("Google model discovery failed");

    for (const endpoint of ANTIGRAVITY_ENDPOINTS) {
      for (const payload of payloads) {
        context.signal.throwIfAborted();
        let response;
        try {
          response = await context.network.fetch(`${endpoint}${FETCH_AVAILABLE_MODELS_PATH}`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${data.accessToken}`,
              "content-type": "application/json",
              "user-agent": ANTIGRAVITY_USER_AGENT,
              ...ANTIGRAVITY_CLIENT_HEADERS,
            },
            body: JSON.stringify(payload),
          });
        } catch {
          context.signal.throwIfAborted();
          lastError = new Error("Google model discovery network request failed");
          break;
        }
        context.signal.throwIfAborted();
        if (response.status >= 200 && response.status < 300) {
          let body: unknown;
          try {
            body = JSON.parse(response.body);
          } catch {
            throw new Error("Google model discovery returned invalid JSON");
          }
          return parseAntigravityModels(body);
        }
        lastError = new Error(`Google model discovery failed (HTTP ${response.status})`);
        if (response.status === 401 && data.refreshToken) {
          throw new ModelListAuthError(lastError.message);
        }
        // A project may be forbidden while account-wide discovery is still available.
        if (response.status === 403 && "project" in payload) continue;
        if ([404, 408, 500, 502, 503, 504].includes(response.status)) break;
        throw lastError;
      }
    }
    throw lastError;
  },
};
