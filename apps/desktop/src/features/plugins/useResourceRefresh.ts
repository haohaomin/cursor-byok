import { useCallback, useEffect, useRef, useState } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { api, type PluginDescriptor } from "../../shared/api";
import { appStore } from "../../shared/store/appStore";

// Closing and reopening a manager can join a refresh already in progress.
const requests = new Map<string, Promise<void>>();
export const resourceKey = (type: string, id: string) => JSON.stringify([type, id]);

function refreshResource(pluginId: string, type: string, id: string) {
  const key = JSON.stringify([pluginId, type, id]);
  const pending = requests.get(key);
  if (pending) return pending;
  const request = api.refreshPluginResource(pluginId, type, id).finally(() => requests.delete(key));
  requests.set(key, request);
  return request;
}

/** Refresh each account once per open manager; poll only local presentation data. */
export function useResourceRefresh(plugin: PluginDescriptor, paused: boolean) {
  const { active } = useKeepAliveContext();
  const [visible, setVisible] = useState(document.visibilityState === "visible");
  const [pending, setPending] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const latest = useRef({ plugin, active, visible, paused });
  latest.current = { plugin, active, visible, paused };
  const mounted = useRef(false);
  const running = useRef(false);
  const seen = useRef(new Set<string>());
  const snapshot = useRef<Promise<void> | null>(null);
  const canRead = () => mounted.current && latest.current.active && latest.current.visible
    && document.visibilityState === "visible";

  useEffect(() => {
    mounted.current = true;
    const onVisibility = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      mounted.current = false;
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  const readSnapshot = useCallback(() => {
    if (!canRead()) return Promise.resolve();
    if (!snapshot.current) {
      snapshot.current = appStore.refreshPlugins().finally(() => { snapshot.current = null; });
    }
    return snapshot.current;
  }, []);

  const refresh = useCallback((type: string, id: string) => {
    const key = resourceKey(type, id);
    seen.current.add(key);
    setErrors((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
    return refreshResource(latest.current.plugin.id, type, id);
  }, []);

  const refreshNew = useCallback(async () => {
    if (running.current || !canRead() || latest.current.paused) return;
    running.current = true;
    try {
      while (canRead() && !latest.current.paused) {
        const target = latest.current.plugin.resources.flatMap((resource) => resource.canRefresh
          ? resource.resources.map((item) => ({ type: resource.type, item })) : [])
          .find(({ type, item }) => !seen.current.has(resourceKey(type, item.id)));
        if (!target) break;
        const key = resourceKey(target.type, target.item.id);
        setPending(key);
        try {
          await refresh(target.type, target.item.id);
        } catch (cause) {
          // A retained hidden view cleans up effects but still owns this receipt.
          setErrors((current) => ({
            ...current,
            [key]: `${target.item.displayName}: ${cause instanceof Error ? cause.message : String(cause)}`,
          }));
        } finally {
          setPending(null);
        }
        // Let a submitted refresh finish saving credentials, even if the UI hides.
        // No further request starts while hidden or after this manager closes.
        // A read started before the quota update cannot be its confirmation.
        await snapshot.current;
        await readSnapshot();
      }
    } finally {
      running.current = false;
    }
  }, [readSnapshot, refresh]);

  useEffect(() => { void refreshNew(); }, [active, visible, paused, plugin.resources, refreshNew]);

  useEffect(() => {
    if (!active || !visible) return;
    void readSnapshot();
    const timer = window.setInterval(() => void readSnapshot(), 5000);
    return () => window.clearInterval(timer);
  }, [active, visible, readSnapshot]);

  const currentKeys = new Set(plugin.resources.flatMap((resource) =>
    resource.resources.map((item) => resourceKey(resource.type, item.id))));
  return { pending, errors: Object.entries(errors).filter(([key]) => currentKeys.has(key)), refresh };
}
