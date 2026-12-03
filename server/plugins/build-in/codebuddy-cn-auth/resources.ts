import type { JsonValue, PluginContext } from "cursor-byok:plugin";
import type {
  ResourceMetric,
  ResourceRefreshResult,
  ResourceSnapshot,
  ResourceView,
} from "cursor-byok:resource";
import { accountData } from "./credentials.ts";
import { CodeBuddyHttpError, isAuthStatus } from "./http.ts";
import { fetchQuota, quotaState } from "./quota.ts";

export async function refreshAccount(
  resource: ResourceSnapshot,
  context: PluginContext,
): Promise<ResourceRefreshResult> {
  const data = accountData(resource);
  try {
    const result = await fetchQuota(data, context);
    const quota = result.noPackage ? data.quota : result.quota;
    return {
      status: "completed",
      patch: {
        privateData: { ...data, quota } as unknown as JsonValue,
        state: quotaState(quota),
      },
    };
  } catch (error) {
    if (error instanceof CodeBuddyHttpError && isAuthStatus(error.status)) {
      return { status: "auth-error", message: error.message };
    }
    throw error;
  }
}

export function presentAccount(resource: ResourceSnapshot): ResourceView {
  const data = accountData(resource);
  const metrics: ResourceMetric[] = [];
  const subscription = data.quota?.subscription;
  if (subscription) {
    metrics.push({
      id: "subscription",
      label: { "en-US": "Fixed credits", "zh-CN": "固定额度" },
      unit: "count",
      value: Math.round(subscription.remaining),
      ...(subscription.resetAtMs !== null ? { resetAtMs: subscription.resetAtMs } : {}),
    });
  }
  // Grants are additive bonus credits; the package name is upstream copy the
  // user never chose, so show the pool size instead.
  const grants = data.quota?.grants ?? [];
  if (grants.length > 0) {
    metrics.push({
      id: "grants",
      label: { "en-US": "Bonus credits", "zh-CN": "赠送额度" },
      unit: "count",
      value: Math.round(grants.reduce((sum, grant) => sum + grant.remaining, 0)),
      ...(grants.some((grant) => grant.resetAtMs !== null)
        ? { resetAtMs: Math.min(...grants.map((grant) => grant.resetAtMs ?? Infinity)) }
        : {}),
    });
  }
  if (data.quota !== null && data.quota.total > 0) {
    metrics.push({
      id: "total",
      label: { "en-US": "Total available", "zh-CN": "总额度" },
      unit: "count",
      value: Math.round(data.quota.remaining),
      ...(data.quota.resetAtMs !== null ? { resetAtMs: data.quota.resetAtMs } : {}),
    });
  }
  if (metrics.length === 0 && data.quota !== null && data.quota.remaining > 0) {
    metrics.push({
      id: "credits",
      label: { "en-US": "Credits", "zh-CN": "可用额度" },
      unit: "count",
      value: data.quota.remaining,
    });
  }
  const descriptions: string[] = [];
  if (data.quota?.plan) descriptions.push(data.quota.plan);
  if (data.lastCheckin?.message) descriptions.push(data.lastCheckin.message);
  return {
    displayName: data.email ?? data.nickname ?? data.uid ?? "CodeBuddy account",
    ...(descriptions.length > 0 ? { description: descriptions.join(" · ") } : {}),
    ...(metrics.length > 0 ? { metrics } : {}),
  };
}
