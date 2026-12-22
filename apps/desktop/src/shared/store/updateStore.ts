import { useSyncExternalStore } from "react";
import { api } from "../api";
import {
  checkForUpdate,
  hasNativeAppLifecycle,
  installUpdate,
  type AppUpdate,
} from "../native/appLifecycle";

export type UpdateSnapshot = {
  availableVersion: string | null;
  checking: boolean;
  installing: boolean;
};

let snapshot: UpdateSnapshot = {
  availableVersion: null,
  checking: false,
  installing: false,
};
let availableUpdate: AppUpdate | null = null;
let pendingCheck: Promise<string | null> | null = null;
let pendingInstall: Promise<void> | null = null;
const listeners = new Set<() => void>();

function update(patch: Partial<UpdateSnapshot>) {
  snapshot = { ...snapshot, ...patch };
  listeners.forEach((listener) => listener());
}

async function replaceAvailableUpdate(next: AppUpdate | null) {
  // A timer/focus check can finish while Settings is using the native update.
  // Let that install release its handle before publishing a replacement.
  while (pendingInstall) await pendingInstall.catch(() => {});
  const previous = availableUpdate;
  availableUpdate = next;
  update({ availableVersion: next?.version ?? null });
  if (previous && previous !== next) await previous.close();
}

export const updateStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  getSnapshot: () => snapshot,

  async check(): Promise<string | null> {
    if (!hasNativeAppLifecycle()) return null;
    if (pendingCheck) return pendingCheck;
    update({ checking: true });
    pendingCheck = (async () => {
      const next = await checkForUpdate();
      await replaceAvailableUpdate(next);
      return next?.version ?? null;
    })();
    try {
      return await pendingCheck;
    } finally {
      pendingCheck = null;
      update({ checking: false });
    }
  },

  async checkAutomatically(): Promise<string | null> {
    const version = await this.check();
    return version && await api.claimUpdateNotice(version) ? version : null;
  },

  async install(): Promise<void> {
    if (pendingInstall) return pendingInstall;
    const current = availableUpdate;
    if (!current) return;
    const installing = Promise.resolve().then(() => installUpdate(current)).finally(() => {
      pendingInstall = null;
      update({ installing: false });
    });
    pendingInstall = installing;
    update({ installing: true });
    return installing;
  },
};

export function useUpdateStore(): UpdateSnapshot {
  return useSyncExternalStore(updateStore.subscribe, updateStore.getSnapshot);
}
