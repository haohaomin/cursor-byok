import { useLayoutEffect, useRef, useState } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { isTauri } from "@tauri-apps/api/core";
import { api, type McpBackend, type McpBackendInput } from "../../shared/api";
import { PageActions } from "../../shell/PageActions";
import { PageContent } from "../../shell/layout/PageContent";
import { Button } from "../../shared/ui/Button";
import { Card } from "../../shared/ui/Card";
import { Switch } from "../../shared/ui/Switch";
import { Modal } from "../../shared/ui/Modal";
import { DestructiveConfirm } from "../../shared/ui/DestructiveConfirm";
import { useMessage } from "../../shared/ui/message";
import { BackendEditor } from "./BackendEditor";
import { McpSettingsError } from "./McpSettingsError";
import { backendInput, useMcpGateway } from "./useMcpGateway";
import styles from "./McpGateway.module.scss";

export function McpGatewayPage() {
  const { active } = useKeepAliveContext();
  const state = useMcpGateway();
  const loading = state.settings === null && state.reading;
  const message = useMessage();
  const [editing, setEditing] = useState<{ input: McpBackendInput; hasToken: boolean; revision?: string } | null>(null);
  const [deleting, setDeleteTarget] = useState<(McpBackend & { confirmedRevision: string }) | null>(null);
  const setDeleting = (backend: McpBackend | null) => setDeleteTarget(backend
    ? { ...backend, confirmedRevision: state.settings?.revision ?? "" } : null);
  const [deleteAttempted, setDeleteAttempted] = useState(false);
  const [rotating, setRotating] = useState<{ revision: string } | null>(null);
  const [rotateAttempted, setRotateAttempted] = useState(false);
  const [configuration, setConfiguration] = useState<{ text: string; revision: string } | null>(null);
  const [exporting, setExporting] = useState(false);
  const configurationOpener = useRef<HTMLButtonElement>(null);
  const returnToConfigurationOpener = () => configurationOpener.current;
  const activeVisit = useRef<symbol | null>(null);
  const exportRequest = useRef<object | null>(null);
  useLayoutEffect(() => {
    activeVisit.current = active ? Symbol() : null;
    if (!active) {
      setConfiguration(null);
      setExporting(false);
    }
    return () => {
      activeVisit.current = null;
      exportRequest.current = null;
    };
  }, [active]);
  const exportConfiguration = async (reviewedRevision = state.settings?.revision) => {
    if (!activeVisit.current || reviewedRevision === undefined) return;
    const request = {};
    exportRequest.current = request;
    const ownsExport = () => exportRequest.current === request;
    setConfiguration(null);
    setExporting(true);
    try {
      const result = await api.mcpConfiguration();
      if (ownsExport()) setConfiguration({ text: JSON.stringify(result, null, 2), revision: reviewedRevision });
    } catch (cause) {
      if (ownsExport()) message(String(cause));
    } finally {
      if (ownsExport()) {
        exportRequest.current = null;
        setExporting(false);
      }
    }
  };
  const copy = async () => {
    if (!configuration) return;
    try {
      if (isTauri()) await api.copyCursorText(configuration.text);
      else await navigator.clipboard.writeText(configuration.text);
      message(t("已复制"));
    } catch (cause) { message(String(cause)); }
  };
  const rotationOwnsError = !!rotating && rotateAttempted;
  const rotateError = rotationOwnsError && !state.busy ? state.error : "";
  const closeRotation = () => { setRotateAttempted(false); setRotating(null); };
  const confirmRotation = () => {
    const visit = activeVisit.current;
    if (!rotating || !visit) return;
    setRotateAttempted(true);
    void state.rotate(rotating.revision).then((saved) => {
      if (!saved) return;
      closeRotation();
      // Keep the saved revision, but never reopen credentials on a later visit.
      if (activeVisit.current === visit) void exportConfiguration(saved.revision);
    });
  };
  const deleteError = deleting && deleteAttempted && !state.busy ? state.error : "";
  const confirmRemove = () => {
    if (!deleting) return;
    const { id, confirmedRevision } = deleting;
    setDeleteAttempted(true);
    void state.remove(id, confirmedRevision).then((saved) => {
      if (saved) setDeleteTarget((current) => current?.id === id && current.confirmedRevision === confirmedRevision ? null : current);
    });
  };
  const sections = [{ key: "help", estimatedHeight: 90, content: <div className={styles.help}>
    <p>{t("把多个 HTTP MCP 后端接入一个本机网关。客户端只加载两个工具，按后端名称查看目录并调用。")}</p>
    <p className={styles.hint}>{t("仅支持 Streamable HTTP 和可选 Bearer 令牌；不启动本地命令，不代替后端 OAuth 登录。")}</p>
    {!editing && !deleteError && !rotationOwnsError && !loading && <McpSettingsError error={state.error} />}
    {loading ? <p role="status">{t("加载中…")}</p> : state.settings?.backends.length === 0 ? <p role="status">{t("还没有 MCP 后端")}</p> : null}
  </div> }, ...(state.settings?.backends ?? []).map((backend) => ({ key: backend.id, estimatedHeight: 96, content: <Card className={styles.card}>
    <div className={styles.row}>
      <strong className={styles.name}>{backend.name}</strong>
      <Switch label={`${t("启用后端")}: ${backend.name}`} checked={backend.enabled} disabled={state.busy} onChange={(enabled) => void state.saveBackend({ ...backendInput(backend), enabled }, state.settings?.revision)} />
      <Button size="small" aria-label={`${t("编辑 MCP 后端")}: ${backend.name}`} disabled={state.busy} onClick={() => setEditing({ input: backendInput(backend), hasToken: backend.has_token, revision: state.settings?.revision })}>{t("编辑")}</Button>
      <Button size="small" aria-label={`${t("删除")}: ${backend.name}`} disabled={state.busy} onClick={() => { setDeleteAttempted(false); setDeleting(backend); }}>{t("删除")}</Button>
    </div>
    <div className={styles.url}>{backend.url}</div>
  </Card> }))];
  return <>
    <PageActions position="left"><Switch label={t("启用 MCP 网关")} checked={state.settings?.enabled ?? false} disabled={!state.settings || state.busy} onChange={(enabled) => void state.enable(enabled)} /></PageActions>
    <PageActions>
      <Button disabled={state.busy} onClick={() => void state.refresh()}>{t("刷新")}</Button>
      <Button ref={configurationOpener} disabled={!state.settings?.enabled || state.busy || exporting} onClick={() => void exportConfiguration()}>{t("连接配置")}</Button>
      <Button variant="primary" disabled={!state.settings || state.busy || state.settings.backends.length >= 32} onClick={() => setEditing({ input: { name: "", url: "", enabled: true }, hasToken: false })}>{t("添加后端")}</Button>
    </PageActions>
    <PageContent title={t("MCP 网关")} sections={sections} />
    {editing && <BackendEditor initial={editing.input} hasToken={editing.hasToken} busy={state.busy} error={state.error} onClose={() => setEditing(null)} onTest={state.test} onSave={(input) => { void state.saveBackend(input, editing.revision).then((saved) => { if (saved) setEditing(null); }); }} />}
    <DestructiveConfirm open={!!deleting} busy={state.busy} title={t("删除 MCP 后端？")} onCancel={() => setDeleting(null)} onConfirm={confirmRemove}>
      {deleting?.name}
      <McpSettingsError error={deleteError} retry={t("删除")} />
    </DestructiveConfirm>
    <Modal open={active && !!configuration} returnFocus={returnToConfigurationOpener} title={t("连接 MCP 网关")} onClose={() => setConfiguration(null)} onSubmit={() => void copy()} submitLabel={t("复制配置")} closeLabel={t("关闭")} secondaryAction={<Button onClick={() => { if (configuration) { setRotating({ revision: configuration.revision }); setConfiguration(null); } }}>{t("重置网关密钥")}</Button>}>
      <div className={styles.form}>
        <p>{t("在 Cursor 的 MCP 设置中，将 cursor-byok-gateway 条目加入 mcpServers，保留其他已有条目。配置含网关密钥，请勿公开。")}</p>
        <textarea className={styles.configuration} aria-label={t("MCP 连接配置")} readOnly value={configuration?.text ?? ""} rows={12} spellCheck={false} />
        <p className={styles.hint}>{t("此地址属于运行 BYOK 的电脑。远程客户端需要自行建立端口转发，并使用转发后的地址。")}</p>
      </div>
    </Modal>
    <DestructiveConfirm open={!!rotating} returnFocus={returnToConfigurationOpener} busy={state.busy} title={t("重置网关密钥？")} onCancel={closeRotation} onConfirm={confirmRotation}>
      {t("原连接配置会立即失效。请将新配置更新到所有使用此网关的客户端。")}
      <McpSettingsError error={rotateError} retry={t("连接配置")} />
    </DestructiveConfirm>
  </>;
}
