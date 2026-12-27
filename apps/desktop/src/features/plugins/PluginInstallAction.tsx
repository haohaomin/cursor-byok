import { useRef, useState } from "react";
import { api, type PluginDirectorySelection } from "../../shared/api";
import { appStore } from "../../shared/store/appStore";
import { Button } from "../../shared/ui/Button";
import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";
import { useMessage } from "../../shared/ui/message";

export function PluginInstallAction({ disabled, onBusyChange, directoryHint }: {
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
  directoryHint?: string;
}) {
  const addButton = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [replacement, setReplacement] = useState<{ selection: PluginDirectorySelection; id: string; name: string } | null>(null);
  const [error, setError] = useState("");
  const message = useMessage();
  const changeBusy = (value: boolean) => { setBusy(value); onBusyChange(value); };

  const install = async (selection: PluginDirectorySelection, id?: string) => {
    const result = await api.installPlugin(selection, id);
    if (result.status === "exists") {
      setReplacement({ selection: { ...selection, ticket: result.ticket }, id: result.id, name: result.name });
    } else if (result.status === "busy") {
      throw new Error(t("插件正在使用，请在当前操作完成后重试"));
    } else {
      setReplacement(null);
      await appStore.refreshPlugins();
      message(result.replaced ? t("插件已替换，已保存账号保留") : t("插件已安装"));
    }
  };
  const choose = async () => {
    if (busy || disabled) return;
    changeBusy(true);
    setError("");
    try {
      const path = await api.pickPluginDirectory();
      if (path) await install(path);
    } catch (cause) {
      message(cause instanceof Error ? cause.message : String(cause), { duration: 5000 });
    } finally { changeBusy(false); }
  };
  const replace = async () => {
    if (!replacement || busy) return;
    changeBusy(true);
    setError("");
    try { await install(replacement.selection, replacement.id); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { changeBusy(false); }
  };

  return <>
    <Button ref={addButton} disabled={disabled || busy} onClick={() => void choose()} aria-description={directoryHint}>
      {busy ? t("正在安装插件…") : t("添加插件")}
    </Button>
    <ConfirmDialog open={replacement !== null} title={t("替换插件")} busy={busy}
      returnFocus={() => {
        // The asynchronous preview may have blurred its disabled opener.
        const target = addButton.current;
        return target?.isConnected && !target.disabled && target.getClientRects().length ? target : null;
      }}
      confirmLabel={t("替换")}
      onCancel={() => { if (!busy) { setReplacement(null); setError(""); } }}
      onConfirm={() => void replace()}>
      <p>{t("已安装 {name}。替换插件文件并保留已保存的账号？", { name: replacement?.name ?? "" })}</p>
      {error && <p role="alert">{error}</p>}
    </ConfirmDialog>
  </>;
}
