import { autoUpdate, computePosition, flip, offset, shift, size } from "@floating-ui/dom";
import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { firstMatchingComboOption, matchingComboOptions } from "./comboOptions";
import { VirtualList } from "../virtual/VirtualList";
import type { VirtualListApi } from "../virtual/virtualTypes";
import { Icon, type IconProps } from "./Icon";
import { chevronDownIcon } from "./icons";
import styles from "./Select.module.scss";
import { useKeepAliveContext } from "keepalive-for-react";

export type SelectOption = { value: string; label: string; icon?: IconProps["icon"]; iconSrc?: string };

export function Select({ value, options, disabled, ariaLabel, describeSelectedValue, ariaDescribedBy, unavailableValueLabel, ariaInvalid, fullOptionLabels, onChange }: { value: string; options: SelectOption[]; disabled?: boolean; ariaLabel: string; describeSelectedValue?: boolean; ariaDescribedBy?: string; unavailableValueLabel?: string; ariaInvalid?: boolean; fullOptionLabels?: boolean; onChange: (value: string) => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const listApi = useRef<VirtualListApi | null>(null);
  const menuId = useId();
  const [open, setOpen] = useState(false);
  // An open menu can receive a fresh catalog; a numeric position can then
  // refer to an unrelated option.
  const [activeValue, setActiveValue] = useState<string | null>(null);
  const [keyboardFeedback, setKeyboardFeedback] = useState<{ value: string; label: string; index: number; total: number } | null>(null);
  const [position, setPosition] = useState({ left: 0, top: 0, width: 0, maxHeight: 280 });
  const selected = options.find((option) => option.value === value);
  const activeIndex = options.findIndex((option) => option.value === activeValue);
  const cache = useKeepAliveContext();
  // Controls without a KeepAlive owner have an empty default cache key;
  // they must still work independently of the Settings/router context.
  const routeAvailable = !cache._cacheKey || cache.active;
  const expanded = open && !disabled && routeAvailable;
  const selectedValueId = describeSelectedValue && !open ? `${menuId}-selected-value` : undefined;
  // Keep explicitly linked help while the committed-value description changes.
  const describedBy = [selectedValueId, ariaDescribedBy].filter(Boolean).join(" ") || undefined;
  const estimatedCharsPerLine = Math.max(1, Math.floor((Math.max(position.width, 120) - 32) / 10));
  const estimatedMenuHeight = fullOptionLabels
    ? options.reduce((height, option) => height + Math.max(30, Math.ceil(option.label.length / estimatedCharsPerLine) * 16 + 10), 0)
    : options.length * 30;

  useLayoutEffect(() => {
    // Browser history does not necessarily fire outside-pointer/focus events.
    // Retire the popup without selecting anything or refocusing a hidden page.
    if (!routeAvailable && open) setOpen(false);
  }, [routeAvailable, open]);

  useLayoutEffect(() => {
    if (!expanded || !button.current || !menu.current) return;
    return autoUpdate(button.current, menu.current, () => void computePosition(button.current!, menu.current!, {
      placement: "bottom-start",
      middleware: [offset(5), flip({ padding: 10 }), shift({ padding: 10 }), size({ padding: 10, apply: ({ rects, availableHeight }) => setPosition((current) => ({ ...current, width: fullOptionLabels ? Math.min(Math.max(rects.reference.width, 360), Math.max(1, document.documentElement.clientWidth - 20)) : rects.reference.width, maxHeight: Math.max(120, availableHeight) })) })],
    }).then(({ x, y }) => setPosition((current) => ({ ...current, left: x, top: y }))));
  }, [expanded, fullOptionLabels]);
  useEffect(() => {
    if (expanded && activeIndex >= 0) listApi.current?.scrollToIndex(activeIndex);
  }, [activeIndex, expanded]);
  useEffect(() => {
    if (!fullOptionLabels || !expanded || activeIndex < 0 || keyboardFeedback?.value !== activeValue) return;
    // A wrapped option can be taller than its virtual estimate, especially when
    // wrapping from the first option to an unmeasured last option. Align again
    // after the newly mounted rows have been measured; never chase mouse hover.
    let frame = requestAnimationFrame(() => {
      listApi.current?.scrollToIndex(activeIndex);
      frame = requestAnimationFrame(() => listApi.current?.scrollToIndex(activeIndex));
    });
    return () => cancelAnimationFrame(frame);
  }, [activeIndex, activeValue, expanded, fullOptionLabels, keyboardFeedback]);
  // Announce a pending keyboard choice, not a committed value. The trigger
  // deliberately remains a button; aria-activedescendant is not valid on it.
  const feedback = expanded && keyboardFeedback && keyboardFeedback.value === activeValue
    && keyboardFeedback.label === options[activeIndex]?.label
    && keyboardFeedback.index === activeIndex && keyboardFeedback.total === options.length
    ? `${keyboardFeedback.label} (${keyboardFeedback.index + 1}/${keyboardFeedback.total})` : "";
  useLayoutEffect(() => {
    if (keyboardFeedback && !feedback) setKeyboardFeedback(null);
  }, [keyboardFeedback, feedback]);
  useEffect(() => {
    if (!open) return;
    if (disabled) {
      setOpen(false);
      return;
    }
    const outside = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Node) || button.current?.contains(target) || menu.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    // Tab leaves this composite naturally. Only discard the popup once focus
    // actually reaches something outside its trigger and portaled options.
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open, disabled]);

  const move = (step: number) => {
    if (!options.length) return;
    const current = open ? activeValue : value;
    const index = options.findIndex((option) => option.value === current);
    const next = index < 0 ? (step < 0 ? options.length - 1 : 0) : (index + step + options.length) % options.length;
    const pending = options[next];
    setActiveValue(pending.value);
    setKeyboardFeedback({ value: pending.value, label: pending.label, index: next, total: options.length });
    setOpen(true);
  };
  const choose = (option: SelectOption) => { onChange(option.value); setOpen(false); button.current?.focus(); };
  return <>
    <button ref={button} type="button" className={styles.trigger} aria-label={ariaLabel} aria-describedby={describedBy} aria-invalid={ariaInvalid} aria-haspopup="listbox" aria-controls={expanded ? menuId : undefined} aria-expanded={expanded} disabled={disabled} onClick={() => { const nextOpen = !open; setOpen(nextOpen); if (nextOpen) setActiveValue(selected?.value ?? options[0]?.value ?? null); }} onKeyDown={(event) => {
      if (event.key === "ArrowDown") { event.preventDefault(); move(1); }
      if (event.key === "ArrowUp") { event.preventDefault(); move(-1); }
      if (open && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
        const highlighted = options[activeIndex];
        if (highlighted) choose(highlighted);
      }
      if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); setOpen(false); }
    }}><span className={styles.optionContent}>{(selected?.icon || selected?.iconSrc) && <Icon icon={selected.icon} src={selected.iconSrc} />}<span id={selectedValueId}>{unavailableValueLabel ?? selected?.label ?? value}</span></span><Icon icon={chevronDownIcon} size="1.1em" className={[styles.dropdownIcon, expanded && styles.dropdownIconOpen].filter(Boolean).join(" ")} /></button>
    {/* Moving the pointer chooses a hover target; opening under a stationary
        cursor must not replace a pending keyboard choice. */}
    {expanded && createPortal(<div id={menuId} ref={menu} className={[styles.menu, styles.selectMenu, fullOptionLabels && styles.fullOptionLabels].filter(Boolean).join(" ")} role="listbox" onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setOpen(false); button.current?.focus(); } }} style={{ left: position.left, top: position.top, width: position.width }}>
      <VirtualList items={options} itemKey="value" estimatedItemHeight={30} onReady={(api) => { listApi.current = api; if (activeIndex >= 0) api.scrollToIndex(activeIndex); }} style={{ height: Math.min(estimatedMenuHeight, Math.max(30, position.maxHeight - 8)) }}>
        {(option) => <button type="button" role="option" aria-selected={option.value === value} data-active={option.value === activeValue || undefined} onMouseMove={() => { setKeyboardFeedback(null); setActiveValue(option.value); }} onClick={() => choose(option)}><span className={styles.optionContent}>{(option.icon || option.iconSrc) && <Icon icon={option.icon} src={option.iconSrc} />}<span>{option.label}</span></span></button>}
      </VirtualList>
    </div>, document.body)}
    <span className={styles.selectFeedback} aria-live="polite" aria-atomic="true">{feedback}</span>
  </>;
}

