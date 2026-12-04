import { useEffect, useRef, useState } from "react";
import { api, type ImageGenerationSettings } from "../../shared/api";
import { useMessage } from "../../shared/ui/message";

export function useImageGenerationSettings() {
  const message = useMessage();
  const [saved, setSaved] = useState<ImageGenerationSettings | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [saving, setSaving] = useState(false);
  const mounted = useRef(false);
  const pending = useRef(false);
  useEffect(() => {
    mounted.current = true;
    let active = true;
    void api.imageGenerationSettings().then((settings) => {
      if (active) { setSaved(settings); setEnabled(settings.enabled); }
    }).catch((cause: unknown) => {
      if (active) message(cause instanceof Error ? cause.message : String(cause));
    });
    return () => { active = false; mounted.current = false; };
  }, [message]);
  const save = async () => {
    if (!saved || saved.enabled === enabled || pending.current) return;
    pending.current = true;
    setSaving(true);
    try {
      const settings = await api.setImageGenerationSettings({ enabled });
      if (mounted.current) {
        setSaved(settings);
        setEnabled(settings.enabled);
        message(t("生图设置已保存，下次发起 Agent 请求时生效"));
      }
    } catch (cause) {
      if (mounted.current) message(cause instanceof Error ? cause.message : String(cause));
    } finally {
      pending.current = false;
      if (mounted.current) setSaving(false);
    }
  };
  return { enabled, saving, loaded: saved !== null, changed: saved !== null && saved.enabled !== enabled,
    onChange: setEnabled, onSave: () => void save() };
}
