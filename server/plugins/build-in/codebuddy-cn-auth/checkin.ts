import type { JsonValue, NetworkResponse, PluginContext } from "cursor-byok:plugin";
import type {
  ResourceAction,
  ResourceActionCard,
  ResourceActionOutcome,
  ResourcePatch,
  ResourceSnapshot,
} from "cursor-byok:resource";
import type { AccountData, AccountQuota, LastCheckin } from "./types.ts";
import { accountData } from "./credentials.ts";
import { accountHeaders, billingUrl, isAuthError, isBusinessError } from "./http.ts";
import { fetchQuota, quotaState } from "./quota.ts";
import { CHECKIN_PATH, CHECKIN_STATUS_FALLBACK_PATH, CHECKIN_STATUS_PATH } from "./constants.ts";
import { number, object, text } from "./parsing.ts";

function nestedObject(value: unknown): Record<string, unknown> {
  const root = object(value) ?? {};
  const data = object(root.data) ?? root;
  return object(data.Response) ?? object(data.Result) ?? object(data.data) ?? data;
}

function parseResponse(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return {};
  }
}

export interface CheckinStatus {
  already: boolean;
  date: string | null;
  reward: number | null;
  balance: number | null;
  message: string | null;
}

export function parseCheckinStatus(body: unknown, nowMs = Date.now()): CheckinStatus {
  const data = nestedObject(body);
  const status = text(data.status);
  const already = data.today_checked_in === true || data.todayCheckedIn === true ||
    data.checked_in === true || data.checkedIn === true || data.isCheckedIn === true ||
    status === "already" || status === "已签到" || status === "repeat";
  return {
    already,
    date: text(data.date) ?? text(data.checkinDate) ?? new Date(nowMs).toISOString().slice(0, 10),
    reward: number(data.reward ?? data.rewardAmount ?? data.rewardCredits),
    balance: number(data.balance ?? data.remaining ?? data.remain),
    message: text(data.message ?? data.msg),
  };
}

export function parseCheckinResult(body: unknown, nowMs = Date.now()): CheckinStatus {
  const status = parseCheckinStatus(body, nowMs);
  const data = nestedObject(body);
  const code = number(object(body)?.code);
  const message = status.message ?? text(data.message ?? data.msg) ?? "Daily check-in completed";
  if (code !== null && code !== 0 && code !== 200) {
    const lower = message.toLowerCase();
    if (lower.includes("repeat") || lower.includes("already") || message.includes("已签到")) {
      return { ...status, already: true, message: "Already checked in" };
    }
  }
  return { ...status, message };
}

function responseMessage(body: unknown, fallback: string): string {
  const root = object(body) ?? {};
  const data = nestedObject(body);
  return text(root.message ?? root.msg ?? data.message ?? data.msg) ?? fallback;
}

function checkinSubmissionResult(
  result: { response: NetworkResponse; body: unknown },
): CheckinStatus {
  if (result.response.status < 200 || result.response.status >= 300) {
    throw new Error(`CodeBuddy check-in failed (HTTP ${result.response.status})`);
  }
  const status = parseCheckinResult(result.body);
  const code = number(object(result.body)?.code);
  const envelopeFailed = code !== null && code !== 0 && code !== 200;
  // A 2xx with only an OK envelope is not proof of a completed check-in; the
  // body has to carry a signal we can act on.
  const explicitSuccess = !envelopeFailed &&
    (status.already || status.reward !== null || status.balance !== null);
  if (!explicitSuccess) {
    throw new Error(responseMessage(result.body, "CodeBuddy check-in response was not recognized"));
  }
  return status;
}

function checkinPatch(
  data: AccountData,
  status: CheckinStatus,
  quota: AccountQuota | null,
): ResourcePatch {
  const lastCheckin: LastCheckin = {
    date: status.date,
    status: status.already ? "already" : "success",
    reward: status.reward,
    balance: status.balance,
    message: status.message,
  };
  return {
    privateData: { ...data, lastCheckin, quota: quota ?? data.quota } as unknown as JsonValue,
    state: quotaState(quota ?? data.quota),
  };
}