const FIRST_COMBO_OPTION = Symbol("first visible combobox option");

function visibleComboIndex(options: string[], activeValue: string | typeof FIRST_COMBO_OPTION | null) {
  if (activeValue === FIRST_COMBO_OPTION) return options.length ? 0 : -1;
  return typeof activeValue === "string" ? options.indexOf(activeValue) : -1;
}

export type ComboboxHandle = {
  openAll: () => void;
};

type ComboboxProps = {
  value: string;
  options?: string[];
  placeholder?: string;
  disabled?: boolean;
  append?: ReactNode;
  onChange: (value: string) => void;
};

export const Combobox = forwardRef<ComboboxHandle, ComboboxProps>(function Combobox({ value, options = [], placeholder, disabled, append, onChange }, ref) {
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const listApi = useRef<VirtualListApi | null>(null);
  const closeTimer = useRef<number | null>(null);
  const menuId = useId();
  const [open, setOpen] = useState(false);
  const [filtering, setFiltering] = useState(true);
  const [activeValue, setActiveValue] = useState<string | typeof FIRST_COMBO_OPTION | null>(null);
  const [position, setPosition] = useState({ left: 0, top: 0, width: 0, maxHeight: 280 });
  // A model ID is its exact string value; identical entries are one option.
  const choices = useMemo(() => [...new Set(options)], [options]);
  const filtered = useMemo(() => filtering ? matchingComboOptions(choices, value) : choices, [filtering, choices, value]);
  const active = visibleComboIndex(filtered, activeValue);
  const { active: routeActive, _cacheKey } = useKeepAliveContext();
  const routeAvailable = !_cacheKey || routeActive;
  const expanded = open && routeAvailable;
  const activeOptionId = expanded && active >= 0 ? `${menuId}-option-${active}` : undefined;
  const activeOptionNode = useRef<HTMLButtonElement | null>(null);
  // A virtual row may be evicted on scroll. Update the input from its actual
  // ref lifecycle rather than re-rendering the list (which would scroll back).
  const bindActiveOption = useCallback((element: HTMLButtonElement | null) => {
    const control = input.current;
    if (!control || !element || !activeOptionId) return;
    activeOptionNode.current = element;
    control.setAttribute("aria-activedescendant", activeOptionId);
    return () => {
      if (activeOptionNode.current !== element) return;
      activeOptionNode.current = null;
      if (control.getAttribute("aria-activedescendant") === activeOptionId) {
        control.removeAttribute("aria-activedescendant");
      }
    };
  }, [activeOptionId]);
  useLayoutEffect(() => {
    // The listbox lives in document.body, outside its hidden modal/page.
    // Retire the transient menu without committing a value on route departure.
    if (routeAvailable) return;
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    if (document.activeElement === input.current) input.current?.blur();
    setOpen(false);
    setActiveValue(null);
  }, [routeAvailable]);
  useLayoutEffect(() => {
    if (!expanded) return;
    if (activeValue === FIRST_COMBO_OPTION && filtered[0] !== undefined) setActiveValue(filtered[0]);
    // Losing a highlighted model is not permission to highlight its neighbor.
    else if (typeof activeValue === "string" && active < 0) setActiveValue(null);
  }, [expanded, active, activeValue, filtered]);

  useImperativeHandle(ref, () => ({
    openAll: () => {
      if (!routeAvailable) return;
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
      input.current?.focus();
      setFiltering(false);
      setActiveValue(choices[0] ?? FIRST_COMBO_OPTION);
      setOpen(true);
    },
  }), [choices, routeAvailable]);

  useLayoutEffect(() => {
    if (!expanded || !root.current || !menu.current) return;
    return autoUpdate(root.current, menu.current, () => void computePosition(root.current!, menu.current!, {
      placement: "bottom-start",
      middleware: [offset(6), flip({ padding: 12 }), shift({ padding: 12 }), size({ padding: 12, apply: ({ rects, availableHeight }) => setPosition((current) => ({ ...current, width: rects.reference.width, maxHeight: Math.max(160, availableHeight) })) })],
    }).then(({ x, y }) => setPosition((current) => ({ ...current, left: x, top: y }))));
  }, [expanded, filtered.length]);

  useEffect(() => () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
  }, []);
  useEffect(() => {
    if (!expanded) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node) && !menu.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [expanded]);
  useEffect(() => {
    if (expanded && active >= 0) listApi.current?.scrollToIndex(active);
  }, [active, expanded]);

  const openMenu = (browseAll = false) => {
    if (!routeAvailable || disabled || choices.length === 0) return;
    // A quick return to the input supersedes the previous blur's grace timer.
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    setFiltering(!browseAll);
    setOpen(true);
    const matching = browseAll ? choices : matchingComboOptions(choices, value);
    setActiveValue(matching.includes(value) ? value : matching[0] ?? FIRST_COMBO_OPTION);
  };
  const choose = (option: string) => { onChange(option); setOpen(false); input.current?.focus(); };
  const move = (step: number) => {
    if (!expanded) { openMenu(true); return; }
    if (!filtered.length) return;
    setActiveValue((current) => {
      const index = visibleComboIndex(filtered, current);
      return filtered[index < 0 ? 0 : (index + step + filtered.length) % filtered.length];
    });
  };
  return <div className={styles.comboRow}><div ref={root} className={styles.combo}>
    <input ref={input} value={value} placeholder={placeholder} disabled={disabled} role="combobox" aria-haspopup="listbox" aria-controls={expanded ? menuId : undefined} aria-expanded={expanded} aria-autocomplete="list" onFocus={() => { if (options.length) openMenu(); }} onBlur={() => { if (routeAvailable) closeTimer.current = window.setTimeout(() => setOpen(false), 100); }} onChange={(event) => { const query = event.target.value; setFiltering(true); onChange(query); setActiveValue(firstMatchingComboOption(choices, query) ?? FIRST_COMBO_OPTION); if (choices.length) setOpen(true); }} onKeyDown={(event) => {
      // IME candidate navigation/confirmation belongs to the input method,
      // including legacy processing keydowns without isComposing.
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      if (event.key === "ArrowDown") { event.preventDefault(); move(1); }
      if (event.key === "ArrowUp") { event.preventDefault(); move(-1); }
      if (event.key === "Enter" && expanded && filtered[active]) { event.preventDefault(); choose(filtered[active]); }
      if (event.key === "Escape" && expanded) { event.preventDefault(); event.stopPropagation(); setOpen(false); }
    }} />
    <button type="button" className={styles.comboToggle} disabled={disabled} aria-label={t("打开模型列表")} aria-expanded={expanded} tabIndex={-1} onMouseDown={(event) => event.preventDefault()} onClick={() => { if (expanded) setOpen(false); else if (routeAvailable) { input.current?.focus(); openMenu(true); } }}><Icon icon={chevronDownIcon} size="1.1em" className={[styles.dropdownIcon, expanded && styles.dropdownIconOpen].filter(Boolean).join(" ")} /></button>
    {expanded && createPortal(<div id={menuId} ref={menu} className={styles.menu} role="listbox" style={{ left: position.left, top: position.top, width: position.width }}>
      <VirtualList items={filtered} itemKey={(option) => option} estimatedItemHeight={30} onReady={(api) => { listApi.current = api; if (active >= 0) api.scrollToIndex(active); }} style={{ height: Math.min(filtered.length * 30, Math.max(30, position.maxHeight - 8)) }}>
        {(option, index) => <button id={`${menuId}-option-${index}`} ref={index === active ? bindActiveOption : undefined} type="button" role="option" aria-selected={option === value} data-active={index === active || undefined} onMouseEnter={() => setActiveValue(option)} onMouseDown={(event) => event.preventDefault()} onClick={() => choose(option)}>{option}</button>}
      </VirtualList>
    </div>, document.body)}
  </div>{append}</div>;
});

