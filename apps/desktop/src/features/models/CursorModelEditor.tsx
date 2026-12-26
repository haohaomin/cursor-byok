import { useEffect, useMemo, useRef, useState } from "react";
import type { ModelInput, ModelType } from "../../shared/api";
import { usePresetModelMetadata } from "./usePresetModelMetadata";
import { defaultCustomHeadersText } from "../../shared/utils/modelDefaults";
import { modelPresets, presetEndpoint, trimTrailingSlash, type ModelPreset } from "../../shared/utils/modelPresets";
import { Button } from "../../shared/ui/Button";
import { Checkbox } from "../../shared/ui/Checkbox";
import { FormField, SecretTextInput, TextInput } from "../../shared/ui/FormControls";
import { JsonEditor } from "../../shared/ui/JsonEditor";
import { ModelSelect, type ModelSelectOption } from "../../shared/ui/ModelSelect";
import { Combobox, Select, type ComboboxHandle } from "../../shared/ui/Select";
import { Switch } from "../../shared/ui/Switch";
import { claudeIcon, openAiIcon } from "../../shared/ui/icons";
import { SystemPromptField } from "./SystemPromptField";
import { CursorPresetChips } from "./CursorPresetChips";
import { parseCursorTokenLimit, type CursorTokenLimitEdit, type CursorTokenLimitField } from "./cursorTokenLimitDrafts";
import styles from "./CursorSettings.module.scss";

export type CursorModelDraft = {
  providerId: string;
  model: ModelInput;
  tokenLimitEdits: Partial<Record<CursorTokenLimitField, CursorTokenLimitEdit>>;
  openAIExtraParamsText: string;
  customHeadersText: string;
  anthropicExtraParamsText: string;
};

export const emptyCursorModelDraft = (): CursorModelDraft => ({
  providerId: "builtin/openai",
  model: {
    sort_order: 0,
    display_name: "",
    group_name: null,
    type: "openai",
    base_url: "",
    use_full_url: false,
    api_key: "",
    tooltip_data: "",
    model_id: "",
    reasoning_effort: null,
    openai_endpoint: "/v1/responses",
    openai_extra_params_enabled: false,
    openai_extra_params: {},
    custom_headers_enabled: false,
    strip_images: false,
    custom_headers: {},
    anthropic_extra_params_enabled: false,
    anthropic_extra_params: {},
    context_window_tokens: null,
    max_completion_tokens: null,
    anthropic_max_tokens: null,
    anthropic_thinking_effort: "xhigh",
    thinking_budget_tokens: null,
    system_prompt_enabled: false,
    system_prompt: "",
    system_prompt_position: "after",
  },
  tokenLimitEdits: {},
  openAIExtraParamsText: "{}",
  customHeadersText: defaultCustomHeadersText,
  anthropicExtraParamsText: "{}",
});

