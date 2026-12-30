import { useI18n } from "../../i18n/store";
import type { LlmCall } from "../../shared/api";
import controls from "../../shared/ui/Controls.module.scss";
import { DataTable, type DataTableColumn } from "../../shared/ui/DataTable";
import { Icon } from "../../shared/ui/Icon";
import { TooltipTrigger } from "../../shared/ui/TooltipTrigger";
import { eyeIcon } from "../../shared/ui/icons";
import styles from "./CallTable.module.scss";

const value = (input: string | number | null) => input ?? "-";
const milliseconds = (input: number | null) => input == null ? "-" : `${input} ms`;

// A backward timezone transition can give two distinct calls the same wall time.
// Keep ordinary localized timestamps unchanged, but identify the repeated interval.
function formatCallTime(timestamp: number, locale: string) {
  const value = new Date(timestamp);
  const text = value.toLocaleString(locale);
  const offset = value.getTimezoneOffset();
  if (!Number.isFinite(offset)) return text;
  const day = 24 * 60 * 60_000;
  const adjacentOffsets = [
    new Date(timestamp - day).getTimezoneOffset(),
    new Date(timestamp + day).getTimezoneOffset(),
  ];
  // The other instant has the same wall-clock epoch iff its actual offset
  // equals the proposed alternate offset (including non-hour transitions).
  const repeated = adjacentOffsets.some((other) => Number.isFinite(other)
    && other !== offset
    && new Date(timestamp + (other - offset) * 60_000).getTimezoneOffset() === other);
  if (!repeated) return text;
  const magnitude = Math.abs(offset);
  const pad = (part: number) => String(part).padStart(2, "0");
  return text + " UTC" + (offset > 0 ? "-" : "+")
    + pad(Math.floor(magnitude / 60)) + ":" + pad(magnitude % 60);
}

export function CallTable({ calls, historyScope, onDetails }: { calls: LlmCall[]; historyScope: string; onDetails: (call: LlmCall) => void }) {
  const { locale } = useI18n();
  const aliasLabel = (call: LlmCall) => call.alias ? t("{name} · 候选 {attempt}", { name: call.alias.alias_name, attempt: call.alias.attempt_index + 1 }) : "-";
  const columns: DataTableColumn<LlmCall>[] = [
    {
      key: "status",
      header: t("状态"),
      render: (call) => (
        <span
          className={[styles.status, styles[call.status]]
            .filter(Boolean)
            .join(" ")}
        >
          {call.status}
        </span>
      ),
    },

    {
      key: "display_name",
      header: t("显示名称"),
      render: (call) => call.display_name,
      title: (call) => call.display_name,
    },
    {
      key: "alias",
      header: t("模型组"),
      render: aliasLabel,
      title: (call) => call.alias ? `${aliasLabel(call)}\n${call.alias.alias_id}` : "",
    },
    {
      key: "created_at",
      header: t("时间"),
      render: (call) => formatCallTime(call.created_at_ms, locale),
    },
    {
      key: "model_id",
      header: t("模型名称"),
      render: (call) => call.model_id,
      title: (call) => call.model_id,
    },
    {
      key: "reasoning_effort",
      header: t("思考强度"),
      render: (call) => value(call.reasoning_effort),
    },
    {
      key: "fast",
      header: "Fast",
      render: (call) => call.fast == null ? "-" : call.fast ? t("是") : t("否"),
    },

    {
      key: "call_kind",
      header: t("调用类型"),
      render: (call) =>
        call.call_kind === "cursor_official" ? t("Cursor 官方") : "LLM",
    },
    {
      key: "route",
      header: t("路由"),
      render: (call) =>
        call.route === "cursor_official" ? t("Cursor 官方") : "BYOK",
    },

    // { key: "model_hash", header: "Model Hash", render: (call) => value(call.model_hash), title: (call) => call.model_hash ?? undefined },
    // { key: "provider_type", header: t("供应商类型"), render: (call) => call.provider_type },
    // { key: "provider_url", header: t("供应商地址"), render: (call) => call.provider_url, title: (call) => call.provider_url },
    // { key: "request_type", header: t("最终请求类型"), render: (call) => call.request_type },
    // { key: "request_url", header: t("最终请求地址"), render: (call) => call.request_url, title: (call) => call.request_url },
    {
      key: "finish_reason",
      header: "Finish Reason",
      render: (call) => value(call.finish_reason),
    },
    { key: "http", header: "HTTP", render: (call) => value(call.http_status) },
    {
      key: "duration",
      header: t("耗时"),
      render: (call) => milliseconds(call.duration_ms),
    },
    {
      key: "ttfb",
      header: "TTFB",
      render: (call) => milliseconds(call.ttfb_ms),
    },
    {
      key: "ttfr",
      header: "TTFR",
      render: (call) => milliseconds(call.ttfr_ms),
    },
    {
      key: "ttft",
      header: "TTFT",
      render: (call) => milliseconds(call.ttft_ms),
    },
    {
      key: "input_tokens",
      header: "Input Token",
      render: (call) => value(call.input_tokens),
    },
    {
      key: "output_tokens",
      header: "Output Token",
      render: (call) => value(call.output_tokens),
    },
    {
      key: "total_tokens",
      header: "Total Token",
      render: (call) => value(call.total_tokens),
    },
    {
      key: "cache_read",
      header: "Cache Read",
      render: (call) => value(call.cache_read_tokens),
    },
    {
      key: "cache_write",
      header: "Cache Write",
      render: (call) => value(call.cache_write_tokens),
    },
    {
      key: "reasoning_tokens",
      header: "Reasoning Token",
      render: (call) => value(call.reasoning_tokens),
    },
    {
      key: "message_count",
      header: t("消息数"),
      render: (call) => call.message_count,
    },
    {
      key: "tool_count",
      header: t("工具数"),
      render: (call) => call.tool_count,
    },
    {
      key: "detailed",
      header: t("详细记录"),
      render: (call) => (call.detailed ? t("是") : t("否")),
    },

    {
      key: "error_kind",
      header: "Error Kind",
      render: (call) => value(call.error_kind),
      title: (call) => call.error_kind ?? undefined,
    },
    {
      key: "error_message",
      header: "Error Message",
      render: (call) => value(call.error_message),
      title: (call) => call.error_message ?? undefined,
    },
    {
      key: "call_id",
      header: "Call ID",
      render: (call) => call.call_id,
      title: (call) => call.call_id,
    },
    {
      key: "run_id",
      header: "Run ID",
      render: (call) => call.run_id,
      title: (call) => call.run_id,
    },
    {
      key: "conversation_id",
      header: "Conversation ID",
      render: (call) => call.conversation_id,
      title: (call) => call.conversation_id,
    },
    {
      key: "call_index",
      header: "Call Index",
      render: (call) => call.provider_call_index,
    },
    {
      key: "actions",
      header: t("操作"),
      sticky: "right",
      render: (call) => (
        <TooltipTrigger label={t("查看详情")}>
          <button
            className={controls.iconButton}
            aria-label={`${t("查看详情")}: ${call.display_name} (${call.call_id})`}
            onClick={() => onDetails(call)}
          >
            <Icon icon={eyeIcon} size="1.1em" />
          </button>
        </TooltipTrigger>
      ),
    },
  ];
  return <DataTable rows={calls} columns={columns} rowKey={(call) => call.call_id} historyScope={historyScope} minWidth={4180} />;
}
