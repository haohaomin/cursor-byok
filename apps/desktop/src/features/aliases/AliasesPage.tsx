import { useMemo, useRef, useState } from "react";
import { pluginText, type Alias, type AliasInput } from "../../shared/api";
import { useI18n } from "../../i18n/store";
import { appStore, useAppStore } from "../../shared/store/appStore";
import { modelProviderName } from "../../shared/utils/modelProvider";
import { PageContent } from "../../shell/layout/PageContent";
import { PageActions } from "../../shell/PageActions";
import { Card } from "../../shared/ui/Card";
import { Button } from "../../shared/ui/Button";
import { Switch } from "../../shared/ui/Switch";
import { DestructiveConfirm } from "../../shared/ui/DestructiveConfirm";
import { AliasEditor, sourceId } from "./AliasEditor";
import { useAliasTests } from "./useAliasTests";
import { CursorModelTestResult } from "../models/CursorModelTestResult";
import { AliasSettingsEditor } from "./AliasSettingsEditor";
import { aliasInput, useAliases } from "./useAliases";
import styles from "./Aliases.module.scss";

function visibleOpener(button: HTMLButtonElement | null) {
  if (!button?.isConnected || button.disabled || !button.getClientRects().length ||
    button.closest("[hidden],[inert],[aria-hidden=true]")) return null;
  const rect = button.getBoundingClientRect();
  const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
  const doc = button.ownerDocument, win = doc.defaultView;
  if (!win || rect.width <= 0 || rect.height <= 0 || x < 0 || y < 0 ||
    x >= win.innerWidth || y >= win.innerHeight || win.getComputedStyle(button).visibility !== "visible") return null;
  const hit = doc.elementFromPoint(x, y);
  return hit && (hit === button || button.contains(hit)) ? button : null;
}

