import type { ModelChannel, ModelChannelInput } from "../../../shared/api";
import type { ChannelDraft } from "./ChannelEditor";

type Connection = Omit<ModelChannelInput, "name">;
export type ChannelDraftBase = {
  id: string;
  createdAt: number;
  name: string;
  connection: Connection;
};
export type ChannelDraftConflict = "target" | "name" | "connection";
export type ChannelDraftRebase = {
  base: ChannelDraftBase;
  draft: ChannelDraft;
  conflicts: readonly ChannelDraftConflict[];
};

function headerEntries(map: Record<string, string>) {
  return Object.entries(map).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
}

function sameHeaderMap(a: Record<string, string>, b: Record<string, string>) {
  return JSON.stringify(headerEntries(a)) === JSON.stringify(headerEntries(b));
}

function readHeaders(text: string): Record<string, string> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
        Object.values(parsed).some(value => typeof value !== "string")) return null;
    return parsed as Record<string, string>;
  } catch {
    return null;
  }
}

// Only actual input fields, not catalog timestamps, ID, sort, membership.
export function channelConnectionOf(config: ModelChannelInput): Connection {
  return {
    type: config.type,
    base_url: config.base_url,
    use_full_url: config.use_full_url,
    api_key: config.api_key,
    openai_endpoint: config.openai_endpoint,
    custom_headers_enabled: config.custom_headers_enabled,
    custom_headers: { ...config.custom_headers },
  };
}

export function channelDraftBase(channel: ModelChannel): ChannelDraftBase {
  return {
    id: channel.id,
    createdAt: channel.created_at_ms,
    name: channel.name,
    connection: channelConnectionOf(channel),
  };
}

// Existing channelInput trim semantics. Never log this in-memory signature.
function connectionSignature(config: Connection, headers = config.custom_headers) {
  return JSON.stringify([
    config.type, config.base_url.trim(), config.use_full_url,
    config.api_key.trim(), config.openai_endpoint, config.custom_headers_enabled,
    headerEntries(headers),
  ]);
}

export function sameChannelDraftConflicts(a: readonly ChannelDraftConflict[], b: readonly ChannelDraftConflict[]) {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

export function rebaseChannelDraft(
  base: ChannelDraftBase,
  draft: ChannelDraft,
  latest: ModelChannel | undefined,
): ChannelDraftRebase {
  if (!latest || latest.id !== base.id || latest.created_at_ms !== base.createdAt) {
    return { base, draft, conflicts: ["target"] };
  }

  const baseName = base.name.trim();
  const localName = draft.config.name.trim();
  const remoteName = latest.name.trim();
  const nameLocalDirty = localName !== baseName;
  const nameRemoteDirty = remoteName !== baseName;
  const nameConflict = nameLocalDirty && nameRemoteDirty && localName !== remoteName;
  const adoptName = !nameLocalDirty && nameRemoteDirty;

  const nextConnection = channelConnectionOf(latest);
  const baseSignature = connectionSignature(base.connection);
  const remoteSignature = connectionSignature(nextConnection);
  const parsedDraftHeaders = readHeaders(draft.headers);
  // Disabled malformed text is still an explicit unsubmitted draft.
  const localSignature = parsedDraftHeaders === null ? null
    : connectionSignature(channelConnectionOf(draft.config), parsedDraftHeaders);
  const localDirty = localSignature !== baseSignature;
  const remoteDirty = remoteSignature !== baseSignature;
  const connectionConflict = localDirty && remoteDirty && localSignature !== remoteSignature;
  const adoptConnection = !localDirty && remoteDirty;

  let config = draft.config;
  let headers = draft.headers;
  if (adoptName && config.name !== latest.name) {
    config = { ...config, name: latest.name };
  }
  if (adoptConnection) {
    config = { ...config, ...nextConnection };
    // A remote URL/key/protocol-only change must not erase harmless local
    // formatting of an unchanged Header map or reset its Undo history.
    if (parsedDraftHeaders === null || !sameHeaderMap(parsedDraftHeaders, nextConnection.custom_headers)) {
      headers = JSON.stringify(nextConnection.custom_headers, null, 2);
    }
  } else if (!connectionConflict && !sameHeaderMap(config.custom_headers, nextConnection.custom_headers)) {
    // Latest accepted fallback for a later disabled malformed Header draft.
    // Never advance it across unresolved connection conflict.
    config = { ...config, custom_headers: { ...nextConnection.custom_headers } };
  }

  const nextBaseName = nameConflict ? base.name : latest.name;
  const nextBaseConnection = connectionConflict || !remoteDirty ? base.connection : nextConnection;
  const nextBase = nextBaseName === base.name && nextBaseConnection === base.connection
    ? base : { ...base, name: nextBaseName, connection: nextBaseConnection };
  const nextDraft = config === draft.config && headers === draft.headers ? draft : { config, headers };
  const conflicts: ChannelDraftConflict[] = [];
  if (nameConflict) conflicts.push("name");
  if (connectionConflict) conflicts.push("connection");
  return { base: nextBase, draft: nextDraft, conflicts };
}
