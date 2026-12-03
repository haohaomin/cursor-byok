import type { AccountData } from "./types.ts";
import {
  BASE_URL,
  BILLING_BASE_URL,
  CLIENT_VERSION,
  DEFAULT_DOMAIN,
  USER_AGENT,
} from "./constants.ts";
import { firstText, number, object, text } from "./parsing.ts";
export function isSupportedCodeBuddyDomain(value: unknown): boolean {
  const candidate = text(value);
  return candidate === null || candidate === "copilot.tencent.com" ||
    candidate === "www.codebuddy.cn";
}

export function normalizeCodeBuddyDomain(value: unknown): string {
  return text(value) === "www.codebuddy.cn" ? "www.codebuddy.cn" : DEFAULT_DOMAIN;
}

export function billingUrl(data: AccountData, path: string): string {
  const origin = normalizeCodeBuddyDomain(data.domain) === "www.codebuddy.cn"
    ? BILLING_BASE_URL
    : BASE_URL;
  return `${origin}${path}`;
}

export function accountHeaders(data: AccountData): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json, text/plain, */*",
    "Content-Type": "application/json",
    "X-Requested-With": "XMLHttpRequest",
    Authorization: `Bearer ${data.accessToken}`,
    "X-Domain": normalizeCodeBuddyDomain(data.domain),
    "X-Product": "SaaS",
    "X-IDE-Type": "CLI",
    "X-IDE-Name": "CLI",
    "X-IDE-Version": CLIENT_VERSION,
    "X-Product-Version": CLIENT_VERSION,
    "X-Env-ID": "production",
    "User-Agent": USER_AGENT,
  };
  if (data.uid) headers["X-User-Id"] = data.uid;
  if (data.enterpriseId) {
    headers["X-Enterprise-Id"] = data.enterpriseId;
    headers["X-Tenant-Id"] = data.enterpriseId;
  }
  return headers;
}

export function oauthHeaders(): Record<string, string> {
  return {
    Accept: "application/json",
    "Content-Type": "application/json",
    "X-Requested-With": "XMLHttpRequest",
    "X-No-Authorization": "true",
    "X-No-User-Id": "true",
    "X-No-Enterprise-Id": "true",
    "X-No-Department-Info": "true",
    "X-Domain": DEFAULT_DOMAIN,
    "X-Product": "SaaS",
    "User-Agent": USER_AGENT,
  };
}

export function refreshHeaders(data: AccountData): Record<string, string> {
  const headers = accountHeaders(data);
  headers["X-Refresh-Token"] = data.refreshToken ?? "";
  headers["X-Auth-Refresh-Source"] = "plugin";
  return headers;
}

export function isAuthStatus(status: number): boolean {
  return status === 401 || status === 403;
}

function responseCode(body: unknown): number | null {
  const root = object(body) ?? {};
  const data = object(root.data) ?? root;
  const response = object(data.Response) ?? data;
  const responseData = object(response.Data) ?? response;
  return number(root.code) ?? number(data.code) ?? number(response.code) ??
    number(responseData.code);
}

export function isBusinessError(body: unknown): boolean {
  const code = responseCode(body);
  return code !== null && code !== 0 && code !== 200;
}

export function isAuthError(status: number, body?: unknown): boolean {
  if (isAuthStatus(status)) return true;
  const code = responseCode(body);
  return code === 401 || code === 403;
}

export class CodeBuddyHttpError extends Error {
  constructor(readonly status: number, readonly detail: string | null = null) {
    super(`CodeBuddy request failed (HTTP ${status}${detail ? `: ${detail}` : ""})`);
    this.name = "CodeBuddyHttpError";
  }
}

function errorDetail(body: unknown): string | null {
  const root = object(body) ?? {};
  const data = object(root.data) ?? root;
  const message = firstText(root, ["message", "msg", "error_description"]) ??
    firstText(data, ["message", "msg", "error_description"]);
  const code = responseCode(body);
  return message ?? (code === null ? null : `code ${code}`);
}

export function responseError(status: number, body: unknown): CodeBuddyHttpError {
  return new CodeBuddyHttpError(status, errorDetail(body));
}
