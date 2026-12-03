import type { JsonValue, PluginContext } from "cursor-byok:plugin";
import type { ResourceDraft, ResourcePatch, ResourceSnapshot } from "cursor-byok:resource";
import type { AccountData, AccountQuota, CredentialCandidate, LastCheckin } from "./types.ts";
import { firstText, number, object, parseMilliseconds, parseTimestamp, text } from "./parsing.ts";
import { AUTH_REFRESH_URL } from "./constants.ts";
import {
  CodeBuddyHttpError,
  isAuthError,
  isAuthStatus,
  isBusinessError,
  isSupportedCodeBuddyDomain,
  normalizeCodeBuddyDomain,
  refreshHeaders,
  responseError,
} from "./http.ts";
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

function claim(payload: Record<string, unknown> | null, ...keys: string[]): string | null {
  if (!payload) return null;
  for (const key of keys) {
    const value = text(payload[key]);
    if (value) return value;
  }
  return null;
}

async function tokenFingerprint(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(
    new Uint8Array(digest).slice(0, 8),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

export function jwtUid(accessToken: string): string | null {
  return claim(decodeJwtPayload(accessToken), "uid", "user_id", "userId", "sub");
}

export function jwtEmail(accessToken: string): string | null {
  return claim(decodeJwtPayload(accessToken), "email", "preferred_username");
}

export function jwtNickname(accessToken: string): string | null {
  return claim(decodeJwtPayload(accessToken), "nickname", "name", "preferred_username");
}

export function jwtExpiry(accessToken: string): number | null {
  const exp = number(decodeJwtPayload(accessToken)?.exp);
  return exp === null ? null : exp * 1000;
}

export async function accountIdentity(
  accessToken: string,
  fields: Partial<Pick<AccountData, "uid" | "email" | "nickname">> = {},
): Promise<{ key: string; displayName: string }> {
  const payload = decodeJwtPayload(accessToken);
  const uid = fields.uid ?? claim(payload, "uid", "user_id", "userId", "sub");
  const email = fields.email ?? claim(payload, "email", "preferred_username");
  const nickname = fields.nickname ?? claim(payload, "nickname", "name", "preferred_username");
  const identity = uid ?? email ?? await tokenFingerprint(accessToken);
  return {
    key: `codebuddy:${identity}`,
    displayName: email ?? nickname ?? uid ?? "CodeBuddy account",
  };
}

function normalizeCandidate(credential: CredentialCandidate): CredentialCandidate {
  const payload = decodeJwtPayload(credential.accessToken);
  const domain = credential.domain ?? payload?.domain;
  if (!isSupportedCodeBuddyDomain(domain)) {
    throw new Error("CodeBuddy international account is not supported");
  }
  return {
    accessToken: credential.accessToken,
    refreshToken: credential.refreshToken,
    expiresAtMs: parseMilliseconds(credential.expiresAtMs) ?? parseTimestamp(payload?.exp) ??
      jwtExpiry(credential.accessToken),
    refreshExpiresAtMs: parseMilliseconds(credential.refreshExpiresAtMs),
    uid: credential.uid ?? claim(payload, "uid", "user_id", "userId", "sub"),
    email: credential.email ?? claim(payload, "email", "preferred_username"),
    nickname: credential.nickname ?? claim(payload, "nickname", "name", "preferred_username"),
    enterpriseName: credential.enterpriseName,
    enterpriseId: credential.enterpriseId,
    domain: normalizeCodeBuddyDomain(domain),
    quota: credential.quota ?? null,
    lastCheckin: credential.lastCheckin ?? null,
  };
}

export async function credentialDraft(credential: CredentialCandidate): Promise<ResourceDraft> {
  const normalized = normalizeCandidate(credential);
  const identity = await accountIdentity(normalized.accessToken, normalized);
  const data: AccountData = {
    accessToken: normalized.accessToken,
    refreshToken: normalized.refreshToken,
    expiresAtMs: normalized.expiresAtMs,
    refreshExpiresAtMs: normalized.refreshExpiresAtMs,
    uid: normalized.uid,
    email: normalized.email,
    nickname: normalized.nickname,
    enterpriseName: normalized.enterpriseName,
    enterpriseId: normalized.enterpriseId,
    domain: normalized.domain,
    quota: normalized.quota ?? null,
    lastCheckin: normalized.lastCheckin ?? null,
  };
  return { key: identity.key, privateData: data as unknown as JsonValue };
}

export function accountData(resource: ResourceSnapshot): AccountData {
  const data = object(resource.privateData);
  const accessToken = text(data?.accessToken) ?? text(data?.access_token) ?? text(data?.token);
  if (!accessToken) throw new Error("CodeBuddy account resource is missing its access token");
  const payload = decodeJwtPayload(accessToken);
  const quotaValue = data?.quota;
  const quota = quotaValue && object(quotaValue) ? quotaValue as unknown as AccountQuota : null;
  return {
    accessToken,
    refreshToken: text(data?.refreshToken) ?? text(data?.refresh_token),
    expiresAtMs: parseMilliseconds(data?.expiresAtMs) ?? parseTimestamp(data?.expiresAt) ??
      jwtExpiry(accessToken),
    refreshExpiresAtMs: parseMilliseconds(data?.refreshExpiresAtMs) ??
      parseTimestamp(data?.refreshExpiresAt),
    uid: text(data?.uid) ?? text(data?.userId) ?? text(data?.user_id) ??
      claim(payload, "uid", "user_id", "userId", "sub"),
    email: text(data?.email) ?? jwtEmail(accessToken),
    nickname: text(data?.nickname) ?? text(data?.name) ?? jwtNickname(accessToken),
    enterpriseName: text(data?.enterpriseName) ?? text(data?.enterprise_name),
    enterpriseId: text(data?.enterpriseId) ?? text(data?.enterprise_id) ??
      text(data?.entId) ?? text(data?.ent_id),
    domain: normalizeCodeBuddyDomain(data?.domain ?? payload?.domain),
    quota,
    lastCheckin: (data?.lastCheckin ?? null) as LastCheckin | null,
  };
}

export function parseTokenData(
  body: unknown,
  previous?: Partial<AccountData>,
  nowMs = Date.now(),
): {
  accessToken: string;
  refreshToken: string | null;
  expiresAtMs: number | null;
  refreshExpiresAtMs: number | null;
  domain: string | null;
} {
  const root = object(body);
  const data = object(root?.data) ?? root ?? {};
  const accessToken = firstText(data, ["accessToken", "access_token", "token"]);
  if (!accessToken) throw new Error("CodeBuddy token response is missing accessToken");
  const expiresIn = number(data.expiresIn ?? data.expires_in);
  const refreshExpiresIn = number(data.refreshExpiresIn ?? data.refresh_expires_in);
  const explicitExpiry = data.expiresAtMs !== undefined
    ? parseMilliseconds(data.expiresAtMs)
    : parseTimestamp(data.expiresAt ?? data.expireAt);
  const explicitRefreshExpiry = data.refreshExpiresAtMs !== undefined
    ? parseMilliseconds(data.refreshExpiresAtMs)
    : parseTimestamp(data.refreshExpiresAt ?? data.refresh_expires_at);
  return {
    accessToken,
    refreshToken: firstText(data, ["refreshToken", "refresh_token"]) ?? previous?.refreshToken ??
      null,
    expiresAtMs: explicitExpiry ??
      (expiresIn === null ? previous?.expiresAtMs ?? null : nowMs + expiresIn * 1000),
    refreshExpiresAtMs: explicitRefreshExpiry ??
      (refreshExpiresIn === null
        ? previous?.refreshExpiresAtMs ?? null
        : nowMs + refreshExpiresIn * 1000),
    domain: firstText(data, ["domain"]) ?? previous?.domain ?? null,
  };
}

export async function refreshAccountToken(
  data: AccountData,
  context: PluginContext,
  nowMs = Date.now(),
): Promise<AccountData> {
  if (!data.refreshToken) throw new CodeBuddyHttpError(401);
  if (data.refreshExpiresAtMs !== null && data.refreshExpiresAtMs <= nowMs) {
    throw new CodeBuddyHttpError(401);
  }
  const response = await context.network.fetch(AUTH_REFRESH_URL, {
    method: "POST",
    headers: refreshHeaders(data),
    body: "{}",
  });
  let body: unknown;
  try {
    body = JSON.parse(response.body);
  } catch {
    body = {};
  }
  if (
    response.status < 200 || response.status >= 300 || isAuthError(response.status, body) ||
    isBusinessError(body)
  ) {
    throw responseError(isAuthError(response.status, body) ? 401 : response.status, body);
  }
  const token = parseTokenData(body, data, nowMs);
  if (token.domain && !isSupportedCodeBuddyDomain(token.domain)) {
    throw new Error("CodeBuddy international account is not supported");
  }
  return {
    ...data,
    accessToken: token.accessToken,
    refreshToken: token.refreshToken,
    expiresAtMs: token.expiresAtMs,
    refreshExpiresAtMs: token.refreshExpiresAtMs,
    domain: normalizeCodeBuddyDomain(token.domain ?? data.domain),
  };
}

export function isTokenExpired(
  data: AccountData,
  nowMs = Date.now(),
  bufferMs = 5 * 60 * 1000,
): boolean {
  if (data.expiresAtMs !== null && data.expiresAtMs > 0) {
    return data.expiresAtMs <= nowMs + bufferMs;
  }
  const exp = number(decodeJwtPayload(data.accessToken)?.exp);
  return exp !== null && exp * 1000 <= nowMs + bufferMs;
}

/** The host commits this patch before any quota, catalog, action or model request. */
export async function prepareAccount(
  resource: ResourceSnapshot,
  rejected: ResourceSnapshot | null,
  context: PluginContext,
): Promise<ResourcePatch | null> {
  const data = accountData(resource);
  const forced = rejected !== null && accountData(rejected).accessToken === data.accessToken;
  if (!forced && !isTokenExpired(data)) return null;
  try {
    const fresh = await refreshAccountToken(data, context);
    return {
      privateData: fresh as unknown as JsonValue,
      state: resource.state.status === "invalid" ? { status: "ready" } : resource.state,
    };
  } catch (error) {
    if (error instanceof CodeBuddyHttpError && isAuthStatus(error.status)) {
      return {
        state: { status: "invalid", message: "CodeBuddy authorization expired; sign in again" },
      };
    }
    throw error;
  }
}
