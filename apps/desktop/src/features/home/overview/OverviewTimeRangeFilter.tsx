import { autoUpdate, computePosition, flip, offset, shift, size } from "@floating-ui/dom";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import controls from "../../../shared/ui/Controls.module.scss";
import { Icon } from "../../../shared/ui/Icon";
import { ModelSelect, type ModelSelectOption } from "../../../shared/ui/ModelSelect";
import { TooltipTrigger } from "../../../shared/ui/TooltipTrigger";
import { refreshIcon } from "../../../shared/ui/icons";
import styles from "./OverviewTimeRangeFilter.module.scss";
import { isValidOverviewTimestamp } from "./overviewTimestamp";

import type { OverviewRangePreset } from "./presetRange";

export type QuickPreset = "four-hours" | "twenty-four-hours";

export function OverviewTimeRangeFilter({ value, quick, customOpen, customStart, customEnd, customRange, modelOptions, selectedModels, busy, onSelect, onQuickSelect, onCustomOpenChange, onCustomStartChange, onCustomEndChange, onSelectedModelsChange, onCustomApply, onRefresh }: {
  value: OverviewRangePreset;
  quick: QuickPreset | null;
  customOpen: boolean;
  customStart: string;
  customEnd: string;
  customRange: { startMs: number | null; endMs: number | null };
  modelOptions: ModelSelectOption[];
  selectedModels: string[];
  busy: boolean;
  onSelect: (value: Exclude<OverviewRangePreset, "custom">) => void;
  onQuickSelect: (durationMs: number) => void;
  onCustomOpenChange: (open: boolean) => void;
  onCustomStartChange: (value: string) => void;
  onCustomEndChange: (value: string) => void;
  onSelectedModelsChange: (value: string[]) => void;
  onCustomApply: () => void;
  onRefresh: () => void;
}) {
  const presets: Array<{ value: Exclude<OverviewRangePreset, "custom">; label: string }> = [
    { value: "hour", label: t("近1小时") },
    { value: "today", label: t("近1自然日") },
    { value: "ten-minutes", label: t("近10分钟") },
    { value: "week", label: t("近一周") },
    { value: "month", label: t("近一个月") },
  ];
  const quickPresets: Array<{ value: QuickPreset; label: string }> = [
    { value: "four-hours", label: t("近4小时") },
    { value: "twenty-four-hours", label: t("近24小时") },
  ];
  const customButton = useRef<HTMLButtonElement>(null);
  const compactSelect = useRef<HTMLSelectElement>(null);
  const rangeAnchor = useRef<HTMLDivElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(false);
  const popoverId = useId();
  const [position, setPosition] = useState({ left: 0, top: 0, width: 300, maxHeight: 480 });

  useLayoutEffect(() => {
    if (!customOpen) {
      if (restoreFocus.current) {
        const trigger = compactSelect.current?.getClientRects().length ? compactSelect.current : customButton.current;
        trigger?.focus({ preventScroll: true });
        restoreFocus.current = false;
      }
      return;
    }
    if (!rangeAnchor.current || !popover.current) return;
    // The portal is outside the trigger's tab order. Enter the dialog before its first Tab/Escape.
    popover.current.focus({ preventScroll: true });
    return autoUpdate(rangeAnchor.current, popover.current, () => void computePosition(rangeAnchor.current!, popover.current!, {
      placement: "bottom-end",
      middleware: [offset(5), flip({ padding: 10 }), shift({ padding: 10 }), size({
        padding: 10,
        apply: ({ availableHeight }) => setPosition((current) => ({
          ...current,
          maxHeight: Math.max(0, availableHeight),
        })),
      })],
    }).then(({ x, y }) => setPosition((current) => ({ ...current, left: x, top: y }))));
  }, [customOpen]);

  useEffect(() => {
    const dialog = popover.current;
    if (!customOpen || !dialog) return;
    const ownsFocus = (target: Node | null) => {
      if (!target) return false;
      if (dialog.contains(target)) return true;
      // The model selector owns a portaled menu. Its focused options and bulk controls
      // are still part of the range draft, although not DOM children of this dialog.
      return [...dialog.querySelectorAll('[aria-expanded="true"][aria-controls]')].some((trigger) =>
        trigger.getAttribute("aria-controls")?.split(/\s+/).some((id) => document.getElementById(id)?.contains(target)),
      );
    };
    let entered = ownsFocus(document.activeElement);
    const closeOnExternalFocus = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || !dialog.isConnected) return;
      if (ownsFocus(target)) entered = true;
      // Do not close merely on initial opening, or interfere with the range trigger's toggle.
      else if (entered && !rangeAnchor.current?.contains(target)) onCustomOpenChange(false);
    };
    document.addEventListener("focusin", closeOnExternalFocus);
    return () => document.removeEventListener("focusin", closeOnExternalFocus);
  }, [customOpen, onCustomOpenChange]);

  useEffect(() => {
    if (!customOpen) return;
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!rangeAnchor.current?.contains(target) && !popover.current?.contains(target)) {
        restoreFocus.current = false;
        onCustomOpenChange(false);
      }
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [customOpen, onCustomOpenChange]);

  const finish = (action: () => void) => {
    restoreFocus.current = true;
    action();
  };
  const cancel = () => finish(() => onCustomOpenChange(false));

  const { startMs: parsedStart, endMs: parsedEnd } = customRange;
  const customValid = isValidOverviewTimestamp(parsedStart) && isValidOverviewTimestamp(parsedEnd) && parsedStart < parsedEnd;
  const startIssue = !customStart.trim() ? "required" : !isValidOverviewTimestamp(parsedStart) ? "invalid" : null;
  const endIssue = !customEnd.trim() ? "required"
    : !isValidOverviewTimestamp(parsedEnd) ? "invalid"
    : isValidOverviewTimestamp(parsedStart) && !customValid ? "order" : null;
  const startId = popoverId + "-start";
  const endId = popoverId + "-end";
  return <div className={styles.root} aria-label={t("概览时间范围")}>
    <div ref={rangeAnchor}>
      <select
        ref={compactSelect}
        className={styles.compactSelect}
        aria-label={t("概览时间范围")}
        value={value === "custom" ? "applied-custom" : value}
        onChange={(event) => {
          const next = event.currentTarget.value;
          if (next === "custom") onCustomOpenChange(true);
          else {
            const preset = presets.find((item) => item.value === next);
            if (preset) onSelect(preset.value);
          }
        }}
      >
        {value === "custom" && <option value="applied-custom" hidden>{t("自定义")}</option>}
        {presets.map((preset) => <option key={preset.value} value={preset.value}>{preset.label}</option>)}
        <option value="custom">{t("自定义")}…</option>
      </select>
      <div className={styles.presets}>
        {presets.map((preset) => <button
          key={preset.value}
          type="button"
          aria-pressed={value === preset.value}
          onClick={() => onSelect(preset.value)}
        >{preset.label}</button>)}
        <button
          ref={customButton}
          type="button"
          aria-haspopup="dialog"
          aria-controls={customOpen ? popoverId : undefined}
          aria-expanded={customOpen}
          aria-pressed={value === "custom"}
          onClick={() => onCustomOpenChange(!customOpen)}
        >{t("自定义")}</button>
      </div>
    </div>
    <TooltipTrigger label={t("刷新")}><button className={controls.iconButton} aria-label={t("刷新")} disabled={busy} onClick={onRefresh}>
      <Icon className={busy ? controls.spin : ""} icon={refreshIcon} size="1.1em" />
    </button></TooltipTrigger>
    {customOpen && createPortal(<div
      id={popoverId}
      ref={popover}
      className={styles.popover}
      role="dialog"
      tabIndex={-1}
      aria-label={t("自定义概览筛选")}
      style={position}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          cancel();
        }
      }}
    >
      <div className={styles.quickPresets} aria-label={t("快捷时间范围")}>
        {quickPresets.map((preset) => <button
          key={preset.value}
          type="button"
          aria-pressed={quick === preset.value}
          onClick={() => finish(() => onQuickSelect(preset.value === "four-hours" ? 4 * 60 * 60_000 : 24 * 60 * 60_000))}
        >{preset.label}</button>)}
      </div>
      <div className={styles.timeField}>
        <label htmlFor={startId}>{t("开始时间")}</label>
        <input id={startId} type="text" placeholder={t("如：2026-08-23 09:00、1小时前")} value={customStart}
          aria-invalid={startIssue ? true : undefined} aria-describedby={startIssue ? startId + "-error" : undefined}
          onKeyDown={keepComposingEscape}
          onChange={(event) => onCustomStartChange(event.target.value)} />
        {startIssue && <p id={startId + "-error"} className={styles.fieldError}>{timeIssueText(startIssue)}</p>}
      </div>
      <div className={styles.timeField}>
        <label htmlFor={endId}>{t("结束时间")}</label>
        <input id={endId} type="text" placeholder={t("如：现在、2026-08-23 18:00")} value={customEnd}
          aria-invalid={endIssue ? true : undefined} aria-describedby={endIssue ? endId + "-error" : undefined}
          onKeyDown={keepComposingEscape}
          onChange={(event) => onCustomEndChange(event.target.value)} />
        {endIssue && <p id={endId + "-error"} className={styles.fieldError}>{timeIssueText(endIssue)}</p>}
      </div>
      <div className={styles.filterRow}><ModelSelect mode="multiple" label={t("模型")} value={selectedModels} options={modelOptions} onChange={onSelectedModelsChange} /></div>
      <div className={styles.popoverActions}>
        <button type="button" className={controls.secondary} onClick={cancel}>{t("取消")}</button>
        <button type="button" className={controls.primary} disabled={!customValid} onClick={() => finish(onCustomApply)}>{t("应用")}</button>
      </div>
    </div>, document.body)}
  </div>;
}

function keepComposingEscape(event: KeyboardEvent<HTMLInputElement>) {
  const { isComposing, keyCode } = event.nativeEvent;
  // Let the input method consume its own Escape without cancelling the range draft.
  if (event.key === "Escape" && (isComposing || keyCode === 229)) event.stopPropagation();
}

function timeIssueText(issue: "required" | "invalid" | "order"): string {
  switch (issue) {
    case "required": return t("请填写时间");
    case "invalid": return t("请输入有效的日期或时间");
    case "order": return t("结束时间必须晚于开始时间");
  }
}
