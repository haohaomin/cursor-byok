import { autoUpdate, computePosition, flip, offset, shift, size } from "@floating-ui/dom";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useKeepAliveContext } from "keepalive-for-react";
import { Icon, type IconProps } from "./Icon";
import { checkIcon, chevronDownIcon, windowCloseIcon } from "./icons";
import { VirtualList } from "../virtual/VirtualList";
import type { VirtualListApi } from "../virtual/virtualTypes";
import styles from "./ModelSelect.module.scss";

export type ModelSelectOption = {
  value: string;
  label: string;
  group: string;
  icon?: IconProps["icon"];
  iconSrc?: string;
};

type ModelSelectProps = {
  label: string;
  options: ModelSelectOption[];
  disabled?: boolean;
  emptyLabel?: string;
} & (
  | { mode: "single"; value: string; onChange: (value: string) => void }
  | { mode: "multiple"; value: string[]; onChange: (value: string[]) => void }
);

type MenuItem =
  | { kind: "group"; key: string; label: string; options: ModelSelectOption[] }
  | { kind: "option"; key: string; option: ModelSelectOption };

function groupedItems(options: ModelSelectOption[]): MenuItem[] {
  const groups = new Map<string, ModelSelectOption[]>();
  for (const option of options) {
    const group = groups.get(option.group);
    if (group) group.push(option);
    else groups.set(option.group, [option]);
  }
  return [...groups].flatMap(([group, groupOptions]) => [
    { kind: "group" as const, key: `group:${group}`, label: group, options: groupOptions },
    ...groupOptions.map((option) => ({ kind: "option" as const, key: `option:${option.value}`, option })),
  ]);
}

