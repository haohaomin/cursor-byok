import type { ModelChannelInput } from "../../../shared/api";
import { FormField, SecretTextInput, TextInput } from "../../../shared/ui/FormControls";
import { Select } from "../../../shared/ui/Select";
import { Checkbox } from "../../../shared/ui/Checkbox";
import { JsonEditor, type JsonEditorSession } from "../../../shared/ui/JsonEditor";
import styles from "../CursorSettings.module.scss";

export type ChannelDraft = { config: ModelChannelInput; headers: string };
export const emptyChannelDraft = (): ChannelDraft => ({ config: { name: "", type: "openai", base_url: "", use_full_url: false, api_key: "", openai_endpoint: "/v1/responses", custom_headers_enabled: false, custom_headers: {} }, headers: "{}" });
function parseChannelHeaders(text: string): Record<string, string> {
  let headers: unknown;
  try { headers = JSON.parse(text); } catch { throw new Error(t("自定义 Headers 必须是有效 JSON")); }
  if (!headers || typeof headers !== "object" || Array.isArray(headers) || Object.values(headers).some((v) => typeof v !== "string")) throw new Error(t("自定义 Headers 的值必须都是字符串"));
  return headers as Record<string, string>;
}
export function channelInput(draft: ChannelDraft): ModelChannelInput {
  let headers = draft.config.custom_headers;
  try {
    headers = parseChannelHeaders(draft.headers);
  } catch (cause) {
    if (draft.config.custom_headers_enabled) throw cause;
    // Keep the previously saved map when an invalid edit is hidden.
  }
  const config = { ...draft.config, name: draft.config.name.trim(), base_url: draft.config.base_url.trim(), api_key: draft.config.api_key.trim(), custom_headers: headers };
  if (!config.name || !config.base_url || !config.api_key) throw new Error(t("渠道名称、地址和 API Key 不能为空"));
  return config;
}
export function ChannelEditor({ value, headers, onChange }: { value: ChannelDraft; headers: JsonEditorSession; onChange: (draft: ChannelDraft) => void }) {
  const patch = (config: Partial<ModelChannelInput>) => onChange({ ...value, config: { ...value.config, ...config } });
  const selectType = (raw: string) => {
    const type = raw as ModelChannelInput["type"];
    if (type === value.config.type) return;
    patch({ type, openai_endpoint: type === "openai" ? "/v1/responses" : "" });
  };
  return <div className={styles.editor}>
    <FormField label={t("渠道名称")}><TextInput value={value.config.name} onChange={(e) => patch({ name: e.target.value })} /></FormField>
    <FormField label={t("模型类型")}><Select ariaLabel={t("模型类型")} value={value.config.type} options={[{ value: "openai", label: "OpenAI" }, { value: "anthropic", label: "Anthropic" }]} onChange={selectType} /></FormField>
    {value.config.type === "openai" && <FormField label={t("请求协议")}><Select ariaLabel={t("请求协议")} value={value.config.openai_endpoint} options={[{ value: "/v1/responses", label: "Responses API" }, { value: "/v1/chat/completions", label: "Chat Completions API" }]} onChange={(openai_endpoint) => patch({ openai_endpoint })} /></FormField>}
    <FormField label={value.config.use_full_url ? t("完整请求 URL") : t("服务器地址")} hint={[
      t("地址、密钥和请求头由渠道统一管理，保存时同时更新所有成员模型。"),
      value.config.type === "openai" && value.config.openai_endpoint === "/v1/responses"
        ? t("使用 wss:// 地址启用 WebSocket；服务端须支持 Responses WebSocket。https:// 地址继续使用 HTTP。") : "",
    ].filter(Boolean).join(" ")}><TextInput value={value.config.base_url} onChange={(e) => patch({ base_url: e.target.value })} /></FormField>
    <Checkbox checked={value.config.use_full_url} label={t("使用完整请求地址")} onChange={(use_full_url) => patch({ use_full_url })} />
    <FormField label="API Key"><SecretTextInput autoComplete="off" value={value.config.api_key} onChange={(e) => patch({ api_key: e.target.value })} /></FormField>
    <Checkbox checked={value.config.custom_headers_enabled} label={t("自定义 Headers")} onChange={(custom_headers_enabled) => patch({ custom_headers_enabled })} />
    {value.config.custom_headers_enabled && <JsonEditor session={headers} ariaLabel={t("自定义 Headers")} value={value.headers} onChange={(headers) => onChange({ ...value, headers })} />}
  </div>;
}
