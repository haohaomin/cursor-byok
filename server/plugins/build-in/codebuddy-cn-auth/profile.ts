import type { PluginContext } from "cursor-byok:plugin";
import type { AccountData } from "./types.ts";
import { firstText, object } from "./parsing.ts";
import { PROFILE_URL, USER_AGENT } from "./constants.ts";
import {
  isAuthError,
  isBusinessError,
  isSupportedCodeBuddyDomain,
  normalizeCodeBuddyDomain,
  responseError,
} from "./http.ts";
export function parseAccountProfile(body: unknown): Partial<AccountData> {
  const root = object(body) ?? {};
  const data = object(root.data) ?? root;
  const account = object(data.account) ?? object(data.user) ?? object(data.profile) ??
    object(data.userInfo) ?? object(data.result) ?? data;
  const domain = firstText(account, ["domain"]);
  if (domain && !isSupportedCodeBuddyDomain(domain)) {
    throw new Error("CodeBuddy international account is not supported");
  }
  const result: Partial<AccountData> = {};
  const uid = firstText(account, ["uid", "userId", "user_id", "id"]);
  const email = firstText(account, ["email", "mail"]);
  const nickname = firstText(account, ["nickname", "name", "displayName", "display_name"]);
  const enterpriseName = firstText(account, ["enterpriseName", "enterprise_name", "companyName"]);
  const enterpriseId = firstText(account, ["enterpriseId", "enterprise_id", "entId", "ent_id"]);
  if (uid) result.uid = uid;
  if (email) result.email = email;
  if (nickname) result.nickname = nickname;
  if (enterpriseName) result.enterpriseName = enterpriseName;
  if (enterpriseId) result.enterpriseId = enterpriseId;
  return result;
}

export async function fetchAccountProfile(
  state: string,
  data: AccountData,
  context: PluginContext,
): Promise<Partial<AccountData>> {
  const response = await context.network.fetch(
    `${PROFILE_URL}?state=${encodeURIComponent(state)}`,
    {
      method: "GET",

      headers: {
        Authorization: `Bearer ${data.accessToken}`,
        "X-Domain": normalizeCodeBuddyDomain(data.domain),
        Accept: "application/json, text/plain, */*",
        "X-Requested-With": "XMLHttpRequest",
        "User-Agent": USER_AGENT,
      },
    },
  );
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
    throw responseError(response.status, body);
  }
  return parseAccountProfile(body);
}