function GroupCheckbox({ label, options, selected, onChange }: {
  label: string;
  options: ModelSelectOption[];
  selected: Set<string>;
  onChange: (checked: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const selectedCount = options.filter((option) => selected.has(option.value)).length;
  const checked = selectedCount === options.length;
  const indeterminate = selectedCount > 0 && !checked;

  useEffect(() => {
    if (input.current) input.current.indeterminate = indeterminate;
  }, [indeterminate]);

  return <label className={styles.group}>
    <input
      ref={input}
      type="checkbox"
      checked={checked}
      aria-checked={indeterminate ? "mixed" : checked}
      onChange={(event) => onChange(event.target.checked)}
    />
    <span className={styles.checkbox} data-indeterminate={indeterminate || undefined} aria-hidden="true">
      {checked && <Icon icon={checkIcon} size="0.875em" />}
    </span>
    <span>{label}</span>
  </label>;
}

export function ModelSelect(props: ModelSelectProps) {
  const { active, _cacheKey } = useKeepAliveContext();
  // The draft selection is controlled by its owner, while the popup, virtual
  // focus and scroll state are transient. A cached inactive route must not
  // keep the picker portal or restore its abandoned menu on return.
  // A standalone picker has the default empty cache key.
  return _cacheKey && !active ? null : <RouteModelSelect {...props} />;
}

function RouteModelSelect(props: ModelSelectProps) {
  const { label, options, disabled, mode } = props;
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const firstOption = useRef<HTMLLabelElement>(null);
  const listbox = useRef<HTMLDivElement>(null);
  const listApi = useRef<VirtualListApi | null>(null);
  // null is not an option identity: the default direct route uses the empty string.
  const pendingFocus = useRef<string | null>(null);
  const menuId = useId();
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0, width: 220, maxHeight: 280 });
  const items = useMemo(() => groupedItems(options), [options]);
  const singleOptions = useMemo(() => items.flatMap((item) => item.kind === "option" ? [item.option] : []), [items]);
  const selected = useMemo(
    () => new Set(mode === "multiple" ? props.value : [props.value]),
    [mode, props.value],
  );

  useLayoutEffect(() => {
    if (!open || !root.current || !menu.current) return;
    return autoUpdate(root.current, menu.current, () => void computePosition(root.current!, menu.current!, {
      placement: "bottom-start",
      middleware: [offset(5), flip({ padding: 10 }), shift({ padding: 10 }), size({
        padding: 10,
        apply: ({ rects, availableHeight }) => setPosition((current) => ({
          ...current,
          width: rects.reference.width,
          maxHeight: Math.max(120, availableHeight),
        })),
      })],
    }).then(({ x, y }) => setPosition((current) => ({ ...current, left: x, top: y }))));
  }, [open]);

  const close = () => {
    pendingFocus.current = null;
    listApi.current = null;
    setOpen(false);
    trigger.current?.focus();
  };

  const optionRows = () => [...(listbox.current?.querySelectorAll<HTMLLabelElement>("[data-model-select-value]") ?? [])];
  const focusedOption = () => optionRows().find((row) => row === document.activeElement);
  const visibleOption = (row: HTMLLabelElement) => {
    const frame = listbox.current;
    if (!frame?.contains(row) || !row.isConnected) return false;
    const area = frame.getBoundingClientRect();
    const bounds = row.getBoundingClientRect();
    return bounds.height > 0 && bounds.top >= Math.max(0, area.top) - 1
      && bounds.bottom <= Math.min(window.innerHeight, area.bottom) + 1;
  };
  const finishPendingFocus = (row?: HTMLLabelElement) => {
    const value = pendingFocus.current;
    const frame = listbox.current;
    if (value === null || !frame?.contains(document.activeElement)) return false;
    const target = row ?? optionRows().find((option) => option.dataset.modelSelectValue === value);
    if (target?.dataset.modelSelectValue !== value || !visibleOption(target)) return false;
    target.focus({ preventScroll: true });
    if (document.activeElement !== target) return false;
    pendingFocus.current = null;
    return true;
  };
  const focusSingleOption = (value: string) => {
    // The virtual index includes provider headers, unlike the keyboard order.
    const index = items.findIndex((item) => item.kind === "option" && item.option.value === value);
    pendingFocus.current = index < 0 ? null : value;
    if (disabled || !listbox.current?.contains(document.activeElement)) {
      pendingFocus.current = null;
      return;
    }
    if (index < 0 || finishPendingFocus()) return;
    // Keep the keyboard in the list while a remote virtual row is mounted.
    listbox.current.focus({ preventScroll: true });
    listApi.current?.scrollToIndex(index);
    finishPendingFocus();
  };
  const bindSingleOption = (node: HTMLLabelElement | null) => {
    if (!node) return;
    if (node.dataset.modelSelectValue === pendingFocus.current) queueMicrotask(() => finishPendingFocus(node));
    const frame = node.closest<HTMLDivElement>('[role="listbox"]');
    return () => {
      if (document.activeElement !== node) return;
      // Wheel/drag (or an options update) can unmount a focused virtual row.
      // A ref refresh or a closed menu must not take focus back.
      queueMicrotask(() => {
        if (!node.isConnected && frame?.isConnected && frame === listbox.current && document.activeElement === document.body) {
          frame.focus({ preventScroll: true });
        }
      });
    };
  };
  const onSingleScroll = () => {
    if (pendingFocus.current !== null) { finishPendingFocus(); return; }
    const current = focusedOption();
    if (current && !visibleOption(current)) listbox.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (!open) return;
    if (mode === "single") {
      listbox.current?.focus({ preventScroll: true });
      if (singleOptions[0]) focusSingleOption(singleOptions[0].value);
    } else firstOption.current?.focus();
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!root.current?.contains(target) && !menu.current?.contains(target)) close();
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [open]);

  const summary = mode === "multiple"
    ? props.value.length === 0 ? props.emptyLabel ?? t("全部") : t("已选 {count} 项", { count: props.value.length })
    : options.find((option) => option.value === props.value)?.label ?? props.value;

  const choose = (option: ModelSelectOption) => {
    if (mode === "single") {
      if (disabled) return;
      props.onChange(option.value);
      close();
      return;
    }
    props.onChange(selected.has(option.value)
      ? props.value.filter((item) => item !== option.value)
      : [...props.value, option.value]);
  };

  const handleSingleKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const { key } = event;
    if (!["ArrowDown", "ArrowUp", "Home", "End", "Enter", " "].includes(key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (disabled || !singleOptions.length) return;
    const row = focusedOption();
    const active = singleOptions.findIndex((option) => option.value === (pendingFocus.current ?? row?.dataset.modelSelectValue));
    if (key === "Enter" || key === " ") {
      if (pendingFocus.current === null && active >= 0 && row && visibleOption(row)) choose(singleOptions[active]);
      return;
    }
    const last = singleOptions.length - 1;
    const down = key === "ArrowDown";
    let next = key === "Home" ? 0 : key === "End" ? last : -1;
    if (next < 0 && active >= 0) next = Math.max(0, Math.min(last, active + (down ? 1 : -1)));
    if (next < 0) {
      const visible = optionRows().filter(visibleOption);
      const value = (down ? visible[0] : visible.at(-1))?.dataset.modelSelectValue;
      next = singleOptions.findIndex((option) => option.value === value);
    }
    focusSingleOption(singleOptions[next < 0 ? (down ? 0 : last) : next].value);
  };

  const toggleGroup = (groupOptions: ModelSelectOption[], checked: boolean) => {
    if (mode !== "multiple") return;
    const groupValues = new Set(groupOptions.map((option) => option.value));
    props.onChange(checked
      ? [...props.value, ...groupOptions.filter((option) => !selected.has(option.value)).map((option) => option.value)]
      : props.value.filter((value) => !groupValues.has(value)));
  };

  const openMenu = () => {
    if (disabled) return;
    const width = root.current?.getBoundingClientRect().width;
    if (width) setPosition((current) => ({ ...current, width }));
    setOpen(true);
  };

  return <>
    <div ref={root} className={styles.target} data-open={open || undefined} data-disabled={disabled || undefined}>
      <button
        ref={trigger}
        type="button"
        className={styles.trigger}
        disabled={disabled}
        aria-label={t("筛选项：{label}，{summary}", { label, summary })}
        aria-haspopup="listbox"
        aria-controls={open ? menuId : undefined}
        aria-expanded={open}
        onClick={() => { if (open) close(); else openMenu(); }}
        onKeyDown={(event) => { if (event.key === "ArrowDown") { event.preventDefault(); openMenu(); } }}
      >
        <span>{label}</span><span className={styles.summary} aria-hidden="true">{summary}</span><Icon icon={chevronDownIcon} size="1.1em" />
      </button>
      {mode === "multiple" && props.value.length > 0 && <button
        type="button"
        className={styles.clear}
        disabled={disabled}
        aria-label={t("清除{label}筛选", { label })}
        onClick={() => props.onChange([])}
      ><Icon icon={windowCloseIcon} size="1.1em" /></button>}
    </div>
    {open && createPortal(<div
      id={menuId}
      ref={menu}
      className={styles.menu}
      aria-label={label}
      style={position}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
        if (event.key === "Tab") {
          // Return to the trigger synchronously so the browser's normal Tab
          // order (and an enclosing dialog's trap) reaches the adjacent control.
          if (mode === "single") { close(); return; }
          // A portaled menu owns focus while open, including its bulk actions.
          // The parent dialog's DOM-based focus trap cannot see this subtree.
          const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]):not([tabindex="-1"]), [tabindex="0"]')]
            .filter((element) => element.getClientRects().length > 0);
          if (controls.length) {
            event.preventDefault(); event.stopPropagation();
            const current = controls.indexOf(document.activeElement as HTMLElement);
            controls[(current + (event.shiftKey ? -1 : 1) + controls.length) % controls.length].focus();
          }
        }
        if (mode === "single") handleSingleKeys(event);
      }}
    >
      <div
        ref={mode === "single" ? listbox : undefined}
        className={styles.listFrame}
        role="listbox"
        tabIndex={mode === "single" ? -1 : undefined}
        onScrollCapture={mode === "single" ? onSingleScroll : undefined}
        onWheelCapture={mode === "single" ? (event) => { if (event.deltaY && !event.ctrlKey) pendingFocus.current = null; } : undefined}
        aria-label={label}
        aria-multiselectable={mode === "multiple" ? "true" : undefined}
        style={{ height: Math.min(items.length * 32, Math.max(32, position.maxHeight - (mode === "multiple" ? 45 : 0))) }}
      ><VirtualList
          items={items}
          itemKey="key"
          className={styles.list}
          style={{ height: "100%" }}
          estimatedItemHeight={32}
          overscan={4}
          onReady={mode === "single" ? (api) => {
            listApi.current = api;
            if (pendingFocus.current !== null) focusSingleOption(pendingFocus.current);
          } : undefined}
          empty={<div className={styles.empty}>{t("暂无选项")}</div>}
        >{(item, index) => item.kind === "group"
          ? mode === "multiple"
            ? <GroupCheckbox
                label={item.label}
                options={item.options}
                selected={selected}
                onChange={(checked) => toggleGroup(item.options, checked)}
              />
            : <div className={styles.groupLabel}>{item.label}</div>
          : <label
              ref={mode === "single" ? bindSingleOption : index === 1 ? firstOption : undefined}
              className={styles.optionRow}
              role="option"
              data-model-select-value={mode === "single" ? item.option.value : undefined}
              aria-selected={selected.has(item.option.value)}
              tabIndex={mode === "multiple" && index === 1 ? 0 : -1}
              onKeyDown={mode === "multiple" ? (event) => {
                if (event.key === " " || event.key === "Enter") {
                  event.preventDefault();
                  choose(item.option);
                }
              } : undefined}
            >
              <input
                type="checkbox"
                checked={selected.has(item.option.value)}
                tabIndex={-1}
                onChange={() => choose(item.option)}
              />
              <span className={styles.checkbox} aria-hidden="true">
                {selected.has(item.option.value) && <Icon icon={checkIcon} size="0.875em" />}
              </span>
              <span className={styles.option}>
                {(item.option.icon || item.option.iconSrc) && <Icon icon={item.option.icon} src={item.option.iconSrc} />}
                <span>{item.option.label}</span>
              </span>
            </label>}</VirtualList></div>
      {mode === "multiple" && options.length > 0 && <div className={styles.footer}>
        <button type="button" onClick={() => props.onChange(options.map((option) => option.value))}>{t("全选")}</button>
        <button type="button" onClick={() => props.onChange([])}>{t("全不选")}</button>
      </div>}
    </div>, document.body)}
  </>;
}
