import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Alias, type AliasInput, type AliasSettingsPatch } from "../../shared/api";
import { useKeepAliveContext } from "keepalive-for-react";

import { appStore, useAppStore } from "../../shared/store/appStore";

export function aliasInput(alias: Alias): AliasInput {
  return { display_name: alias.display_name, description: alias.description, enabled: alias.enabled,
    sticky: alias.sticky, return_mode: alias.return_mode, targets: alias.targets.map((target) => ({ ...target })) };
}

export function useAliases() {
  const {
    aliases, aliasConfigStatus, aliasMetrics: metrics, aliasMetricsStatus,
    aliasMetricsError, aliasSettings: settings,
  } = useAppStore();
  const { active } = useKeepAliveContext();
  const revision = useRef(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    const current = ++revision.current;
    setLoading(true);
    try {
      await appStore.refreshAliases();
      if (current !== revision.current) return;
      setError(null);
    }
    catch (cause) { if (current === revision.current) setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { if (current === revision.current) setLoading(false); }
  }, []);
  useEffect(() => { if (active) void refresh(); return () => { revision.current += 1; }; }, [refresh, active]);
  const mutate = async (operation: () => Promise<void>, onError?: (message: string) => void) => {
    revision.current += 1; setLoading(false); setBusy(true);
    try { await operation(); setError(null); return true; }
    catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setError(message);
      onError?.(message);
      return false;
    }
    finally { setBusy(false); }
  };
  return { aliases, settings, metrics, aliasConfigStatus, aliasMetricsStatus, aliasMetricsError, loading, busy, error, refresh,
    saveSettings: (changes: AliasSettingsPatch, onError?: (message: string) => void) => mutate(async () => { appStore.updateAliasSettings(await api.patchAliasSettings(changes)); }, onError),
    save: (id: string | null, input: AliasInput, onError?: (message: string) => void) => mutate(async () => {
      const saved = id ? await api.updateAlias(id, input) : await api.createAlias(input);
      appStore.updateAliases((current) => id ? current.map((alias) => alias.id === id ? saved : alias) : [...current, saved]);
    }, onError),
    remove: (id: string, onError: (message: string) => void) => mutate(async () => { await api.deleteAlias(id); appStore.updateAliases((current) => current.filter((alias) => alias.id !== id)); }, onError),
    reorder: (ids: string[]) => mutate(async () => { const aliases = await api.reorderAliases(ids); appStore.updateAliases(() => aliases); }),
  };
}