export function AliasesPage() {
  const { locale } = useI18n();
  const { models, plugins } = useAppStore();
  const state = useAliases();
  const tests = useAliasTests(state.aliases);
  const [editing, setEditing] = useState<{ id: string | null; createdAt?: number; input: AliasInput } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // PageActions replaces the portal buttons on route changes.
  const settingsOpener = useRef<HTMLButtonElement>(null);
  const newOpener = useRef<HTMLButtonElement>(null);
  const keyboardSettingsVisit = useRef(false);
  const keyboardNewVisit = useRef(false);
  // Editor receipts outlive a background refresh, but not the draft session.
  const [editorError, setEditorError] = useState<string | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const closeEditor = () => { setEditing(null); setEditorError(null); };
  // A failed refresh retains the last accepted alias snapshot in the store.
  // An existing editor was opened from an accepted row, so do not discard
  // that authority merely because a later read failed.
  const acceptedEditorAlias = editing?.id
    ? state.aliases.find(alias => alias.id === editing.id && alias.created_at_ms === editing.createdAt) ?? null
    : undefined;
  const readEditorAlias = () => {
    if (!editing?.id) return undefined;
    const snapshot = appStore.getSnapshot();
    return snapshot.aliases.find(alias => alias.id === editing.id && alias.created_at_ms === editing.createdAt) ?? null;
  };
  const closeSettings = () => { setSettingsOpen(false); setSettingsError(null); };
  const [dragging, setDragging] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Alias | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const closeDeletion = () => { setDeleting(null); setDeleteError(null); };
  const confirmDeletion = () => {
    if (!deleting) return;
    setDeleteError(null);
    // Keep this receipt with its confirmation, not a later page refresh or
    // an unrelated mutation's error. Closing still exposes the page feedback.
    void state.remove(deleting.id, setDeleteError).then((removed) => { if (removed) closeDeletion(); });
  };
  const { options, sourceLabels } = useMemo(() => {
    const options = [
      ...models.map((model) => ({ value: model.model_hash, label: model.display_name, group: modelProviderName(model) })),
      ...plugins.flatMap((plugin) => plugin.providers.filter((provider) => provider.configured).flatMap((provider) => provider.models.filter((model) => model.enabled).map((model) => ({ value: model.id, label: model.displayName, group: pluginText(provider.displayName, locale) || plugin.name })))),
    ];
    const sourceLabels = new Map<string | null, string>();
    for (const { value, label } of options) {
      if (!sourceLabels.has(value)) sourceLabels.set(value, label);
    }
    return { options, sourceLabels };
  }, [models, plugins, locale]);
  const reorder = (sourceId: string, destinationId: string) => {
    // A test or refresh can change the catalog while a drag is in progress.
    // Resolve both identities against the latest order, not a saved index.
    const ids = appStore.getSnapshot().aliases.map((alias) => alias.id);
    const from = ids.indexOf(sourceId), to = ids.indexOf(destinationId);
    if (from < 0 || to < 0 || from === to) return;
    const [id] = ids.splice(from, 1); ids.splice(to, 0, id);
    void state.reorder(ids);
  };
  const move = (index: number, delta: number) => {
    const source = state.aliases[index], destination = state.aliases[index + delta];
    if (source && destination) reorder(source.id, destination.id);
  };
  const sections = [{ key: "help", estimatedHeight: 60, content: <div className={styles.help}>
    <p>{t("按优先级为 Cursor 提供备用模型；只有输出前的可恢复错误才会切换。")}</p>
    {!deleting && !editing && !(settingsOpen && state.settings) && state.error && <p role="alert">{state.error}</p>}
    {state.loading ? t("加载中…") : state.aliasConfigStatus === "ready" && state.aliases.length === 0 ? t("还没有模型组") : null}
    {!state.loading && !state.error && state.aliasConfigStatus === "unavailable" && <p role="alert">{t("模型组设置")} · {t("来源不可用")}</p>}
    {state.aliasMetricsStatus === "unknown" && <p role="status">{t("调用统计")} · {t("加载中…")}</p>}
    {state.aliasMetricsStatus === "unavailable" && <p role="status">{t("调用统计")} · {t("来源不可用")}{state.aliasMetricsError && ` · ${state.aliasMetricsError}`}</p>}
  </div> }, ...state.aliases.map((alias, index) => ({ key: alias.id, estimatedHeight: 116, content: <Card className={styles.card}><div draggable={!state.busy} onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", alias.id); setDragging(alias.id); }} onDragEnd={() => setDragging(null)} onDragOver={(event) => { if (dragging !== null) event.preventDefault(); }} onDrop={(event) => { event.preventDefault(); if (dragging !== null && !state.busy) reorder(dragging, alias.id); setDragging(null); }}>
    <div className={styles.row}>
      <strong className={styles.name}>{alias.display_name}</strong>
      <Switch label={t("启用模型组")} checked={alias.enabled} disabled={state.busy} onChange={(enabled) => void state.save(alias.id, { ...aliasInput(alias), enabled })} />
      <Button size="small" disabled={state.busy} onClick={() => { setEditorError(null); setEditing({ id: alias.id, createdAt: alias.created_at_ms, input: aliasInput(alias) }); }}>{t("编辑")}</Button>
      <Button size="small" disabled={state.busy || index === 0} aria-label={t("上移")} onClick={() => move(index, -1)}>↑</Button>
      <Button size="small" disabled={state.busy || index === state.aliases.length - 1} aria-label={t("下移")} onClick={() => move(index, 1)}>↓</Button>
      <Button size="small" disabled={state.busy || tests.cancelling.has(alias.id) || (!alias.enabled && !tests.running.has(alias.id))} onClick={() => void (tests.running.has(alias.id) ? tests.cancel(alias.id) : tests.test(alias.id)).then(state.refresh)}>{tests.running.has(alias.id) ? t("取消测试") : t("测试")}</Button>
      <Button size="small" disabled={state.busy || tests.running.has(alias.id)} onClick={() => { setDeleteError(null); setDeleting(alias); }}>{t("删除")}</Button>
    </div>
    <p className={styles.summary}>{alias.targets.map((target) => `${target.enabled ? "" : "○ "}${sourceLabels.get(sourceId(target.source)) || t("来源不可用")}`).join(" → ")}</p>
    {alias.description && <small className={styles.description}>{alias.description}</small>}
    {state.aliasMetricsStatus === "ready" && state.metrics.filter((metrics) => metrics.alias_id === alias.id).map((metrics) => <p key={metrics.alias_id} className={styles.summary}>{t("累计 {calls} 次调用 · {attempts} 次上游尝试 · {switches} 次模型切换 · {succeeded} 次成功 · {failed} 次未完成", { calls: metrics.calls, attempts: metrics.attempts, switches: metrics.switches, succeeded: metrics.succeeded, failed: metrics.failed })}</p>)}
    <CursorModelTestResult compact state={tests.results.get(alias.id)} testing={tests.testing.has(alias.id)} />
  </div></Card> }))];
  return <>
    <PageActions><Button ref={settingsOpener} disabled={state.busy || !state.settings} onClick={(event) => { keyboardSettingsVisit.current = event.nativeEvent.isTrusted && event.detail === 0 && event.currentTarget === event.currentTarget.ownerDocument.activeElement; setSettingsError(null); setSettingsOpen(true); }}>{t("模型组设置")}</Button>
      <Button ref={newOpener} variant="primary" disabled={state.busy || state.loading} onClick={(event) => { keyboardNewVisit.current = event.nativeEvent.isTrusted && event.detail === 0 && event.currentTarget === event.currentTarget.ownerDocument.activeElement; setEditorError(null); setEditing({ id: null, input: { display_name: "", description: "", enabled: true, sticky: true, return_mode: "new_sessions", targets: [] } }); }}>{t("新建模型组")}</Button></PageActions>
    <PageContent title={t("模型组")} sections={sections} />
    {settingsOpen && state.settings && <AliasSettingsEditor settings={state.settings} busy={state.busy} error={settingsError} returnFocus={keyboardSettingsVisit.current ? () => visibleOpener(settingsOpener.current) : undefined} onClose={closeSettings} onSave={(settings) => { setSettingsError(null); void state.saveSettings(settings, setSettingsError).then((saved) => { if (saved) closeSettings(); }); }} />}
    {editing && <AliasEditor key={editing.id || "new"} initial={editing.input} accepted={acceptedEditorAlias} readAccepted={readEditorAlias} options={options} busy={state.busy} error={editorError} returnFocus={editing.id === null && keyboardNewVisit.current ? () => visibleOpener(newOpener.current) : undefined} onClose={closeEditor} onSave={(input) => { setEditorError(null); void state.save(editing.id, input, setEditorError).then((saved) => { if (saved) closeEditor(); }); }} />}
    <DestructiveConfirm open={!!deleting} busy={state.busy} title={t("删除模型组？")} onCancel={closeDeletion} onConfirm={confirmDeletion}>
      {deleting?.display_name}
      {!state.busy && deleteError && <p className={styles.deleteError} role="alert">{deleteError}</p>}
    </DestructiveConfirm>
  </>;
}
