import { useRef, useState } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import type { McpBackendInput } from "../../shared/api";
import { Modal } from "../../shared/ui/Modal";
import { Button } from "../../shared/ui/Button";
import { Checkbox } from "../../shared/ui/Checkbox";
import { FormField, SecretTextInput, TextInput } from "../../shared/ui/FormControls";
import styles from "./McpGateway.module.scss";
import { useBackendSaveFeedback } from "./useBackendSaveFeedback";

export function BackendEditor({ initial, hasToken, busy, error: currentError, onClose, onSave, onTest }: {
  initial: McpBackendInput; hasToken: boolean; busy: boolean; error: string;
  onClose: () => void; onSave: (input: McpBackendInput) => void; onTest: (input: McpBackendInput) => Promise<void>;
}) {
  const { active } = useKeepAliveContext();
  const [draft, setDraft] = useState(initial);
  const [token, setToken] = useState("");
  const [clear, setClear] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState("");
  const action = useRef(0);
  const input = () => ({ ...draft, ...(clear ? { token: "" } : token ? { token } : {}) });
  const { beginSave, error } = useBackendSaveFeedback(currentError, busy);
  const valid = /^[A-Za-z0-9_. -]{1,64}$/.test(draft.name.trim()) && /^https?:\/\//i.test(draft.url.trim());
  const test = async () => {
    if (!active) return;
    const current = ++action.current;
    setTesting(true); setTestError("");
    try { await onTest(input()); }
    catch (cause) {
      if (current === action.current) setTestError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (current === action.current) setTesting(false);
    }
  };
  const save = () => {
    if (!active) return;
    // Only the latest editor action may publish its result here.
    action.current++;
    setTesting(false);
    setTestError("");
    beginSave();
    onSave(input());
  };
  // Keep the retained draft/request, but never portal its fields into an inactive page.
  return <Modal open={active} title={initial.id ? t("编辑 MCP 后端") : t("添加 MCP 后端")} busy={busy || testing} submitDisabled={!valid} onClose={onClose} onSubmit={save}
    secondaryAction={<Button disabled={!valid || busy || testing} onClick={() => void test()}>{testing ? t("测试中…") : t("测试连接")}</Button>}>
    <div className={styles.form}>
      <FormField label={t("后端名称")} hint={t("用于精确选择后端；1–64 个英文字母、数字、空格、点、下划线或连字符，名称不能重复。") }>
        <TextInput autoFocus value={draft.name} maxLength={64} disabled={busy || testing} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
      </FormField>
      <FormField label={t("Streamable HTTP 地址")} hint={t("远程后端必须使用 HTTPS；仅回环地址允许 HTTP。") }><TextInput type="url" value={draft.url} placeholder="http://127.0.0.1:8000/mcp" disabled={busy || testing} onChange={(e) => setDraft({ ...draft, url: e.target.value })} /></FormField>
      <FormField label={t("后端 Bearer 令牌")} hint={t("可选，仅发送给这个后端。留空保留已存令牌；修改地址时需明确替换或清除令牌。") }>
        <SecretTextInput value={token} autoComplete="new-password" disabled={busy || testing || clear} placeholder={hasToken ? t("已保存，留空保留") : t("无需身份验证时留空")} onChange={(e) => setToken(e.target.value)} />
      </FormField>
      {hasToken && <Checkbox label={t("清除已存后端令牌")} checked={clear} disabled={busy || testing} onChange={setClear} />}
      <Checkbox label={t("启用后端")} checked={draft.enabled} disabled={busy || testing} onChange={(enabled) => setDraft({ ...draft, enabled })} />
      <p className={styles.hint}>{t("连接测试只初始化并列出工具，不执行工具。")}</p>
      {(testError || error) && <p className={styles.error} role="alert">{testError || error}</p>}
      {(testError || error) === "MCP settings changed; reload settings before saving again"
        && <p className={styles.hint}>{t("取消")} → {t("刷新")} → {t("编辑")}</p>}
    </div>
  </Modal>;
}
