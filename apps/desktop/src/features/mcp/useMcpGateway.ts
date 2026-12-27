import { useCallback, useEffect, useRef, useState } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { api, type McpBackend, type McpBackendInput, type McpSettings, type McpSettingsInput } from "../../shared/api";
import { useMessage } from "../../shared/ui/message";

// The settings API returns this message when its compare-and-swap fails.
export const staleSettingsError = "MCP settings changed; reload settings before saving again";

export function backendInput(backend: McpBackend): McpBackendInput {
  return { id: backend.id, name: backend.name, url: backend.url, enabled: backend.enabled };
}

export function useMcpGateway() {
  const { active } = useKeepAliveContext();
  const message = useMessage();
  const [settings, setSettings] = useState<McpSettings | null>(null);
  const [error, setError] = useState("");
  const [reading, setReading] = useState(true);
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  const pending = useRef(false);
  const refresh = useCallback(async () => {
    if (pending.current) return;
    const current = ++revision.current;
    setReading(true);
    try {
      const next = await api.mcpSettings();
      if (current === revision.current) { setSettings(next); setError(""); }
    } catch (cause) { if (current === revision.current) setError(String(cause)); }
    finally { if (current === revision.current) setReading(false); }
  }, []);
  useEffect(() => { if (active) void refresh(); return () => { revision.current++; }; }, [active, refresh]);

  const saveReceipt = async (input: McpSettingsInput) => {
    if (pending.current) return null;
    pending.current = true; setBusy(true); revision.current++;
    try {
      const saved = await api.setMcpSettings(input);
      setSettings(saved); setError(""); return saved;
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); return null; }
    finally { pending.current = false; setBusy(false); }
  };
  const save = (input: McpSettingsInput) => saveReceipt(input).then(Boolean);
  const snapshot = () => ({ revision: settings?.revision ?? "", enabled: settings?.enabled ?? false, backends: settings?.backends.map(backendInput) ?? [] });
  const test = async (backend: McpBackendInput) => {
    const result = await api.testMcpBackend(backend);
    if (result.error) throw new Error(result.error);
    message(t("MCP 连接成功，共 {count} 个工具", { count: result.tools?.length ?? 0 }));
  };
  return { settings, error, reading, busy, refresh, test,
    saveBackend: (input: McpBackendInput, confirmedRevision: string | undefined) => {
      const next = snapshot();
      if (input.id && !next.backends.some((backend) => backend.id === input.id)) {
        setError(t("该 MCP 后端已不存在，未保存修改。"));
        return Promise.resolve(false);
      }
      // A form opened before a pending refresh is still based on its original
      // revision, including credentials which are intentionally not in the view.
      if (input.id && next.revision !== confirmedRevision) {
        setError(staleSettingsError);
        return Promise.resolve(false);
      }
      next.backends = input.id ? next.backends.map((b) => b.id === input.id ? input : b) : [...next.backends, input];
      return save(next);
    },
    remove: (id: string, confirmedRevision: string) => {
      const next = snapshot();
      if (next.revision !== confirmedRevision || !next.backends.some((backend) => backend.id === id)) {
        setError(staleSettingsError);
        return Promise.resolve(false);
      }
      next.backends = next.backends.filter((b) => b.id !== id);
      return save(next);
    },
    enable: (enabled: boolean) => save({ ...snapshot(), enabled }),
    rotate: (confirmedRevision: string) => {
      const next = snapshot();
      if (!settings || next.revision !== confirmedRevision) {
        setError(staleSettingsError);
        return Promise.resolve(null);
      }
      return saveReceipt({ ...next, rotate_token: true });
    },
  };
}
