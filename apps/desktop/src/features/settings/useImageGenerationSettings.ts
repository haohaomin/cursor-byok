import { useCallback, useEffect, useRef, useState } from "react";
import { api, type ImageGenerationSettings } from "../../shared/api";
import { useMessage } from "../../shared/ui/message";

export function useImageGenerationSettings() {
  const message = useMessage();
  const [saved, setSaved] = useState<ImageGenerationSettings | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [directory, setDirectory] = useState("");
  const [keepOriginals, setKeepOriginals] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reading, setReading] = useState(true);
  const [readError, setReadError] = useState<string | null>(null);
  const mounted = useRef(false);
  const activeRead = useRef<symbol | null>(null);
  const pending = useRef(false);

  const load = useCallback(async () => {
    if (!mounted.current || activeRead.current !== null || pending.current) return;
    const read = Symbol();
    activeRead.current = read;
    setReading(true);
    setReadError(null);
    try {
      const settings = await api.imageGenerationSettings();
      if (activeRead.current !== read) return;
      setSaved(settings);
      setEnabled(settings.enabled);
      setDirectory(settings.output_directory);
      setKeepOriginals(settings.keep_originals);
    } catch (cause) {
      if (activeRead.current !== read) return;
      const error = cause instanceof Error ? cause.message : String(cause);
      setReadError(error);
      message(error);
    } finally {
      if (activeRead.current === read) {
        activeRead.current = null;
        setReading(false);
      }
    }
  }, [message]);

  useEffect(() => {
    mounted.current = true;
    // A retained page can resume after its save has already settled.
    setSaving(pending.current);
    void load();
    return () => { mounted.current = false; activeRead.current = null; };
  }, [load]);
  const loaded = saved !== null && !reading && readError === null;
  const outputDirectory = directory.replaceAll("\\", "/");
  const changed = saved !== null && (saved.enabled !== enabled || saved.keep_originals !== keepOriginals || saved.output_directory !== outputDirectory);
  const invalid = saved !== null && outputDirectory.split("/").some((part) =>
    !part || part.trim() !== part || part.endsWith(".") || /[\u0000-\u001f\u007f-\u009f:<>"|?*]/u.test(part)
    || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])\s*(\.|$)/i.test(part)
    || new TextEncoder().encode(part).length > 255
  );
  const save = async () => {
    if (!loaded || !changed || invalid || pending.current) return;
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
    enabled, directory, invalid, saving, loaded, changed, readError, onRetry: () => void load(),
    onChange: setEnabled, onDirectoryChange: setDirectory, onSave: () => void save(),
  };
}
