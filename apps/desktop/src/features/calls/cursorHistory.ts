import type { CallDetail, CursorHistoryLookup, CursorHistoryRequest, CursorHistoryResponse } from "../../shared/api";

export interface CursorHistoryView {
  request: CursorHistoryRequest | null;
  response: CursorHistoryResponse | null;
}

export function needsCursorHistory(detail: Pick<CallDetail, "request" | "response_chunks">): boolean {
  return !detail.request || detail.response_chunks.length === 0;
}

export function cursorHistoryView(
  detail: Pick<CallDetail, "request" | "response_chunks">,
  history: CursorHistoryLookup | null,
): CursorHistoryView {
  if (history?.status !== "matched") return { request: null, response: null };
  return {
    request: detail.request ? null : history.request ?? null,
    response: detail.response_chunks.length > 0 ? null : history.response ?? null,
  };
}
