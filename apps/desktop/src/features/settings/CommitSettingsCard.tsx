import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { api, ApiRequestError, pluginText, type CommitSettingsPatch, type CommitSettingsView } from "../../shared/api";
import { commitPromptLocale } from "../../i18n/runtime";
import { useI18n } from "../../i18n/store";
import { appStore, useAppStore } from "../../shared/store/appStore";
import { Button } from "../../shared/ui/Button";
import { Modal } from "../../shared/ui/Modal";
import { ModelSelect } from "../../shared/ui/ModelSelect";
import { distinguishCommitModelChoices, type CommitModelOption } from "./commitModelChoiceIdentity";
import { claudeIcon, flatColorOrganizationIcon, openAiIcon } from "../../shared/ui/icons";
import { TitledCard } from "../../shared/ui/TitledCard";
import { useMessage } from "../../shared/ui/message";
import controls from "../../shared/ui/Controls.module.scss";
import { modelProviderName } from "../../shared/utils/modelProvider";
import styles from "./CommitSettingsCard.module.scss";

function errorText(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}

export function CommitSettingsCard() {
  const { active: pageActive } = useKeepAliveContext();
  const { models, plugins, aliases } = useAppStore();
  const { locale } = useI18n();
  const message = useMessage();
  const [view, setView] = useState<CommitSettingsView | null>(null);
  const confirmedView = useRef<CommitSettingsView | null>(null);
  const [loadPhase, setLoadPhase] = useState<"loading" | "ready" | "failed">("loading");
  const [readAttempt, setReadAttempt] = useState(0);
  const retryingRead = useRef(false);
  // undefined is the ordinary clean editor; an explicit empty string is Direct.
  const [modelDraft, setModelDraft] = useState<string | undefined>(undefined);
  const [editing, setEditing] = useState(false);
  const [savingModel, setSavingModel] = useState(false);
  const [promptOpen, setPromptOpen] = useState(false);
  // Undefined follows the confirmed prompt; null explicitly restores the
  // dynamic built-in prompt, and a string is an explicit typed draft.
  const [promptDraft, setPromptDraft] = useState<string | null | undefined>(undefined);
  const [savingPrompt, setSavingPrompt] = useState(false);
  const saveRequest = useRef<Promise<CommitSettingsView> | null>(null);
  const localeSyncRequest = useRef<Promise<CommitSettingsView> | null>(null);
  const saveRevision = useRef(0);

  useEffect(() => {
    let active = true;
    setLoadPhase("loading");
    void (async () => {
      // A previous automatic language sync can still be writing after the
      // display language changes. Read only once all earlier writes settle.
      while (active) {
        const pending = saveRequest.current ?? localeSyncRequest.current;
        if (!pending) break;
        await pending.catch(() => undefined);
      }
      if (!active) return;
      const revision = saveRevision.current;
      const current = () => active && revision === saveRevision.current;
      let didLoad = false;
      try {
        const loaded = await api.commitSettings(locale);
        if (!current()) return;
        didLoad = true;
        confirmedView.current = loaded;
        setView(loaded);
        setLoadPhase("ready");
        const promptLocale = commitPromptLocale(locale);
        if (!loaded.prompt.trim() && loaded.prompt_locale !== promptLocale) {
          const request = api.patchCommitSettings({ prompt_locale: promptLocale }, locale);
          localeSyncRequest.current = request;
          try {
            const saved = await request;
            if (current()) {
              confirmedView.current = saved;
              setView(saved);
            }
          } finally {
            if (localeSyncRequest.current === request) localeSyncRequest.current = null;
          }
        }
      } catch (cause) {
        if (current()) {
          if (!didLoad) setLoadPhase("failed");
          message(errorText(cause));
        }
      } finally {
        if (active) retryingRead.current = false;
      }
    })();
    return () => {
      active = false;
    };
  }, [locale, message, readAttempt]);

  const retryRead = () => {
    if (view || loadPhase !== "failed" || retryingRead.current) return;
    retryingRead.current = true;
    setLoadPhase("loading");
    setReadAttempt((attempt) => attempt + 1);
  };

  const modelOptions = useMemo(() => {
    const options: CommitModelOption[] = [{ value: "", label: t("直连"), group: "Cursor" }];
    for (const [index, model] of models.entries()) {
      options.push({
        value: model.model_hash,
        label: model.display_name && model.display_name !== model.model_id
          ? `${model.display_name}（${model.model_id}）`
          : model.display_name || model.model_id,
        group: modelProviderName(model),
        icon: model.type === "anthropic" ? claudeIcon : openAiIcon,
        cataloguePosition: index + 1,
      });
    }
    for (const plugin of plugins) {
      for (const provider of plugin.providers) {
        if (!provider.configured) continue;
        const group = pluginText(provider.displayName, locale) || plugin.name;
        for (const model of provider.models.filter((model) => model.enabled)) {
            options.push({
            value: model.id,
            label: model.displayName,
            group,
            iconSrc: model.icon || undefined,
            icon: model.icon ? undefined : flatColorOrganizationIcon,
          });
        }
      }
    }
    const modelHashes = new Set(models.map((model) => model.model_hash));
    for (const alias of aliases) {
      const hasTarget = alias.targets.some(({ enabled, source }) => enabled && (source.type === "api"
        ? source.model_hash !== null && modelHashes.has(source.model_hash)
        // Keep the server's structural compatibility for plugin members.
        : typeof source.model_id === "string"));
      if (alias.enabled && hasTarget) {
        options.push({ value: alias.id, label: alias.display_name, group: t("模型组"), icon: flatColorOrganizationIcon });
      }
    }
    return distinguishCommitModelChoices(options);
  }, [locale, models, plugins, aliases]);

  const unavailableLabel = t("模型不可用");
  const currentModelDraft = modelDraft ?? view?.model_id ?? "";
  const draftUnavailable = !modelOptions.some((option) => option.value === currentModelDraft);
  const draftOptions = draftUnavailable
    ? [...modelOptions, { value: currentModelDraft, label: unavailableLabel, group: "Cursor" }]
    : modelOptions;

  const persist = useCallback(async (patch: CommitSettingsPatch) => {
    if (saveRequest.current) return null;
    saveRevision.current += 1;
    // An explicit save (notably restoring the default prompt) must not be
    // followed by an older automatic language write.
    const request = (async () => {
      await localeSyncRequest.current?.catch(() => undefined);
      return api.patchCommitSettings(patch, locale);
    })();
    saveRequest.current = request;
    try {
      const saved = await request;
      // A read that began before this confirmed write must not undo its result.
      saveRevision.current += 1;
      confirmedView.current = saved;
      setView(saved);
      return saved;
    } finally {
      saveRequest.current = null;
    }
  }, [locale]);

  const editModel = useCallback(() => {
    if (!view) return;
    setModelDraft(undefined);
    setEditing(true);
  }, [view]);

  const cancelModelEdit = useCallback(() => {
    setModelDraft(undefined);
    setEditing(false);
  }, []);

  const saveModel = useCallback(async () => {
    const confirmed = confirmedView.current;
    if (!view || !confirmed) return;
    const selected = modelDraft ?? confirmed.model_id;
    if (!modelOptions.some((option) => option.value === selected)) return;
    setSavingModel(true);
    try {
      const saved = await persist({ model_id: selected });
      if (saved) {
        setModelDraft(undefined);
        setEditing(false);
      }
    } catch (cause) {
      if (cause instanceof ApiRequestError && cause.status === 409 && cause.code === "commit_model_unavailable") {
        message(t("所选模型不可用，请重新选择。"));
        void appStore.refresh();
      } else {
        message(errorText(cause));
      }
    } finally {
      setSavingModel(false);
    }
  }, [modelDraft, modelOptions, view, persist, message]);

  const openPrompt = useCallback(() => {
    if (!pageActive || !view) return;
    setPromptDraft(undefined);
    setPromptOpen(true);
  }, [pageActive, view]);

  const savePrompt = useCallback(async () => {
    const confirmed = confirmedView.current;
    if (!pageActive || !view || !confirmed) return;
    // A clean editor uses the latest locally confirmed authority, even if
    // React has not yet rendered that receipt. Explicit edits keep their intent.
    const prompt = promptDraft === undefined ? confirmed.prompt : (promptDraft ?? "");
    setSavingPrompt(true);
    try {
      const saved = await persist({
        prompt: prompt.trim(),
        prompt_locale: commitPromptLocale(locale),
      });
      if (saved) {
        setPromptOpen(false);
        message(t("提示词设置已保存"));
      }
    } catch (cause) {
      message(errorText(cause));
    } finally {
      setSavingPrompt(false);
    }
  }, [pageActive, view, promptDraft, persist, locale, message]);

  const resetPrompt = useCallback(() => setPromptDraft(null), []);

  const selectedModelLabel = view
    ? modelOptions.find((option) => option.value === view.model_id)?.label ?? unavailableLabel
    : loadPhase === "failed" ? t("来源不可用") : t("加载中…");
  const action = editing ? (
    <div className={styles.actionGroup}>
      <Button size="small" disabled={savingModel} onClick={cancelModelEdit}>{t("取消")}</Button>
      <Button variant="primary" size="small" disabled={savingModel || draftUnavailable} onClick={() => void saveModel()}>
        {savingModel ? t("保存中…") : t("保存")}
      </Button>
    </div>
  ) : (
    <div className={styles.actionGroup}>
      {!view && loadPhase === "failed" && <Button size="small" onClick={retryRead}>{t("重试")}</Button>}
      <button type="button" className={styles.textButton} disabled={!view} onClick={openPrompt}>
        {t("提示词设置")}
      </button>
      <button type="button" className={styles.textButton} disabled={!view} onClick={editModel}>
        {t("编辑")}
      </button>
    </div>
  );

  return (
    <>
      <TitledCard title={t("Commit 提交代码模型设置")} action={action}>
        <div className={styles.content}>
          <div className={styles.row}>
            <div className={styles.details}>
              <strong>{t("生成模型")}</strong>
            </div>
            {editing ? <div className={styles.select} data-model-choice-prefixed={Boolean(modelOptions.find(option => option.value === modelDraft)?.identityPrefix) || undefined}>
              <ModelSelect
                mode="single"
                value={currentModelDraft}
                options={draftOptions}
                disabled={savingModel}
                label={t("生成模型")}
                onChange={setModelDraft}
              />
            </div> : <span className={styles.value}>{selectedModelLabel}</span>}
          </div>
        </div>
      </TitledCard>

      <Modal
        open={pageActive && promptOpen}
        title={t("提示词设置")}
        wide
        fullHeight
        busy={savingPrompt}
        onClose={() => setPromptOpen(false)}
        onSubmit={() => void savePrompt()}
        submitLabel={t("保存")}
        closeLabel={t("取消")}
        secondaryAction={
          <button type="button" className={controls.secondary} disabled={savingPrompt} onClick={resetPrompt}>
            {t("恢复默认")}
          </button>
        }
      >
        <textarea
          className={styles.promptEditor}
          value={(promptDraft === undefined ? (view?.prompt || null) : promptDraft) ?? view?.default_prompt ?? ""}
          disabled={savingPrompt}
          spellCheck={false}
          aria-label={t("提交信息提示词")}
          onChange={(event) => setPromptDraft(event.target.value)}
        />
      </Modal>
    </>
  );
}
