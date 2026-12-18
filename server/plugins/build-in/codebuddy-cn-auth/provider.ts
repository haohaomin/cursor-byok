import type { ModelSnapshot } from "cursor-byok:model";
import type { PluginContext } from "cursor-byok:plugin";
import type {
  LlmRequest,
  ProviderInvokeInput,
  ProviderOutput,
  ProviderResult,
  ProviderSupport,
} from "cursor-byok:provider";
import { HttpError, type OpenAiChatCall, streamOpenAiChat } from "cursor-byok:protocol/openai-chat";
import { codeBuddyModels, reasoningEfforts } from "./models.ts";
import { requestError } from "cursor-byok:provider";
import type { AccountData } from "./types.ts";
import { accountData } from "./credentials.ts";
import { accountHeaders, isAuthStatus } from "./http.ts";
import { quotaExhaustedPatch } from "./quota.ts";
import { RESOURCE_TYPE } from "./constants.ts";
const CHAT_URL = "https://copilot.tencent.com/v2/chat/completions";

function isReasoningOff(value: string | null): boolean {
  if (value === null) return true;
  const normalized = value.trim().toLowerCase();
  return normalized === "none" || normalized === "off" || normalized === "disabled" ||
    normalized === "";
}

function effortRank(value: string): number {
  const normalized = value.toLowerCase();
  const aliases: Record<string, number> = {
    minimal: 0,
    low: 1,
    medium: 2,
    high: 3,
    xhigh: 4,
    max: 5,
    maximum: 5,
  };
  return aliases[normalized] ?? Number(normalized);
}

function chooseEffort(requested: string, supported: string[]): string {
  if (supported.includes(requested)) return requested;
  const requestedRank = effortRank(requested);
  const lower = supported.filter((effort) => effortRank(effort) <= requestedRank);
  if (lower.length > 0) return lower.sort((left, right) => effortRank(right) - effortRank(left))[0];
  return supported[0];
}

function selectedReasoningEffort(request: LlmRequest, model: ModelSnapshot): string | null {
  const requested = request.reasoning.effort;
  if (!request.reasoning.enabled || isReasoningOff(requested)) return null;
  const supported = reasoningEfforts(model);
  return supported.length > 0 && requested !== null
    ? chooseEffort(requested, supported)
    : requested;
}

function providerHeaders(data: AccountData): Record<string, string> {
  return {
    ...accountHeaders(data),
    Accept: "text/event-stream",
    "Content-Type": "application/json",
    "x-codebuddy-request": "1",
    Authorization: `Bearer ${data.accessToken}`,
  };
}

function isQuotaText(value: string): boolean {
  const message = value.toLowerCase();
  return message.includes("429") || message.includes("quota") ||
    message.includes("resource_exhausted") ||
    message.includes("insufficient") || message.includes("rate limit") ||
    message.includes("rate_limit") ||
    message.includes("too many requests") || message.includes("out of credits") ||
    message.includes("spending-limit") || message.includes("欠费");
}

function isQuotaHttpError(error: HttpError): boolean {
  // Validation errors can echo arbitrary input, including quota keywords.
  if (error.status === 400 || error.status === 422) return false;
  return error.status === 429 || isQuotaText(error.body);
}

function invalidResult(message: string): ProviderResult {
  return {
    status: "resource-error",
    message,
    patch: {
      state: { status: "invalid", message: "CodeBuddy authorization expired; sign in again" },
    },
  };
}

async function invoke(
  input: ProviderInvokeInput,
  output: ProviderOutput,
  context: PluginContext,
): Promise<ProviderResult> {
  if (!input.resource) {
    return {
      status: "request-error",
      message: "add a CodeBuddy CN account before calling CodeBuddy",
    };
  }
  let data: AccountData;
  try {
    data = accountData(input.resource);
  } catch (error) {
    return invalidResult(error instanceof Error ? error.message : String(error));
  }

  const effort = selectedReasoningEffort(input.request, input.model);
  const request: LlmRequest = {
    ...input.request,
    reasoning: { enabled: effort !== null, effort },
    latency: "standard",
  };
  const call: OpenAiChatCall = {
    url: CHAT_URL,
    model: input.model.id,
    request,
    headers: providerHeaders(data),
    ...(effort !== null ? { extraBody: { reasoning_summary: "auto" } } : {}),
  };

  try {
    await streamOpenAiChat(call, output, context);
    return { status: "completed" };
  } catch (error) {
    if (error instanceof HttpError) {
      if (isAuthStatus(error.status) && !isQuotaHttpError(error)) {
        return { status: "auth-error", message: error.message };
      }
      if (isQuotaHttpError(error)) {
        return {
          status: "resource-error",
          message: error.message,
          patch: quotaExhaustedPatch(data, error.body),
        };
      }
      return {
        ...requestError(error),
        httpStatus: error.status,
        ...(error.retryAfter ? { retryAfter: error.retryAfter } : {}),
      };
    }
    return requestError(error);
  }
}

export const codeBuddyProvider: ProviderSupport = {
  id: "codebuddy-cn",
  displayName: "CodeBuddy CN",
  description: {
    "en-US": "CodeBuddy CN chat models through the Tencent CodeBuddy gateway.",
    "zh-CN": "通过腾讯 CodeBuddy 网关使用 CodeBuddy CN 对话模型。",
  },
  providerType: "tencent",
  resourceType: RESOURCE_TYPE,
  models: codeBuddyModels,
  invoke,
};