export function CursorModelEditor({ draft, modelOptions, discovering, onChange: commit, onDiscover, onBatchAdd, batchAdding = false, channelName, discoverySourceRevision }: {
  draft: CursorModelDraft;
  modelOptions: string[];
  discovering: boolean;
  onChange: (draft: CursorModelDraft) => void;
  onDiscover: () => Promise<boolean>;
  onBatchAdd?: (modelIds: string[]) => Promise<boolean>;
  batchAdding?: boolean;
  channelName?: string;
  discoverySourceRevision?: number;
}) {
  const manualBatchChoice = useRef(false);
  // Changing the discovery source starts a new selection. An empty response
  // from the same source must not silently opt a manual selection back in.
  useEffect(() => {
    manualBatchChoice.current = false;
  }, [draft.model.type, draft.model.base_url, draft.model.api_key, draft.model.custom_headers_enabled, draft.customHeadersText]);
  const modelCombobox = useRef<ComboboxHandle>(null);
  const editorFocusRevision = useRef(0);
  const [completedDiscovery, setCompletedDiscovery] = useState<{
    trigger: HTMLButtonElement;
    focusRevision: number;
  } | null>(null);
  const [deferredOptions, setDeferredOptions] = useState<string[] | null>(null);
  const canOpenDiscovery = deferredOptions === modelOptions && modelOptions.length > 0;
  const protocolPreferences = useRef<Partial<Record<ModelType, { baseUrl: string; modelId: string; setting: string | null }>>>({});
  const [selectedDiscoveredModels, setSelectedDiscoveredModels] = useState<string[]>([]);
  const manualBatchRevision = useRef<number | null>(null);
  useEffect(() => {
    // Revealing a cached React Activity re-runs its effects. The actual page
    // advances this source revision only when its discovery connection changes;
    // an unchanged revision must retain the user's manually selected IDs.
    const manuallyChosen = discoverySourceRevision === undefined
      ? manualBatchChoice.current : manualBatchRevision.current === discoverySourceRevision;
    if (!manuallyChosen) setSelectedDiscoveredModels(modelOptions);
  }, [modelOptions, discoverySourceRevision]);
  useEffect(() => {
    if (deferredOptions && deferredOptions !== modelOptions) setDeferredOptions(null);
  }, [deferredOptions, modelOptions]);
  useEffect(() => {
    if (!completedDiscovery || discovering) return;
    setCompletedDiscovery(null);
    if (modelOptions.length === 0) return;
    const { trigger, focusRevision } = completedDiscovery;
    const { activeElement, body } = trigger.ownerDocument;
    // Disabling the clicked button can move focus to body even if the user waits.
    if (editorFocusRevision.current === focusRevision && (activeElement === trigger || activeElement === body)) {
      modelCombobox.current?.openAll();
    } else {
      setDeferredOptions(modelOptions);
    }
  }, [completedDiscovery, discovering, modelOptions]);
  const setModel = (patch: Partial<ModelInput>) => onChange({ ...draft, model: { ...draft.model, ...patch } });
  const setType = (type: ModelType) => {
    const previousType = draft.model.type;
    if (type === previousType) return;
    // Remember inactive fields only inside this editor, not in the payload
    // for the other protocol or a different connection/model.
    const baseUrl = trimTrailingSlash(draft.model.base_url.trim());
    const modelId = draft.model.model_id.trim();
    protocolPreferences.current[previousType] = {
      baseUrl, modelId,
      setting: previousType === "openai" ? draft.model.openai_endpoint : draft.model.anthropic_thinking_effort,
    };
    // 切换协议类型时，若当前地址命中某预设的另一协议端点，自动换到该预设对应协议的端点，
    // 避免出现「类型是 Anthropic、URL 却是 OpenAI chat/completions」的错配
    const preset = modelPresets.find((candidate) => {
      const endpoint = presetEndpoint(candidate, previousType);
      return endpoint && trimTrailingSlash(endpoint.baseUrl) === baseUrl;
    });
    const endpoint = preset ? presetEndpoint(preset, type) : null;
    const remembered = protocolPreferences.current[type];
    const nextBaseUrl = trimTrailingSlash(endpoint?.baseUrl ?? baseUrl);
    const restored = remembered && remembered.baseUrl === nextBaseUrl && remembered.modelId === modelId
      ? remembered.setting : undefined;
    onChange({
      ...draft,
      providerId: `builtin/${type}`,
      model: {
        ...draft.model,
        type,
        ...(endpoint ? {
          base_url: endpoint.baseUrl,
          use_full_url: endpoint.useFullUrl,
          custom_headers_enabled: endpoint.customHeaders !== null,
          custom_headers: endpoint.customHeaders ? { ...endpoint.customHeaders } : {},
        } : {}),
        openai_endpoint: type === "openai" ? (restored || endpoint?.openaiEndpoint || draft.model.openai_endpoint || "/v1/responses") : "",
        anthropic_thinking_effort: type === "anthropic"
          ? (restored === undefined ? draft.model.anthropic_thinking_effort ?? "xhigh" : restored) : null,
      },
      customHeadersText: endpoint?.customHeaders ? JSON.stringify(endpoint.customHeaders, null, 2) : draft.customHeadersText,
    });
  };
  const tokenLimitField = (field: CursorTokenLimitField, label: string, hint: string, placeholder: string) => {
    const edit = draft.tokenLimitEdits[field];
    const update = (next: CursorTokenLimitEdit) => onChange({
      ...draft, tokenLimitEdits: { ...draft.tokenLimitEdits, [field]: next },
    });
    return <FormField key={field} label={label} hint={hint}>
      <TextInput type="number" min={1} step={1} placeholder={placeholder}
        value={edit?.value ?? draft.model[field] ?? ""}
        aria-invalid={edit !== undefined && parseCursorTokenLimit(edit) === undefined ? true : undefined}
        onInput={({ currentTarget }) => update({ value: currentTarget.value, badInput: currentTarget.validity.badInput })}
        onKeyDown={(event) => {
          // A remounted number input cannot display its previous incomplete
          // text. Explicit deletion can clear the retained invalid draft.
          if (!event.nativeEvent.isComposing && edit?.badInput && (event.key === "Backspace" || event.key === "Delete")
            && event.currentTarget.value === "" && !event.currentTarget.validity.badInput) {
            update({ value: "", badInput: false });
          }
        }} />
    </FormField>;
  };
  const canDiscover = Boolean(draft.model.base_url.trim() && draft.model.api_key.trim());
  const { onChange, rememberPreset } = usePresetModelMetadata(draft, commit);
  // 选中预设后，把该服务商已知的模型 id 并入下拉，方便直接选（仍可用「获取模型」发现）
  const presetModelOptions = modelPresets
    .filter((preset) => {
      const endpoint = presetEndpoint(preset, draft.model.type);
      return endpoint && trimTrailingSlash(endpoint.baseUrl) === trimTrailingSlash(draft.model.base_url.trim());
    })
    .flatMap((preset) => preset.models.map((item) => item.model_id));
  const combinedOptions = [...new Set([...modelOptions, ...presetModelOptions])];
  const eligibleBatch = useMemo(() => {
    const available = new Set(modelOptions);
    return selectedDiscoveredModels.filter(id => available.has(id));
  }, [modelOptions, selectedDiscoveredModels]);
  const batchOptions: ModelSelectOption[] = modelOptions.map((model_id) => ({
    value: model_id,
    label: model_id,
    group: t("已发现模型"),
  }));
  const discoverModels = async (trigger: HTMLButtonElement) => {
    setDeferredOptions(null);
    if (canOpenDiscovery) {
      modelCombobox.current?.openAll();
      return;
    }
    const focusRevision = editorFocusRevision.current;
    if (await onDiscover()) setCompletedDiscovery({ trigger, focusRevision });
  };
  const automaticNote = useRef<string | null>(null);
  const applyPreset = (preset: ModelPreset) => {
    const endpoint = presetEndpoint(preset, draft.model.type);
    if (!endpoint) return;
    const first = preset.models[0];
    const usePresetNote = !draft.model.tooltip_data.trim() || draft.model.tooltip_data === automaticNote.current;
    automaticNote.current = usePresetNote ? preset.name : null;
    // 切到别家服务商时清空 API Key（不同家的 Key 不能串用）；同一家内切换协议则保留
    const currentBase = trimTrailingSlash(draft.model.base_url.trim());
    const sameProvider = [preset.endpoints.anthropic, preset.endpoints.openai]
      .filter((candidate): candidate is NonNullable<typeof candidate> => candidate !== null)
      .some((candidate) => trimTrailingSlash(candidate.baseUrl) === currentBase);
    const tokenLimitEdits = { ...draft.tokenLimitEdits };
    const presetLimits: Partial<Pick<ModelInput, CursorTokenLimitField>> = {};
    const outputField = draft.model.type === "openai" ? "max_completion_tokens" : "anthropic_max_tokens";
    if (first?.context_window_tokens != null) {
      presetLimits.context_window_tokens = first.context_window_tokens;
      delete tokenLimitEdits.context_window_tokens;
    }
    if (first?.max_output_tokens != null) {
      presetLimits[outputField] = first.max_output_tokens;
      delete tokenLimitEdits[outputField];
    }
    onChange({
      ...draft,
      tokenLimitEdits,
      model: {
        ...draft.model,
        base_url: endpoint.baseUrl,
        use_full_url: endpoint.useFullUrl,
        openai_endpoint: draft.model.type === "openai" ? endpoint.openaiEndpoint : draft.model.openai_endpoint,
        custom_headers_enabled: endpoint.customHeaders !== null,
        custom_headers: endpoint.customHeaders ? { ...endpoint.customHeaders } : {},
        api_key: sameProvider ? draft.model.api_key : "",
        model_id: first?.model_id ?? draft.model.model_id,
        display_name: first?.display_name ?? draft.model.display_name,
        tooltip_data: usePresetNote ? preset.name : draft.model.tooltip_data,
        ...presetLimits,
      },
      customHeadersText: endpoint.customHeaders ? JSON.stringify(endpoint.customHeaders, null, 2) : draft.customHeadersText,
    });
    rememberPreset(preset);
  };
  const requestUrlPlaceholder = draft.model.use_full_url
    ? draft.model.type === "anthropic"
      ? "https://api.anthropic.com/v1/messages"
      : draft.model.openai_endpoint === "/v1/chat/completions"
        ? "https://api.openai.com/v1/chat/completions"
        : "https://api.openai.com/v1/responses"
    : draft.model.type === "anthropic"
      ? "https://api.anthropic.com"
      : "https://api.openai.com";

  const urlHint = [
    draft.model.use_full_url ? t("系统会原样使用此地址，不追加或修改请求路径。") : t("系统会根据请求协议自动追加标准端点路径。"),
    draft.model.type === "openai" && draft.model.openai_endpoint === "/v1/responses"
      ? t("使用 wss:// 地址启用 WebSocket；服务端须支持 Responses WebSocket。https:// 地址继续使用 HTTP。") : "",
  ].filter(Boolean).join(" ");

  const providerOptions = [
    { value: "builtin/openai", label: "OpenAI", icon: openAiIcon },
    { value: "builtin/anthropic", label: "Anthropic", icon: claudeIcon },
  ];
  const setProvider = (providerId: string) => {
    if (providerId === "builtin/openai") setType("openai");
    if (providerId === "builtin/anthropic") setType("anthropic");
  };

  return <div className={styles.editor} onFocusCapture={() => { editorFocusRevision.current++; }}>
    {channelName ? <p>{t("连接设置由渠道「{name}」统一管理。", { name: channelName })}</p> : <CursorPresetChips type={draft.model.type} baseUrl={draft.model.base_url} onPick={applyPreset} />}
    <div className={styles.grid}>
      {!channelName && <>
      <FormField label={t("模型类型")}><Select ariaLabel={t("模型类型")} value={draft.providerId} options={providerOptions} onChange={setProvider} /></FormField>
      {draft.model.type === "openai" && <FormField label={t("请求协议")} hint={t("只决定请求与响应的格式，不会改变请求地址。")}> <Select ariaLabel={t("请求协议")} value={draft.model.openai_endpoint} options={[
        { value: "/v1/responses", label: "Responses API" },
        { value: "/v1/chat/completions", label: "Chat Completions API" },
      ]} onChange={(openai_endpoint) => setModel({ openai_endpoint })} /></FormField>}

      <div className={styles.urlField}>
        <FormField label={draft.model.use_full_url ? t("完整请求 URL") : t("服务器地址")} hint={urlHint}> <TextInput placeholder={requestUrlPlaceholder} value={draft.model.base_url} onChange={(event) => setModel({ base_url: event.target.value })} /></FormField>
        <Checkbox checked={draft.model.use_full_url} label={t("使用完整请求地址")} onChange={(use_full_url) => setModel({ use_full_url })} />
      </div>
      <FormField label="API Key" hint={t("访问模型服务所需的密钥。")}> <SecretTextInput placeholder="sk-xxxxxx" autoComplete="off" value={draft.model.api_key} onChange={(event) => setModel({ api_key: event.target.value })} /></FormField>

      </>}
      <FormField label={t("模型名称")} hint={t("可以直接输入模型标识，也可以读取接口返回的模型列表。")}><Combobox ref={modelCombobox} value={draft.model.model_id} options={combinedOptions} placeholder="gpt-5" append={<Button className={styles.discoverButton} disabled={discovering || !canDiscover} aria-label={canOpenDiscovery ? `${t("打开模型列表")}: ${t("已发现模型")}` : undefined} onClick={(event) => void discoverModels(event.currentTarget)}>{discovering ? t("获取中…") : canOpenDiscovery ? t("已发现模型") : t("获取模型")}</Button>} onChange={(model_id) => setModel({ model_id })} /></FormField>
      {onBatchAdd && batchOptions.length > 1 && <div className={`${styles.fullWidth} ${styles.batchModels}`}>
        <ModelSelect
          label={t("选择要添加的模型")}
          options={batchOptions}
          mode="multiple"
          value={eligibleBatch}
          onChange={(ids) => { manualBatchChoice.current = true; manualBatchRevision.current = discoverySourceRevision ?? null; setSelectedDiscoveredModels(ids); }}
          disabled={batchAdding}
        />
        <Button
          size="small"
          disabled={batchAdding || eligibleBatch.length === 0}
          onClick={() => void onBatchAdd(eligibleBatch)}
        >
          {batchAdding ? t("正在添加…") : t("批量添加 {count} 个模型", { count: eligibleBatch.length })}
        </Button>
      </div>}
      <FormField label={t("显示名称")} hint={t("仅用于界面展示，不会改变发送给模型服务的模型名称。")}> <TextInput placeholder={draft.model.model_id.trim() || t("例如：主力模型")} value={draft.model.display_name} onChange={(event) => setModel({ display_name: event.target.value })} /></FormField>
      <FormField className={styles.fullWidth} label={t("备注")} hint={t("显示在 Cursor 模型说明中。")}> <TextInput placeholder={draft.model.model_id.trim() || t("请输入模型备注")} value={draft.model.tooltip_data} onChange={(event) => { automaticNote.current = null; setModel({ tooltip_data: event.target.value }); }} /></FormField>

      <FormField className={styles.fullWidth} label={t("移除图片输入")} hint={t("为不支持图片的文本模型移除当前对话历史中的图片；原始会话数据仍会保留。")}> <Checkbox checked={draft.model.strip_images} label={t("仅向此模型发送文本内容")} onChange={(strip_images) => setModel({ strip_images })} /></FormField>

      {tokenLimitField("context_window_tokens", t("上下文窗口 Token"), t("配置后优先使用自定义上下文；留空时使用默认值。"), t("留空使用默认值"))}
      {draft.model.type === "openai" ? <>
        {tokenLimitField("max_completion_tokens", t("最大输出 Token"), t("留空时使用默认值。"), t("留空使用默认值"))}
        <FormField label={t("推理强度")}> <Select ariaLabel={t("推理强度")} value={draft.model.reasoning_effort ?? ""} options={effortOptions(true)} onChange={(value) => setModel({ reasoning_effort: value || null })} /></FormField>
      </> : <>
        {tokenLimitField("anthropic_max_tokens", t("最大输出 Token"), t("留空时使用默认值。"), t("留空使用默认值"))}
        <FormField label={t("思考强度")}> <Select ariaLabel={t("思考强度")} value={draft.model.anthropic_thinking_effort ?? "xhigh"} options={effortOptions(false)} onChange={(anthropic_thinking_effort) => setModel({ anthropic_thinking_effort })} /></FormField>
        {tokenLimitField("thinking_budget_tokens", t("思考预算 Token"), t("留空时使用 adaptive thinking。"), t("留空使用默认值"))}
      </>}

      <SystemPromptField model={draft.model} onChange={setModel} />

      {!channelName && <ToggleJsonField
        label={t("自定义 Headers")}
        enabled={draft.model.custom_headers_enabled}
        text={draft.customHeadersText}
        onEnabledChange={(custom_headers_enabled) => setModel({ custom_headers_enabled })}
        onTextChange={(customHeadersText) => onChange({ ...draft, customHeadersText })}
      />}
      {draft.model.type === "openai" ? <ToggleJsonField
        label={t("OpenAI 额外参数")}
        preserveJsonTokens
        enabled={draft.model.openai_extra_params_enabled}
        text={draft.openAIExtraParamsText}
        onEnabledChange={(openai_extra_params_enabled) => setModel({ openai_extra_params_enabled })}
        onTextChange={(openAIExtraParamsText) => onChange({ ...draft, openAIExtraParamsText })}
      /> : <ToggleJsonField
        label={t("Anthropic 额外参数")}
        preserveJsonTokens
        enabled={draft.model.anthropic_extra_params_enabled}
        text={draft.anthropicExtraParamsText}
        onEnabledChange={(anthropic_extra_params_enabled) => setModel({ anthropic_extra_params_enabled })}
        onTextChange={(anthropicExtraParamsText) => onChange({ ...draft, anthropicExtraParamsText })}
      />}
    </div>
  </div>;
}

function ToggleJsonField({ label, enabled, text, preserveJsonTokens, onEnabledChange, onTextChange }: {
  label: string;
  enabled: boolean;
  text: string;
  preserveJsonTokens?: boolean;
  onEnabledChange: (enabled: boolean) => void;
  onTextChange: (text: string) => void;
}) {
  return <div className={`${styles.fullWidth} ${styles.jsonOption}`}>
    <label><span>{label}</span><Switch label={label} checked={enabled} onChange={onEnabledChange} /></label>
    {enabled && <JsonEditor ariaLabel={label} value={text} onChange={onTextChange} preserveJsonTokens={preserveJsonTokens} />}
  </div>;
}

function effortOptions(optional: boolean) {
  return [
    ...(optional ? [{ value: "", label: t("不设置") }] : []),
    ...(optional ? [{ value: "none", label: t("不传入") }] : []),
    { value: "low", label: "Low" },
    { value: "medium", label: "Medium" },
    { value: "high", label: "High" },
    { value: "xhigh", label: "Extra High" },
    { value: "max", label: "Max" },
  ];
}
