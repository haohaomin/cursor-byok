import type { CallDetail, CursorHistoryLookup } from "../../shared/api";
import { JsonEditor } from "../../shared/ui/JsonEditor";
import { Tabs, type TabItem } from "../../shared/ui/Tabs";
import { cursorHistoryView } from "./cursorHistory";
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

export function CallDetails({
  detail,
  cursorHistory = null,
  cursorHistoryLoading = false,
}: {
  detail: CallDetail;
  cursorHistory?: CursorHistoryLookup | null;
  cursorHistoryLoading?: boolean;
}) {
  const { call, request, response_chunks: chunks, cursor_trace: cursorTrace } = detail;
  const history = cursorHistoryView(detail, cursorHistory);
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
    ["Created At", `${call.created_at_ms} · ${new Date(call.created_at_ms).toLocaleString()}`],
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
  </> : cursorHistoryLoading
    ? <div className={styles.empty}>{t("正在查询 Cursor 本地历史…")}</div>
    : <div className={styles.empty}>{t("未记录请求内容，请开启详细记录后重试。")}</div>;

  const responseContent = chunks.length > 0 ? <>
    <div className={styles.meta}>{t("分块数")}：{chunks.length} · {t("字节数")}：{responseBytes}</div>
    <JsonEditor ariaLabel={t("响应流")} value={responseBody} readOnly detail />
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
  </> : cursorHistoryLoading
    ? <div className={styles.empty}>{t("正在查询 Cursor 本地历史…")}</div>
    : <div className={styles.empty}>{t("未记录响应内容，请开启详细记录后重试。")}</div>;

  const tabs: TabItem[] = [
    { value: "call", label: t("调用信息"), content: <section>
      <dl className={styles.details}>{fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd><code>{value}</code></dd></div>)}</dl>
    </section> },
    { value: "request", label: t("请求"), content: <section>{requestContent}</section> },
    { value: "response", label: t("响应流"), content: <section>{responseContent}</section> },
  ];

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

  return <div className={styles.root}><Tabs items={tabs} /></div>;
}
