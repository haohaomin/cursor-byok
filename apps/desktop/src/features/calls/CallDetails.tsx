import { useMemo, useState } from "react";
import { useI18n } from "../../i18n/store";
import { api, type CallDetail, type CursorHistoryLookup } from "../../shared/api";
import { Checkbox } from "../../shared/ui/Checkbox";
import { JsonEditor } from "../../shared/ui/JsonEditor";
import { Tabs, type TabItem } from "../../shared/ui/Tabs";
import { ConversationImages } from "./ConversationImages";
import { Button } from "../../shared/ui/Button";
import { cursorHistoryView, needsCursorHistory } from "./cursorHistory";
import styles from "./CallDetails.module.scss";

const show = (value: string | number | null) => value ?? "-";
const timing = (value: number | null) => value == null ? "-" : `${value} ms`;

function historySourceLabel(source: "conversation_state" | "user_bubble" | "assistant_bubbles") {
  switch (source) {
    case "conversation_state":
      return t("会话状态");
    case "user_bubble":
      return t("用户气泡");
    case "assistant_bubbles":
      return t("助手气泡");
  }
}

function CursorHistoryNotice() {
  return <div className={styles.notice} role="note">
    <strong>{t("来自 Cursor 本地历史")}</strong>
    <span>{t("以下内容由 Cursor 本地历史近似还原，并非原始请求或响应；开启详细记录可获得完整准确的数据。")}</span>
  </div>;
}

function formatResponseText(raw: string): string | null {
  try {
    const pretty = JSON.stringify(JSON.parse(raw), null, 2);
    // Only presentation whitespace may change: preserve every string and number token.
    const withoutLayout = (text: string) => text.replace(/"(?:\\[\s\S]|[^"\\])*"|[ \t\r\n]+/g, (token) => token[0] === '"' ? token : "");
    if (withoutLayout(raw) !== withoutLayout(pretty)) return null;
    const value = raw.includes("\r\n") && !raw.replaceAll("\r\n", "").includes("\n")
      ? pretty.replaceAll("\n", "\r\n")
      : pretty;
    return value === raw ? null : value;
  } catch {
    return null;
  }
}

function ResponseStream({ raw, chunkCount, byteCount }: { raw: string; chunkCount: number; byteCount: number }) {
  const pretty = useMemo(() => formatResponseText(raw), [raw]);
  const [showFormatted, setShowFormatted] = useState(false);
  const formatted = showFormatted && pretty !== null;
  return <>
    <div className={styles.meta}>{t("分块数")}：{chunkCount} · {t("字节数")}：{byteCount}</div>
    <Checkbox label={t("格式化")} checked={formatted} disabled={pretty === null} onChange={setShowFormatted} />
    <JsonEditor ariaLabel={t("响应流")} value={formatted ? pretty : raw}
      readOnly detail autoFormat={false} showFormatButton={false} />
  </>;
}

