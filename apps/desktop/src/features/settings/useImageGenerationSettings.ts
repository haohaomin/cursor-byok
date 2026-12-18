import { useEffect, useRef, useState } from "react";
import { api, type ImageGenerationSettings } from "../../shared/api";
import { useMessage } from "../../shared/ui/message";

export function useImageGenerationSettings() {
  const message = useMessage();
  const [saved, setSaved] = useState<ImageGenerationSettings | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [directory, setDirectory] = useState("");
  const [keepOriginals, setKeepOriginals] = useState(false);
  const [saving, setSaving] = useState(false);
  const mounted = useRef(false);
  const pending = useRef(false);
  useEffect(() => {
    mounted.current = true;
    let active = true;
    void api.imageGenerationSettings().then((settings) => {
      if (active) { setSaved(settings); setEnabled(settings.enabled); setDirectory(settings.output_directory); setKeepOriginals(settings.keep_originals); }
    }).catch((cause: unknown) => {
      if (active) message(cause instanceof Error ? cause.message : String(cause));
    });
    return () => { active = false; mounted.current = false; };
  }, [message]);
  const outputDirectory = directory.replaceAll("\\", "/");
  const changed = saved !== null && (saved.enabled !== enabled || saved.keep_originals !== keepOriginals || saved.output_directory !== outputDirectory);
  const invalid = saved !== null && outputDirectory.split("/").some((part) =>
    !part || part.trim() !== part || part.endsWith(".") || /[\u0000-\u001f\u007f-\u009f:<>"|?*]/u.test(part)
    || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])\s*(\.|$)/i.test(part)
    || new TextEncoder().encode(part).length > 255
  );
  const save = async () => {
    if (!changed || invalid || pending.current) return;
    pending.current = true;
    setSaving(true);
    try {
      const settings = await api.setImageGenerationSettings({ enabled, output_directory: outputDirectory, keep_originals: keepOriginals });
      if (mounted.current) {
        setSaved(settings);
        setEnabled(settings.enabled); setDirectory(settings.output_directory); setKeepOriginals(settings.keep_originals);
        message(t("生图设置已保存，下次发起 Agent 请求时生效"));
      }
    } catch (cause) {
      if (mounted.current) message(cause instanceof Error ? cause.message : String(cause));
    } finally {
      pending.current = false;
      if (mounted.current) setSaving(false);
    }
  };
  return {
    keepOriginals, onKeepOriginalsChange: setKeepOriginals,
    enabled, directory, invalid, saving, loaded: saved !== null, changed,
    onChange: setEnabled, onDirectoryChange: setDirectory, onSave: () => void save(),
  };
}
