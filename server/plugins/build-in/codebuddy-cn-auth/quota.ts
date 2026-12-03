import type { JsonValue, PluginContext } from "cursor-byok:plugin";
import type { ResourcePatch, ResourceState } from "cursor-byok:resource";
import type { AccountData, AccountQuota, QuotaWindow } from "./types.ts";
import { firstText, number, object, parseTimestamp, text } from "./parsing.ts";
import { QUOTA_PATH } from "./constants.ts";
import {
  accountHeaders,
  billingUrl,
  CodeBuddyHttpError,
  isAuthError,
  isBusinessError,
} from "./http.ts";
function quotaRequestError(status: number, body: unknown): CodeBuddyHttpError {
  const root = object(body) ?? {};
  const message = text(
    root.message ?? root.msg ?? object(root.data)?.message ?? object(root.data)?.msg,
  );
  const code = number(root.code ?? object(root.data)?.code);
  return new CodeBuddyHttpError(status, message ?? (code === null ? null : `code ${code}`));
}

const HOUR_MS = 60 * 60 * 1000;
const TWO_DAYS_MS = 2 * 24 * HOUR_MS;

type Capacity = { total: number; used: number; remaining: number };

function firstNumber(source: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const value = number(source[key]);
    if (value !== null) return value;
  }
  return null;
}

function accountsFromResponse(body: unknown): Record<string, unknown>[] {
  const root = object(body) ?? {};
  const data = object(root.data) ?? root;
  const response = object(data.Response) ?? data;
  const responseData = object(response.Data) ?? response;
  const values = responseData.Accounts ?? responseData.accounts;
  if (!Array.isArray(values)) return [];
  return values
    .map((value) => object(value))
    .filter((value): value is Record<string, unknown> => value !== null);
}

function capacityFor(
  source: Record<string, unknown>,
  prefix: "CycleCapacity" | "Capacity",
): Capacity | null {
  const total = firstNumber(source, [
    `${prefix}SizePrecise`,
    `${prefix}Size`,
    `${prefix}Total`,
    `${prefix}TotalCapacity`,
    `${prefix}CapacityTotal`,
    `${prefix}Limit`,
    `${prefix}Quota`,
    prefix,
  ]);
  const used = firstNumber(source, [
    `${prefix}UsedPrecise`,
    `${prefix}Used`,
    `${prefix}Consumed`,
    `${prefix}Usage`,
  ]);
  const remaining = firstNumber(source, [
    `${prefix}RemainPrecise`,
    `${prefix}Remain`,
    `${prefix}RemainingPrecise`,
    `${prefix}Remaining`,
    `${prefix}Available`,
    `${prefix}Balance`,
    `${prefix}Left`,
  ]);
  const nested = object(source[prefix]);
  const nestedTotal = nested
    ? firstNumber(nested, [
      "SizePrecise",
      "sizePrecise",
      "Size",
      "size",
      "Total",
      "total",
      "Capacity",
      "capacity",
    ])
    : null;
  const nestedUsed = nested
    ? firstNumber(nested, [
      "UsedPrecise",
      "usedPrecise",
      "Used",
      "used",
      "Consumed",
      "consumed",
      "Usage",
      "usage",
    ])
    : null;
  const nestedRemaining = nested
    ? firstNumber(nested, [
      "RemainPrecise",
      "remainPrecise",
      "Remain",
      "remain",
      "RemainingPrecise",
      "remainingPrecise",
      "Remaining",
      "remaining",
      "Available",
      "available",
    ])
    : null;
  if (
    total === null && used === null && remaining === null &&
    nestedTotal === null && nestedUsed === null && nestedRemaining === null
  ) return null;
  const effectiveTotal = total ?? nestedTotal ??
    Math.max(used ?? nestedUsed ?? 0, remaining ?? nestedRemaining ?? 0);
  const effectiveUsed = used ?? nestedUsed ??
    Math.max(0, effectiveTotal - (remaining ?? nestedRemaining ?? effectiveTotal));
  const effectiveRemaining = remaining ?? nestedRemaining ??
    Math.max(0, effectiveTotal - effectiveUsed);
  return {
    total: Math.max(0, effectiveTotal),
    used: Math.max(0, effectiveUsed),
    remaining: Math.max(0, effectiveRemaining),
  };
}

function summaryCapacity(value: unknown): Capacity | null {
  const source = object(value);
  if (!source) return null;
  return capacityFor(source, "Capacity");
}

function recurringAccount(account: Record<string, unknown>): boolean {
  const deductionEnd = parseTimestamp(
    account.DeductionEndTime ?? account.deductionEndTime ?? account.deduction_end_time,
  );
  const cycleEnd = parseTimestamp(
    account.CycleEndTime ?? account.cycleEndTime ?? account.cycle_end_time,
  );
  return deductionEnd !== null && cycleEnd !== null && deductionEnd - cycleEnd > TWO_DAYS_MS;
}

/** A grant is dead once ExpiredTime passed; its credits cannot be spent. */
function expiredAccount(account: Record<string, unknown>, nowMs: number): boolean {
  const expired = parseTimestamp(
    account.ExpiredTime ?? account.expiredTime ?? account.expired_time ??
      account.ExpireTime ?? account.ExpireAt ?? account.ValidUntil,
  );
  return expired !== null && expired <= nowMs;
}

function planFor(source: Record<string, unknown>): string | null {
  return firstText(source, [
    "PackageName",
    "packageName",
    "SubProductName",
    "subProductName",
    "PlanName",
    "planName",
    "Plan",
    "plan",
  ]);
}

