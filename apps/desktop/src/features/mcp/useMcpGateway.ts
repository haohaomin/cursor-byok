import { useCallback, useEffect, useRef, useState } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { api, type McpBackend, type McpBackendInput, type McpSettings, type McpSettingsInput } from "../../shared/api";
import { useMessage } from "../../shared/ui/message";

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
  // Bind a clicked backend's revision to that exact draft object. This
  // metadata never becomes part of a serialized management request.
  const inputRevisions = useRef(new WeakMap<McpBackendInput, string>());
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

  const save = async (input: McpSettingsInput) => {
    if (pending.current) return false;
    pending.current = true; setBusy(true); revision.current++;
    try { setSettings(await api.setMcpSettings(input)); setError(""); return true; }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); return false; }
    finally { pending.current = false; setBusy(false); }
  };
  const snapshot = () => ({ revision: settings?.revision ?? "", enabled: settings?.enabled ?? false, backends: settings?.backends.map(backendInput) ?? [] });
  const test = async (backend: McpBackendInput) => {
    const result = await api.testMcpBackend(backend);
    if (result.error) throw new Error(result.error);
    message(t("MCP 连接成功，共 {count} 个工具", { count: result.tools?.length ?? 0 }));
  };
  return { settings, error, reading, busy, refresh, test,
    captureBackendInput: (backend: McpBackend) => {
      const input = backendInput(backend);
      if (settings) inputRevisions.current.set(input, settings.revision);
      return input;
    },
    // An existing editor without its captured revision must fail closed.
    confirmedRevisionFor: (input: McpBackendInput) => input.id
      ? inputRevisions.current.get(input) ?? null : undefined,
    saveBackend: (input: McpBackendInput, confirmedRevision?: string | null) => {
      const next = snapshot();
      if (input.id && !next.backends.some((backend) => backend.id === input.id)) {
        setError(t("该 MCP 后端已不存在，未保存修改。"));
        return Promise.resolve(false);
      }
      // A form opened before a pending refresh is still based on its original
      // revision, including credentials which are intentionally not in the view.
      if (confirmedRevision !== undefined && next.revision !== confirmedRevision) {
        setError("MCP settings changed; reload settings before saving again");
        return Promise.resolve(false);
      }
      next.backends = input.id ? next.backends.map((b) => b.id === input.id ? input : b) : [...next.backends, input];
      return save(next);
    },
    remove: (id: string, confirmedRevision: string) => {
      const next = snapshot();
      if (next.revision !== confirmedRevision || !next.backends.some((backend) => backend.id === id)) {
        setError("MCP settings changed; reload settings before saving again");
        return Promise.resolve(false);
      }
      next.backends = next.backends.filter((b) => b.id !== id);
      return save(next);
    },
    enable: (enabled: boolean) => save({ ...snapshot(), enabled }),
    rotate: () => save({ ...snapshot(), rotate_token: true }),
  };
}