export function CallDetails({ detail }: { detail: CallDetail }) {
  const { locale } = useI18n();
  const { call, request, response_chunks: chunks, cursor_trace: cursorTrace } = detail;
  const [cursorHistory, setCursorHistory] = useState<CursorHistoryLookup | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  async function readHistory() {
    if (loading) return;
    setLoading(true);
    setFailed(false);
    try {
      setCursorHistory(await api.callCursorHistory(call.call_id));
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }
  const history = cursorHistoryView(detail, cursorHistory);
  const missing = <div className={styles.empty}>
    <div role="status">{loading ? t("正在查询 Cursor 本地历史…")
      : failed || cursorHistory?.status === "unavailable" ? t("无法读取 Cursor 本地历史。")
      : cursorHistory?.reason === "call_mapping_ambiguous" ? t("无法确认回复属于哪次调用。")
      : cursorHistory ? t("未找到匹配的历史内容。")
      : t("未记录此内容。可按请求 ID 查询本机 Cursor 历史。")}</div>
    {needsCursorHistory(detail) && <Button size="small" disabled={loading} onClick={() => void readHistory()}>
      {t("查询 Cursor 本地历史")}
    </Button>}
  </div>;
  const historyRequest = history.request;
  const historyResponse = history.response;
  const responseBody = chunks.map((chunk) => chunk.data).join("");
  const responseBytes = chunks.reduce((total, chunk) => total + chunk.byte_count, 0);
  const fields: Array<[string, string | number]> = [
    ["Call ID", call.call_id],
    [t("调用类型"), call.call_kind === "cursor_official" ? t("Cursor 官方") : "LLM"],
    [t("路由"), call.route === "cursor_official" ? t("Cursor 官方") : "BYOK"],
    ["Run ID", call.run_id],
    ["Conversation ID", call.conversation_id],
    [t("上游调用序号"), call.provider_call_index],
    ["Model Hash", show(call.model_hash)],
    [t("上游类型"), call.provider_type],
    [t("上游地址"), call.provider_url],
    [t("最终请求类型"), call.request_type],
    [t("最终请求地址"), call.request_url],
    ["Model ID", call.model_id],
    [t("显示名称"), call.display_name],
    [t("思考强度"), show(call.reasoning_effort)],
    ["Fast", call.fast == null ? "-" : call.fast ? t("是") : t("否")],
    [t("状态"), call.status],
    ["Finish Reason", show(call.finish_reason)],
    ["HTTP Status", show(call.http_status)],
    ["Created At", `${call.created_at_ms} · ${new Date(call.created_at_ms).toLocaleString(locale)}`],
    [t("耗时"), timing(call.duration_ms)],
    ["TTFB", timing(call.ttfb_ms)],
    ["TTFR", timing(call.ttfr_ms)],
    ["TTFT", timing(call.ttft_ms)],
    ["Input Token", show(call.input_tokens)],
    ["Output Token", show(call.output_tokens)],
    ["Total Token", show(call.total_tokens)],
    ["Cache Read Token", show(call.cache_read_tokens)],
    ["Cache Write Token", show(call.cache_write_tokens)],
    ["Reasoning Token", show(call.reasoning_tokens)],
    [t("消息数"), call.message_count],
    [t("工具数"), call.tool_count],
    [t("详细记录"), call.detailed ? t("是") : t("否")],
    ["Error Kind", show(call.error_kind)],
    ["Error Message", show(call.error_message)],
  ];

  if (call.alias) fields.push(
    [t("模型组"), call.alias.alias_name],
    ["Group ID", call.alias.alias_id],
    ["Group Call ID", call.alias.group_call_id],
    ["Target ID", call.alias.target_id],
    [t("候选尝试序号"), call.alias.attempt_index + 1],
  );

  const requestContent = request ? <>
    <div className={styles.meta}>{t("字节数")}：{request.byte_count}</div>
    <h4>{t("请求头")}</h4><JsonEditor ariaLabel={t("请求头")} value={JSON.stringify(request.headers)} readOnly />
    <h4>{t("请求体")}</h4><JsonEditor ariaLabel={t("请求体")} value={JSON.stringify(request.body)} readOnly detail />
  </> : historyRequest ? <>
    <CursorHistoryNotice />
    <div className={styles.meta}>
      Request ID：{historyRequest.request_id}
      {historyRequest.model_name ? ` · Model：${historyRequest.model_name}` : ""}
      {` · ${t("还原来源")}：${historySourceLabel(historyRequest.reconstructed_from)}`}
      {` · ${t("消息数")}：${historyRequest.messages.length}`}
    </div>
    {historyRequest.reconstructed_from === "user_bubble" &&
      <div className={styles.meta}>{t("仅从用户气泡还原，完整上下文可能不可用。")}</div>}
    <h4>{t("消息列表")}</h4>
    <JsonEditor
      ariaLabel={t("Cursor 本地历史还原的请求")}
      value={JSON.stringify(historyRequest.messages)}
      readOnly
      detail
    />
  </> : missing;

  const responseContent = chunks.length > 0 ? <>
    <ResponseStream key={call.call_id} raw={responseBody} chunkCount={chunks.length} byteCount={responseBytes} />
  </> : historyResponse ? <>
    <CursorHistoryNotice />
    <div className={styles.meta}>
      {t("上游调用序号")}：{historyResponse.provider_call_index}
      {` · ${t("还原来源")}：${historySourceLabel(historyResponse.reconstructed_from)}`}
    </div>
    {historyResponse.truncated &&
      <div className={styles.meta}>{t("该次调用的历史气泡较多，仅还原了前一部分内容。")}</div>}
    <h4>{t("还原的响应内容")}</h4>
    <JsonEditor
      ariaLabel={t("Cursor 本地历史还原的响应")}
      value={JSON.stringify(historyResponse.parts)}
      readOnly
      detail
    />
  </> : missing;

  const tabs: TabItem[] = [
    { value: "call", focusPanel: true, label: t("调用信息"), content: <section>
      <dl className={styles.details}>{fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd><code>{value}</code></dd></div>)}</dl>
    </section> },
    { value: "request", focusPanel: !request, label: t("请求"), content: <section>{requestContent}</section> },
    { value: "response", focusPanel: chunks.length === 0, label: t("响应流"), content: <section>{responseContent}</section> },
  ];

  if (call.call_kind === "provider_llm") tabs.push({
    value: "images", label: t("对话图片"), content: <ConversationImages key={call.call_id} callId={call.call_id} />,
  });

  if (cursorTrace) tabs.push({ value: "cursor-trace", label: t("Cursor 追踪"), content: <section>
      <div className={styles.meta}>
        Request ID：{cursorTrace.trace.request_id} · {t("工件数")}：{cursorTrace.artifacts.length}
      </div>
      <JsonEditor
        ariaLabel={t("Cursor 追踪")}
        value={JSON.stringify({ trace: cursorTrace.trace, artifacts: cursorTrace.artifacts })}
        readOnly
        detail
      />
    </section> });

  // Official captures live in Cursor trace. Only expose an extra provider panel when it has data.
  const visibleTabs = call.call_kind === "cursor_official"
    ? tabs.filter(({ value }) => (value !== "request" || request !== null) && (value !== "response" || chunks.length > 0))
    : tabs;
  return <div className={styles.root}><Tabs items={visibleTabs} /></div>;
}
