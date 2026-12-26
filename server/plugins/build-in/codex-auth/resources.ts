import type { JsonValue, PluginContext } from "cursor-byok:plugin";
import type {
  ResourceAction,
  ResourceActionCard,
  ResourceActionResult,
  ResourceDraft,
  ResourceImportFile,
  ResourceImportResult,
  ResourceImportSupport,
  ResourceMetric,
  ResourcePatch,
  ResourceRefreshResult,
  ResourceSnapshot,
  ResourceState,
  ResourceView,
} from "cursor-byok:resource";

export const RESOURCE_TYPE = "chatgpt-account";

const USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
const RESET_CREDITS_URL = "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits";
const RESET_CREDITS_CONSUME_URL = `${RESET_CREDITS_URL}/consume`;
const FIVE_HOURS_SECONDS = 5 * 60 * 60;
const WEEK_SECONDS = 7 * 24 * 60 * 60;
const FIVE_HOURS_MS = FIVE_HOURS_SECONDS * 1000;

export const LIST_RESET_CARDS_ACTION_ID = "list-reset-cards";
export const CONSUME_RESET_CARD_ACTION_ID = "consume-reset-card";

export type QuotaWindow = {
  usedPercent: number | null;
  remainingPercent: number | null;
  resetAtMs: number | null;
};

export type AccountQuota = {
  planLabel: string | null;
  weekly: QuotaWindow | null;
  fiveHour: QuotaWindow | null;
  otherWindows?: (QuotaWindow & { seconds: number })[];
  resetCreditsAvailable: number | null;
  resetCreditsNextExpiryAtMs?: number;
  limitReached: boolean;
  updatedAtMs: number;
};

/** 单条 chatgpt-account 资源的 privateData 形状。 */
export type AccountData = {
  accessToken: string;
  refreshToken: string | null;
  accountId: string | null;
  displayName: string;
  quota: AccountQuota | null;
  expiresAtMs?: number;
  refreshError?: string;
  refreshRetryAtMs?: number;
};

