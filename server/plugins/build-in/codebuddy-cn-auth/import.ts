import type {
  ResourceImportFile,
  ResourceImportResult,
  ResourceImportSupport,
} from "cursor-byok:resource";
import type { CredentialCandidate } from "./types.ts";
import { firstText, object, parseMilliseconds, parseTimestamp } from "./parsing.ts";
import { credentialDraft } from "./credentials.ts";
function looksLikePlainToken(value: string): boolean {
  const token = value.trim();
  return token.length >= 12 && !/[\s{}[\]]/.test(token);
}

function candidateFromItem(item: unknown): CredentialCandidate | null {
  if (typeof item === "string") {
    const token = item.trim();
    return looksLikePlainToken(token)
      ? {
        accessToken: token,
        refreshToken: null,
        expiresAtMs: null,
        refreshExpiresAtMs: null,
        uid: null,
        email: null,
        nickname: null,
        enterpriseName: null,
        enterpriseId: null,
        domain: null,
      }
      : null;
  }
  const source = object(item);
  if (!source || source.disabled === true) return null;
  const tokens = object(source.tokens) ?? source;
  const accessToken =
    firstText(tokens, ["accessToken", "access_token", "token", "access", "key"]) ??
      firstText(source, ["accessToken", "access_token", "token", "access", "key"]);
  if (!accessToken) return null;
  return {
    accessToken,
    refreshToken: firstText(tokens, ["refreshToken", "refresh_token", "refresh"]) ??
      firstText(source, ["refreshToken", "refresh_token", "refresh"]),
    expiresAtMs: parseMilliseconds(tokens.expiresAtMs ?? source.expiresAtMs) ??
      parseTimestamp(tokens.expiresAt ?? source.expiresAt),
    refreshExpiresAtMs: parseMilliseconds(tokens.refreshExpiresAtMs ?? source.refreshExpiresAtMs) ??
      parseTimestamp(tokens.refreshExpiresAt ?? source.refreshExpiresAt),
    uid: firstText(tokens, ["uid", "userId", "user_id"]) ??
      firstText(source, ["uid", "userId", "user_id"]),
    email: firstText(tokens, ["email"]) ?? firstText(source, ["email"]),
    nickname: firstText(tokens, ["nickname", "name", "displayName", "display_name"]) ??
      firstText(source, ["nickname", "name", "displayName", "display_name"]),
    enterpriseName: firstText(tokens, ["enterpriseName", "enterprise_name"]) ??
      firstText(source, ["enterpriseName", "enterprise_name"]),
    enterpriseId: firstText(tokens, ["enterpriseId", "enterprise_id", "entId", "ent_id"]) ??
      firstText(source, ["enterpriseId", "enterprise_id", "entId", "ent_id"]),
    domain: firstText(tokens, ["domain"]) ?? firstText(source, ["domain"]),
  };
}

function collectCredentials(value: unknown, output: CredentialCandidate[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectCredentials(item, output);
    return;
  }
  if (typeof value === "string") {
    const candidate = candidateFromItem(value);
    if (candidate) output.push(candidate);
    return;
  }
  const source = object(value);
  if (!source) return;
  const candidate = candidateFromItem(source);
  if (candidate) {
    output.push(candidate);
    return;
  }
  let traversed = false;
  for (const key of ["accounts", "credentials", "items", "data", "users"]) {
    if (Array.isArray(source[key])) {
      traversed = true;
      collectCredentials(source[key], output);
    }
  }
  if (!traversed && object(source.data)) collectCredentials(source.data, output);
  if (object(source.tokens)) collectCredentials(source.tokens, output);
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
      if (looksLikePlainToken(file.content)) {
        const candidate = candidateFromItem(file.content);
        if (candidate) {
          credentials.push(candidate);
          continue;
        }
      }
      warnings.push(`${file.name}: not valid JSON or access token`);
      continue;
    }
    const found: CredentialCandidate[] = [];
    collectCredentials(content, found);
    if (found.length === 0) {
      warnings.push(`${file.name}: no CodeBuddy access token found`);
      continue;
    }
    credentials.push(...found);
  }
  return { credentials, warnings };
}

export const credentialImport: ResourceImportSupport = {
  displayName: {
    "en-US": "Import CodeBuddy credentials",
    "zh-CN": "导入 CodeBuddy 凭证",
  },
  description: {
    "en-US": "Import a CodeBuddy account export, account array, or access token.",
    "zh-CN": "导入 CodeBuddy 账号导出文件、账号数组或访问令牌。",
  },
  accept: [".json", ".txt"],
  multiple: true,
  parse: async (files: ResourceImportFile[]): Promise<ResourceImportResult> => {
    const { credentials, warnings } = parseCredentialFiles(files);
    if (credentials.length === 0) {
      throw new Error(warnings.join("; ") || "credential file does not contain an access token");
    }
    return {
      resources: await Promise.all(credentials.map((credential) => credentialDraft(credential))),
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  },
};