function checkinCard(status: CheckinStatus): ResourceActionCard[] {
  const fields = [];
  if (status.reward !== null) {
    fields.push({
      id: "reward",
      label: { "en-US": "Reward", "zh-CN": "奖励" },
      value: String(status.reward),
    });
  }
  if (status.balance !== null) {
    fields.push({
      id: "balance",
      label: { "en-US": "Balance", "zh-CN": "余额" },
      value: String(status.balance),
    });
  }
  return [{
    id: "daily-checkin",
    title: { "en-US": "CodeBuddy daily check-in", "zh-CN": "CodeBuddy 每日签到" },
    status: status.already
      ? { "en-US": "Already checked in", "zh-CN": "已签到" }
      : { "en-US": "Checked in", "zh-CN": "签到成功" },
    ...(fields.length > 0 ? { fields } : {}),
  }];
}

async function fetchCheckinStatus(
  data: AccountData,
  context: PluginContext,
  initialPath = CHECKIN_STATUS_PATH,
): Promise<{ response: NetworkResponse; body: unknown; path: string }> {
  let path = initialPath;
  let response = await context.network.fetch(billingUrl(data, path), {
    method: "POST",
    headers: accountHeaders(data),
    body: "{}",
  });
  if (response.status === 404 && path === CHECKIN_STATUS_PATH) {
    path = CHECKIN_STATUS_FALLBACK_PATH;
    response = await context.network.fetch(billingUrl(data, path), {
      method: "POST",
      headers: accountHeaders(data),
      body: "{}",
    });
  }
  return { response, body: parseResponse(response.body), path };
}

async function fetchDailyCheckin(
  data: AccountData,
  context: PluginContext,
): Promise<{ response: NetworkResponse; body: unknown }> {
  const response = await context.network.fetch(billingUrl(data, CHECKIN_PATH), {
    method: "POST",
    headers: accountHeaders(data),
    body: "{}",
  });
  return { response, body: parseResponse(response.body) };
}

async function checkin(
  resource: ResourceSnapshot,
  _input: JsonValue,
  context: PluginContext,
): Promise<ResourceActionOutcome> {
  const data = accountData(resource);
  const statusResult = await fetchCheckinStatus(data, context);
  if (isAuthError(statusResult.response.status, statusResult.body)) {
    return { status: "auth-error", message: "CodeBuddy authorization expired" };
  }
  if (
    statusResult.response.status < 200 || statusResult.response.status >= 300 ||
    isBusinessError(statusResult.body)
  ) {
    throw new Error(
      responseMessage(
        statusResult.body,
        `CodeBuddy check-in status failed (HTTP ${statusResult.response.status})`,
      ),
    );
  }
  let status = parseCheckinStatus(statusResult.body);
  if (!status.already) {
    const result = await fetchDailyCheckin(data, context);
    if (isAuthError(result.response.status, result.body)) {
      // The host persists credential rotation then invokes the entire action again,
      // including this status query. A rejected submit is never blindly replayed.
      return { status: "auth-error", message: "CodeBuddy authorization expired" };
    }
    status = checkinSubmissionResult(result);
  }

  let quota = data.quota;
  try {
    const result = await fetchQuota(data, context);
    quota = result.quota ?? quota;
  } catch {
    // Check-in success is still useful when quota is temporarily unavailable.
  }
  return {
    title: status.already
      ? { "en-US": "CodeBuddy already checked in", "zh-CN": "CodeBuddy 今日已签到" }
      : { "en-US": "CodeBuddy checked in", "zh-CN": "CodeBuddy 签到成功" },
    description: status.message ?? undefined,
    cards: checkinCard(status),
    patch: checkinPatch(data, status, quota),
  };
}

export const checkInAction: ResourceAction = {
  id: "check-in",
  displayName: { "en-US": "Daily check-in", "zh-CN": "每日签到" },
  automation: { kind: "daily", defaultEnabled: true, hidden: true },
  run: checkin,
};
