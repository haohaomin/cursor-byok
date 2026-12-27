import { useCallback, useEffect, useRef, useState } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { api, type PluginDescriptor } from "../../shared/api";
import { appStore } from "../../shared/store/appStore";

// Closing and reopening a manager can join a refresh already in progress.
const requests = new Map<string, { createdAtMs: number; promise: Promise<void> }>();
export const resourceKey = (type: string, id: string) => JSON.stringify([type, id]);
const generationKey = (type: string, id: string, createdAtMs: number) => JSON.stringify([type, id, createdAtMs]);

async function refreshResource(pluginId: string, type: string, id: string, createdAtMs: number,
  canStart: () => boolean, onStarted: () => void) {
  const key = JSON.stringify([pluginId, type, id]);
  while (canStart()) {
    const pending = requests.get(key);
    if (pending && pending.createdAtMs !== createdAtMs) {
      // The endpoint is shared by generations; the old result does not belong to the new account.
      await pending.promise.catch(() => undefined);
      continue;
    }
    onStarted();
    if (pending) {
      await pending.promise;
      return;
    }
    const entry = { createdAtMs, promise: api.refreshPluginResource(pluginId, type, id) };
    requests.set(key, entry);
    entry.promise = entry.promise.finally(() => {
      if (requests.get(key) === entry) requests.delete(key);
    });
    await entry.promise;
    return;
  }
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

  const refresh = useCallback((type: string, id: string, createdAtMs: number, automatic = false) => {
    const pluginId = latest.current.plugin.id;
    const key = generationKey(type, id, createdAtMs);
    const canStart = () => canRead() && latest.current.plugin.id === pluginId &&
      (!automatic || !latest.current.paused) &&
      Boolean(appStore.getSnapshot().plugins.find((candidate) => candidate.id === pluginId)
        ?.resources.some((resource) => resource.type === type && resource.canRefresh &&
          resource.resources.some((item) => item.id === id && item.createdAtMs === createdAtMs)));
    return refreshResource(pluginId, type, id, createdAtMs, canStart, () => {
      seen.current.add(key);
      setErrors((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
    });
  }, []);

  const refreshNew = useCallback(async () => {
    if (running.current || !canRead() || latest.current.paused) return;
    running.current = true;
    try {
      while (canRead() && !latest.current.paused) {
        const target = appStore.getSnapshot().plugins.find((candidate) => candidate.id === latest.current.plugin.id)
          ?.resources.flatMap((resource) => resource.canRefresh
            ? resource.resources.map((item) => ({ type: resource.type, item })) : [])
          .find(({ type, item }) => !seen.current.has(generationKey(type, item.id, item.createdAtMs)));
        if (!target) break;
        const key = generationKey(target.type, target.item.id, target.item.createdAtMs);
        setPending(resourceKey(target.type, target.item.id));
        try {
          await refresh(target.type, target.item.id, target.item.createdAtMs, true);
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
    resource.resources.map((item) => generationKey(resource.type, item.id, item.createdAtMs))));
  return { pending, errors: Object.entries(errors).filter(([key]) => currentKeys.has(key)), refresh };
}