export type CredentialCandidate = {
  accessToken: string;
  refreshToken: string | null;
  accountId?: string | null;
  displayName: string | null;
  expiresAtMs?: number;
};

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function number(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const encoded = token.split(".")[1];
  if (!encoded) return null;
  try {
    const normalized = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    const bytes = Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
    return object(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return null;
  }
}

function claim(payload: Record<string, unknown> | null, key: string): string | null {
  return payload ? text(payload[key]) : null;
}

export function chatGptAccountId(accessToken: string): string | null {
  const payload = decodeJwtPayload(accessToken);
  const auth = object(payload?.["https://api.openai.com/auth"]);
  return text(auth?.chatgpt_account_id) ?? claim(payload, "chatgpt_account_id");
}

async function tokenFingerprint(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(
    new Uint8Array(digest).slice(0, 8),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** ChatGPT access token 的邮箱通常在 OpenAI 的 profile 声明里,而不是顶层 email。 */
function profileEmail(payload: Record<string, unknown> | null): string | null {
  const profile = object(payload?.["https://api.openai.com/profile"]);
  return text(profile?.email);
}

export async function accountIdentity(
  accessToken: string,
  accountId?: string | null,
): Promise<{ key: string; displayName: string }> {
  const payload = decodeJwtPayload(accessToken);
  const identity = accountId ?? chatGptAccountId(accessToken) ??
    claim(payload, "sub") ??
    claim(payload, "email") ??
    await tokenFingerprint(accessToken);
  const displayName = claim(payload, "email") ??
    profileEmail(payload) ??
    claim(payload, "preferred_username") ??
    claim(payload, "name") ??
    identity;
  return { key: `codex:${identity}`, displayName };
}

export async function credentialDraft(credential: CredentialCandidate): Promise<ResourceDraft> {
  const identity = await accountIdentity(credential.accessToken, credential.accountId);
  const data: AccountData = {
    accessToken: credential.accessToken,
    refreshToken: credential.refreshToken,
    accountId: credential.accountId ?? chatGptAccountId(credential.accessToken),
    displayName: credential.displayName ?? identity.displayName,
    quota: null,
    ...(credential.expiresAtMs ? { expiresAtMs: credential.expiresAtMs } : {}),
  };
  return { key: identity.key, privateData: data as unknown as JsonValue };
}

export function accountData(resource: ResourceSnapshot): AccountData {
  const data = object(resource.privateData);
  const accessToken = text(data?.accessToken);
  if (!accessToken) throw new Error("ChatGPT account resource is missing its access token");
  return {
    accessToken,
    refreshToken: text(data?.refreshToken),
    accountId: text(data?.accountId) ?? chatGptAccountId(accessToken),
    displayName: text(data?.displayName) ?? "ChatGPT account",
    quota: (data?.quota ?? null) as AccountQuota | null,
    ...(number(data?.expiresAtMs) !== null ? { expiresAtMs: number(data?.expiresAtMs)! } : {}),
    ...(text(data?.refreshError) ? { refreshError: text(data?.refreshError)! } : {}),
    ...(number(data?.refreshRetryAtMs) !== null
      ? { refreshRetryAtMs: number(data?.refreshRetryAtMs)! }
      : {}),
  };
}

export function tokenExpiresAt(data: AccountData): number | null {
  const exp = number(decodeJwtPayload(data.accessToken)?.exp);
  return data.expiresAtMs ?? (exp !== null ? exp * 1000 : null);
}

export function accountHeaders(data: AccountData): Record<string, string> {
  const headers: Record<string, string> = {
    accept: "application/json",
    originator: "codex_cli_rs",
    authorization: `Bearer ${data.accessToken}`,
  };
  const accountId = data.accountId ?? chatGptAccountId(data.accessToken);
  if (accountId) headers["ChatGPT-Account-Id"] = accountId;
  return headers;
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value));
}

function resetAtMs(window: Record<string, unknown>, nowMs: number): number | null {
  const resetAt = timestampMs(window.reset_at ?? window.resetAt);
  if (resetAt !== null) return resetAt;
  const afterSeconds = number(window.reset_after_seconds ?? window.resetAfterSeconds);
  if (afterSeconds === null) return null;
  const timestamp = new Date(nowMs + afterSeconds * 1000).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}

function quotaWindow(window: Record<string, unknown>, nowMs: number): QuotaWindow {
  const used = number(window.used_percent ?? window.usedPercent);
  const remaining = used === null
    ? number(window.remaining_percent ?? window.remainingPercent)
    : clampPercent(100 - used);
  return {
    usedPercent: used === null
      ? (remaining === null ? null : clampPercent(100 - remaining))
      : clampPercent(used),
    remainingPercent: remaining === null ? null : clampPercent(remaining),
    resetAtMs: resetAtMs(window, nowMs),
  };
}

function planLabel(value: unknown): string | null {
  const plan = text(value);
  if (!plan) return null;
  const labels: Record<string, string> = {
    plus: "ChatGPT Plus",
    pro: "ChatGPT Pro",
    team: "ChatGPT Team",
    business: "ChatGPT Business",
    enterprise: "ChatGPT Enterprise",
    free: "ChatGPT Free",
    go: "ChatGPT Go",
  };
  return labels[plan.toLowerCase()] ?? plan;
}

export function parseCodexUsage(body: unknown, nowMs = Date.now()): AccountQuota {
  const root = object(body) ?? {};
  const rateLimit = object(root.rate_limit ?? root.rateLimit) ?? root;
  const primary = object(rateLimit.primary_window ?? rateLimit.primaryWindow);
  const secondary = object(rateLimit.secondary_window ?? rateLimit.secondaryWindow);
  let weekly: QuotaWindow | null = null;
  let fiveHour: QuotaWindow | null = null;
  const otherWindows: (QuotaWindow & { seconds: number })[] = [];
  for (const raw of [primary, secondary]) {
    if (!raw) continue;
    const window = quotaWindow(raw, nowMs);
    const duration = number(raw.limit_window_seconds ?? raw.limitWindowSeconds);
    // Only infer the window from its position when the response omits the duration.
    const inferred = raw === primary && secondary ? FIVE_HOURS_SECONDS : WEEK_SECONDS;
    const seconds = duration !== null && Number.isSafeInteger(duration) && duration > 0
      ? duration
      : inferred;
    if (seconds === WEEK_SECONDS && !weekly) weekly = window;
    else if (seconds === FIVE_HOURS_SECONDS && !fiveHour) fiveHour = window;
    else otherWindows.push({ ...window, seconds });
  }
  const explicitLimit = typeof rateLimit.allowed === "boolean"
    ? !rateLimit.allowed
    : rateLimit.limit_reached ?? rateLimit.limitReached;
  const resetCredits = object(root.rate_limit_reset_credits ?? root.rateLimitResetCredits);
  const resetCreditsAvailable = number(
    resetCredits?.available_count ?? resetCredits?.availableCount,
  );
  return {
    planLabel: planLabel(root.plan_type ?? root.planType),
    weekly,
    fiveHour,
    ...(otherWindows.length ? { otherWindows } : {}),
    resetCreditsAvailable: resetCreditsAvailable === null
      ? null
      : Math.max(0, Math.floor(resetCreditsAvailable)),
    limitReached: typeof explicitLimit === "boolean"
      ? explicitLimit
      : [weekly, fiveHour, ...otherWindows].some((window) => window?.remainingPercent === 0),
    updatedAtMs: nowMs,
  };
}

export function quotaCoolingUntil(quota: AccountQuota, nowMs = Date.now()): number | null {
  if (!quota.limitReached) return null;
  // An expired window must not restart a new cooldown every time it is read.
  const unknownReset = quota.updatedAtMs + FIVE_HOURS_MS;
  const windows = [quota.weekly, quota.fiveHour, ...(quota.otherWindows ?? [])]
    .filter((window): window is QuotaWindow => window !== null);
  // A single window can explicitly deny access before its percentage reaches zero.
  const resets = windows
    .filter((window) => windows.length === 1 || window.remainingPercent === 0)
    .map((window) => window.resetAtMs ?? unknownReset);
  const until = resets.length ? Math.max(...resets) : unknownReset;
  return until > nowMs ? until : null;
}

export function quotaState(quota: AccountQuota | null, nowMs = Date.now()): ResourceState {
  if (!quota) return { status: "ready" };
  const coolingUntil = quotaCoolingUntil(quota, nowMs);
  return coolingUntil === null
    ? { status: "ready" }
    : { status: "cooling", retryAtMs: coolingUntil, message: "ChatGPT quota is exhausted" };
}

/** 从上游错误文本中提取重置时间;拿不到时回退 5 小时。 */
function resetFromError(error: string, nowMs: number): number {
  const resetAt = error.match(/["']?reset_at["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)/i)?.[1];
  const resetAfter = error.match(/["']?reset_after_seconds["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)/i)
    ?.[1];
  const absolute = timestampMs(resetAt);
  if (absolute !== null && absolute > nowMs) return absolute;
  const relative = resetAtMs({ resetAfterSeconds: resetAfter }, nowMs);
  return relative !== null && relative > nowMs ? relative : nowMs + FIVE_HOURS_MS;
}

/** 额度耗尽时的资源补丁:标记 5 小时窗口耗尽并按重置时间进入冷却。 */
export function quotaExhaustedPatch(
  data: AccountData,
  error: string,
  nowMs = Date.now(),
): ResourcePatch {
  const quota: AccountQuota = {
    ...data.quota,
    planLabel: data.quota?.planLabel ?? null,
    weekly: data.quota?.weekly ?? null,
    fiveHour: {
      usedPercent: 100,
      remainingPercent: 0,
      resetAtMs: resetFromError(error, nowMs),
    },
    resetCreditsAvailable: data.quota?.resetCreditsAvailable ?? null,
    limitReached: true,
    updatedAtMs: nowMs,
  };
  return {
    privateData: { ...data, quota } as unknown as JsonValue,
    state: quotaState(quota, nowMs),
  };
}

type ParsedResetCredit = {
  card: ResourceActionCard;
  expiryPresent: boolean;
  expiresAtMs: number | null;
};

type ResetCredits = {
  cards: ResourceActionCard[];
  parsedCards: ParsedResetCredit[];
  availableCount: number;
  observedAtMs: number;
};

async function fetchResetCredits(
  data: AccountData,
  context: PluginContext,
): Promise<ResetCredits> {
  const accountId = data.accountId ?? chatGptAccountId(data.accessToken);
  if (!accountId) throw new Error("ChatGPT account is missing its account ID");
  const response = await context.network.fetch(RESET_CREDITS_URL, {
    method: "GET",
    headers: accountHeaders(data),
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(
      `Codex reset card lookup failed (HTTP ${response.status}): ${response.body}`,
    );
  }
  let body: unknown;
  try {
    body = JSON.parse(response.body);
  } catch {
    throw new Error("Codex reset card lookup returned invalid JSON");
  }
  const root = object(body) ?? {};
  const rawCredits = Array.isArray(root.credits) ? root.credits : [];
  const parsedCards = rawCredits.flatMap((value, index): ParsedResetCredit[] => {
    const credit = object(value);
    const id = text(credit?.id);
    if (!id) return [];
    const resetType = text(credit?.reset_type ?? credit?.resetType);
    const grantedAt = timestampMs(credit?.granted_at ?? credit?.grantedAt);
    const expiryValue = credit?.expires_at ?? credit?.expiresAt;
    const expiryPresent = credit !== null &&
      (Object.hasOwn(credit, "expires_at") || Object.hasOwn(credit, "expiresAt"));
    const expiresAtMs = expiryPresent ? timestampMs(expiryValue) : null;
    const card: ResourceActionCard = {
      id,
      title: text(credit?.title) ?? resetType ?? `Codex reset card ${index + 1}`,
      ...(text(credit?.status) ? { status: text(credit?.status)! } : {}),
      ...(expiresAtMs !== null ? { expiresAtMs } : {}),
      ...(grantedAt !== null ? { grantedAtMs: grantedAt } : {}),
      fields: resetType
        ? [{
          id: "reset-type",
          label: { "en-US": "Reset type", "zh-CN": "重置类型" },
          value: resetType,
        }]
        : [],
    };
    return [{ card, expiryPresent, expiresAtMs }];
  });
  const cards = parsedCards.map(({ card }) => card);
  const availableCount = number(root.available_count ?? root.availableCount);
  return {
    cards,
    parsedCards,
    availableCount: availableCount === null
      ? cards.filter((card) => card.status === "available").length
      : Math.max(0, Math.floor(availableCount)),
    // A service clock ahead of the host can already rule out a stale card.
    // This is only a preflight check; /consume must confirm the final outcome.
    observedAtMs: Math.max(Date.now(), responseDateMs(response.headers) ?? -Infinity),
  };
}

function responseDateMs(headers: Record<string, string>): number | null {
  const value = headers.date ?? headers.Date;
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function timestampMs(value: unknown): number | null {
  const numeric = number(value);
  if (numeric !== null) {
    const milliseconds = numeric > 10_000_000_000 ? numeric : numeric * 1000;
    const timestamp = new Date(milliseconds).getTime();
    return Number.isFinite(timestamp) ? timestamp : null;
  }
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function actionDescription(availableCount: number): ResourceActionResult["description"] {
  return {
    "en-US": `${availableCount} reset card${availableCount === 1 ? "" : "s"} available`,
    "zh-CN": `可用重置卡 ${availableCount} 张`,
  };
}

async function listResetCards(
  resource: ResourceSnapshot,
  _input: JsonValue,
  context: PluginContext,
): Promise<ResourceActionResult> {
  const result = await fetchResetCredits(accountData(resource), context);
  return {
    title: { "en-US": "Codex reset cards", "zh-CN": "Codex 重置卡" },
    description: actionDescription(result.availableCount),
    cards: result.cards,
  };
}

async function consumeResetCard(
  resource: ResourceSnapshot,
  input: JsonValue,
  context: PluginContext,
): Promise<ResourceActionResult> {
  const inputObject = object(input);
  const creditId = text(inputObject?.creditId ?? inputObject?.cardId);
  if (!creditId) throw new Error("A reset card ID is required");

  const data = accountData(resource);
  const available = await fetchResetCredits(data, context);
  const selected = available.parsedCards.find(({ card }) =>
    card.id === creditId && card.status === "available"
  );
  if (
    !selected || (selected.expiryPresent &&
      (selected.expiresAtMs === null || selected.expiresAtMs <= available.observedAtMs))
  ) {
    throw new Error("The selected reset card is not available");
  }

  const response = await context.network.fetch(RESET_CREDITS_CONSUME_URL, {
    method: "POST",
    headers: { ...accountHeaders(data), "content-type": "application/json" },
    body: JSON.stringify({ credit_id: creditId, redeem_request_id: crypto.randomUUID() }),
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(
      `Codex reset card consumption failed (HTTP ${response.status}): ${response.body}`,
    );
  }
  let consumeResult: unknown;
  try {
    consumeResult = JSON.parse(response.body);
  } catch {
    throw new Error("Codex reset card consumption returned invalid JSON");
  }
  if (object(consumeResult)?.code !== "reset") {
    throw new Error("Codex reset card consumption did not confirm a quota reset");
  }

  const refresh = await refreshUsage(resource, context);
  if (refresh.status === "auth-error") throw new Error(refresh.message);
  const patch = refresh.patch;
  const refreshedResource: ResourceSnapshot = {
    ...resource,
    ...(patch.privateData ? { privateData: patch.privateData } : {}),
  };
  const refreshed = await fetchResetCredits(accountData(refreshedResource), context);
  return {
    title: { "en-US": "Codex reset card used", "zh-CN": "Codex 重置卡已使用" },
    description: actionDescription(refreshed.availableCount),
    cards: refreshed.cards,
    patch: withCardExpiry(refreshedResource, patch, refreshed),
  };
}

export const listResetCardsAction: ResourceAction = {
  id: LIST_RESET_CARDS_ACTION_ID,
  displayName: { "en-US": "View reset cards", "zh-CN": "查看重置卡" },
  description: {
    "en-US": "List available Codex reset cards.",
    "zh-CN": "查看当前账号的 Codex 重置卡。",
  },
  target: "resource",
  run: listResetCards,
};

export const consumeResetCardAction: ResourceAction = {
  id: CONSUME_RESET_CARD_ACTION_ID,
  displayName: { "en-US": "Use reset card", "zh-CN": "使用重置卡" },
  description: {
    "en-US": "Redeem one available Codex reset card.",
    "zh-CN": "消耗一张可用的 Codex 重置卡。",
  },
  target: "card",
  destructive: true,
  run: consumeResetCard,
};

function windowDuration(seconds: number): string {
  if (seconds % 3600 === 0) return `${seconds / 3600} h`;
  if (seconds % 60 === 0) return `${seconds / 60} min`;
  return `${seconds} s`;
}

export function presentAccount(resource: ResourceSnapshot): ResourceView {
  const data = accountData(resource);
  const metrics: ResourceMetric[] = [];
  const weekly = data.quota?.weekly;
  if (weekly && weekly.remainingPercent !== null) {
    metrics.push({
      id: "weekly",
      label: { "en-US": "Weekly quota", "zh-CN": "周额度" },
      unit: "percent",
      value: weekly.remainingPercent,
      ...(weekly.resetAtMs !== null ? { resetAtMs: weekly.resetAtMs } : {}),
    });
  }
  const fiveHour = data.quota?.fiveHour;
  if (fiveHour && fiveHour.remainingPercent !== null) {
    metrics.push({
      id: "five-hour",
      label: { "en-US": "5-hour window", "zh-CN": "5 小时窗口" },
      unit: "percent",
      value: fiveHour.remainingPercent,
      ...(fiveHour.resetAtMs !== null ? { resetAtMs: fiveHour.resetAtMs } : {}),
    });
  }
  for (const [index, window] of (data.quota?.otherWindows ?? []).entries()) {
    if (window.remainingPercent === null) continue;
    const { seconds } = window;
    const duration = windowDuration(seconds);
    metrics.push({
      id: `window-${seconds}-${index}`,
      label: { "en-US": `${duration} window`, "zh-CN": `${duration} 窗口` },
      unit: "percent",
      value: window.remainingPercent,
      ...(window.resetAtMs !== null ? { resetAtMs: window.resetAtMs } : {}),
    });
  }
  const resetCreditsAvailable = data.quota?.resetCreditsAvailable;
  if (resetCreditsAvailable !== null && resetCreditsAvailable !== undefined) {
    metrics.push({
      id: "reset-credits",
      label: { "en-US": "Reset cards", "zh-CN": "重置卡" },
      unit: "count",
      value: resetCreditsAvailable,
      ...(data.quota?.resetCreditsNextExpiryAtMs !== undefined
        ? { nextExpiryAtMs: data.quota.resetCreditsNextExpiryAtMs }
        : {}),
    });
  }
  return {
    // 旧记录可能存的是账号 ID;展示时优先从 token 现算邮箱。
    displayName: jwtDisplayName(data.accessToken) ?? data.displayName,
    ...(data.quota?.planLabel ? { description: data.quota.planLabel } : {}),
    ...(metrics.length > 0 ? { metrics } : {}),
  };
}

export async function refreshAccount(
  resource: ResourceSnapshot,
  context: PluginContext,
): Promise<ResourceRefreshResult> {
  context.signal.throwIfAborted();
  const refresh = await refreshUsage(resource, context);
  context.signal.throwIfAborted();
  if (refresh.status !== "completed") return refresh;
  const refreshedResource = { ...resource, privateData: refresh.patch.privateData! };
  try {
    const credits = await fetchResetCredits(accountData(refreshedResource), context);
    context.signal.throwIfAborted();
    return {
      status: "completed",
      patch: withCardExpiry(refreshedResource, refresh.patch, credits),
    };
  } catch {
    context.signal.throwIfAborted();
    // Optional card details must not discard a successful usage refresh.
    return refresh;
  }
}

function withCardExpiry(
  resource: ResourceSnapshot,
  patch: ResourcePatch,
  credits: ResetCredits,
): ResourcePatch {
  const data = accountData(resource);
  const dates = credits.parsedCards.flatMap(({ card, expiresAtMs }) =>
    card.status === "available" && expiresAtMs !== null && expiresAtMs > credits.observedAtMs
      ? [expiresAtMs]
      : []
  );
  if (dates.length === 0) return patch;
  const nextExpiryAtMs = dates.reduce((earliest, value) => Math.min(earliest, value));
  return {
    ...patch,
    privateData: {
      ...data,
      quota: { ...data.quota, resetCreditsNextExpiryAtMs: nextExpiryAtMs },
    } as unknown as JsonValue,
  };
}

async function refreshUsage(
  resource: ResourceSnapshot,
  context: PluginContext,
): Promise<ResourceRefreshResult> {
  const data = accountData(resource);
  const response = await context.network.fetch(USAGE_URL, {
    method: "GET",
    headers: accountHeaders(data),
  });
  if (response.status < 200 || response.status >= 300) {
    if (response.status === 401) {
      return {
        status: "auth-error",
        message: "ChatGPT usage request rejected the access token",
      };
    }
    throw new Error(`Codex usage lookup failed (HTTP ${response.status}): ${response.body}`);
  }
  let body: unknown;
  try {
    body = JSON.parse(response.body);
  } catch {
    throw new Error("Codex usage lookup returned invalid JSON");
  }
  const quota = parseCodexUsage(body);
  return {
    status: "completed",
    patch: {
      privateData: { ...data, quota } as unknown as JsonValue,
      state: quotaState(quota),
    },
  };
}

function firstText(source: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = text(source[key]);
    if (value) return value;
  }
  return null;
}

function jwtDisplayName(token: string | null): string | null {
  if (!token) return null;
  const payload = decodeJwtPayload(token);
  return claim(payload, "email") ?? profileEmail(payload) ??
    claim(payload, "preferred_username") ?? claim(payload, "name");
}

function collectCredentials(value: unknown, output: CredentialCandidate[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectCredentials(item, output);
    return;
  }
  const item = object(value);
  if (!item || item.disabled === true) return;
  for (const key of ["accounts", "credentials", "items"]) {
    if (Array.isArray(item[key])) {
      collectCredentials(item[key], output);
      return;
    }
  }
  const tokens = object(item.tokens) ?? item;
  const accessToken = firstText(tokens, ["access_token", "accessToken", "token", "key"]) ??
    firstText(item, ["access_token", "accessToken", "token", "key", "OPENAI_API_KEY"]);
  if (!accessToken) return;
  const refreshToken = firstText(tokens, ["refresh_token", "refreshToken"]) ??
    firstText(item, ["refresh_token", "refreshToken"]);
  const accountId = firstText(tokens, ["account_id", "accountId", "chatgpt_account_id"]) ??
    firstText(item, ["account_id", "accountId", "chatgpt_account_id"]);
  const idToken = firstText(tokens, ["id_token", "idToken"]) ??
    firstText(item, ["id_token", "idToken"]);
  const displayName = firstText(item, ["email", "display_name", "displayName", "name"]) ??
    firstText(tokens, ["email", "display_name", "displayName", "name"]) ??
    jwtDisplayName(idToken);
  output.push({ accessToken, refreshToken, ...(accountId ? { accountId } : {}), displayName });
}

export function parseCredentialFiles(files: ResourceImportFile[]): {
  credentials: CredentialCandidate[];
  warnings: string[];
} {
  const credentials: CredentialCandidate[] = [];
  const warnings: string[] = [];
  for (const file of files) {
    let content: unknown;
    try {
      content = JSON.parse(file.content);
    } catch {
      warnings.push(`${file.name}: not valid JSON`);
      continue;
    }
    const found: CredentialCandidate[] = [];
    collectCredentials(content, found);
    if (found.length === 0) {
      warnings.push(`${file.name}: no ChatGPT access token found`);
      continue;
    }
    credentials.push(...found);
  }
  return { credentials, warnings };
}

export const credentialImport: ResourceImportSupport = {
  displayName: {
    "en-US": "Import Codex credentials",
    "zh-CN": "导入 Codex 凭证",
  },
  description: {
    "en-US": "Import one or more Codex JSON credential files.",
    "zh-CN": "导入一个或多个 Codex JSON 凭证文件。",
  },
  accept: [".json"],
  multiple: true,
  parse: async (files: ResourceImportFile[]): Promise<ResourceImportResult> => {
    const { credentials, warnings } = parseCredentialFiles(files);
    if (credentials.length === 0) {
      throw new Error(warnings.join("; ") || "credential JSON does not contain an access token");
    }
    return {
      resources: await Promise.all(credentials.map(credentialDraft)),
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  },
};