function toWindow(name: string, capacity: Capacity, resetAtMs: number | null): QuotaWindow {
  return {
    name,
    total: capacity.total,
    used: capacity.used,
    remaining: capacity.remaining,
    remainingPercent: capacity.total > 0
      ? Math.max(0, Math.min(100, (capacity.remaining / capacity.total) * 100))
      : null,
    resetAtMs,
  };
}

export function parseCodeBuddyQuota(body: unknown, nowMs = Date.now()): AccountQuota {
  const root = object(body) ?? {};
  const data = object(root.data) ?? root;
  const response = object(data.Response) ?? data;
  const responseData = object(response.Data) ?? response;
  const accounts = accountsFromResponse(body);
  let plan: string | null = null;
  let subscription: QuotaWindow | null = null;
  const grants: QuotaWindow[] = [];
  const resets: number[] = [];

  for (const account of accounts) {
    plan ??= planFor(account);
    if (expiredAccount(account, nowMs)) continue;
    // CycleCapacity* is what is spendable until the cycle resets; Capacity* is
    // the lifetime pool and can stay untouched while the cycle is already spent.
    const capacity = capacityFor(account, "CycleCapacity") ?? capacityFor(account, "Capacity");
    if (!capacity) continue;
    const cycleEnd = parseTimestamp(
      account.CycleEndTime ?? account.cycleEndTime ?? account.cycle_end_time,
    );
    if (cycleEnd !== null) resets.push(cycleEnd);
    const window = toWindow(planFor(account) ?? plan ?? "CodeBuddy", capacity, cycleEnd);
    if (recurringAccount(account) && subscription === null) {
      subscription = window;
    } else {
      grants.push(window);
    }
  }

  if (accounts.length === 0) {
    const summary = summaryCapacity(
      responseData.ResourceSummary ?? responseData.resourceSummary ?? data.ResourceSummary,
    );
    if (summary) subscription = toWindow(plan ?? "CodeBuddy", summary, null);
  }
  plan ??= planFor(responseData);

  const windows = [...(subscription ? [subscription] : []), ...grants];
  const total = windows.reduce((sum, window) => sum + window.total, 0);
  const used = windows.reduce((sum, window) => sum + window.used, 0);
  const remaining = windows.reduce((sum, window) => sum + window.remaining, 0);
  return {
    plan,
    subscription,
    grants,
    total,
    used,
    remaining,
    resetAtMs: resets.length > 0 ? Math.min(...resets) : null,
    updatedAtMs: nowMs,
  };
}

export function quotaState(quota: AccountQuota | null, nowMs = Date.now()): ResourceState {
  const exhausted = quota !== null && quota.total > 0 && quota.remaining <= 0;
  if (!exhausted) return { status: "ready" };
  const resetAtMs = quota.resetAtMs;
  if (resetAtMs !== null && resetAtMs <= nowMs) return { status: "ready" };
  return {
    status: "cooling",
    retryAtMs: resetAtMs ?? nowMs + HOUR_MS,
    message: "CodeBuddy credits are exhausted",
  };
}

function retryAfterMs(message: string, nowMs: number): number | null {
  const match = message.match(/retry(?:_after|\s+after)?\s*[:=]?\s*(\d+)/i);
  if (!match?.[1]) return null;
  const parsed = Number(match[1]);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed > 10_000_000 ? parsed - nowMs : parsed * 1000;
}

export function quotaExhaustedPatch(
  data: AccountData,
  error = "",
  nowMs = Date.now(),
): ResourcePatch {
  const old = data.quota;
  const retry = retryAfterMs(error, nowMs);
  const resetAtMs = retry !== null
    ? nowMs + Math.max(1000, retry)
    : old?.resetAtMs ?? nowMs + HOUR_MS;
  const total = old !== null && old.total > 0 ? old.total : 1;
  const quota: AccountQuota = {
    plan: old?.plan ?? null,
    subscription: old?.subscription
      ? {
        ...old.subscription,
        // Each window drains against its own total; using the aggregate here
        // would report used > total and double-count usage.
        used: old.subscription.total,
        remaining: 0,
        remainingPercent: 0,
        resetAtMs,
      }
      : null,
    grants: (old?.grants ?? []).map((grant) => ({
      ...grant,
      used: grant.total,
      remaining: 0,
      remainingPercent: 0,
    })),
    total,
    used: total,
    remaining: 0,
    resetAtMs,
    updatedAtMs: nowMs,
  };
  return {
    privateData: { ...data, quota } as unknown as JsonValue,
    state: quotaState(quota, nowMs),
  };
}

export type QuotaResult = { quota: AccountQuota | null; noPackage: boolean };

export async function fetchQuota(
  data: AccountData,
  context: PluginContext,
  nowMs = Date.now(),
): Promise<QuotaResult> {
  const response = await context.network.fetch(billingUrl(data, QUOTA_PATH), {
    method: "POST",
    headers: accountHeaders(data),
    body: "{}",
  });
  let body: unknown;
  try {
    body = JSON.parse(response.body);
  } catch {
    body = {};
  }
  if (isAuthError(response.status, body)) throw quotaRequestError(401, body);
  if (response.status === 404) return { quota: null, noPackage: true };
  if (response.status < 200 || response.status >= 300 || isBusinessError(body)) {
    const lower = response.body.toLowerCase();
    if (
      lower.includes("no package") || lower.includes("not found") || lower.includes("resource not")
    ) {
      return { quota: null, noPackage: true };
    }
    throw quotaRequestError(response.status, body);
  }
  if (accountsFromResponse(body).length === 0) return { quota: null, noPackage: true };
  return { quota: parseCodeBuddyQuota(body, nowMs), noPackage: false };
}
