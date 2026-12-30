import { autoUpdate, computePosition, flip, offset, shift, size } from "@floating-ui/dom";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useKeepAliveContext } from "keepalive-for-react";
import { VirtualList } from "../virtual/VirtualList";
import type { VirtualListApi } from "../virtual/virtualTypes";
import { Button } from "./Button";
import { restoreFocusOnRemoval } from "./virtualFocus";
import { Icon } from "./Icon";
import { chevronDownIcon } from "./icons";
import styles from "./ActionMenu.module.scss";

export type ActionMenuItem =
  | {
      id: string;
      label: string;
      type?: "action";
      disabled?: boolean;
      onSelect: () => void;
    }
  | {
      id: string;
      label: string;
      type: "text";
    };

type ActionMenuProps = {
  label: string;
  items: ActionMenuItem[];
  disabled?: boolean;
  triggerRef?: RefObject<HTMLButtonElement | null>;
};

const rowHeight = 30;
const visibleRows = 10;

function focusAction(button: HTMLButtonElement) {
  button.focus({ preventScroll: true });
  // A virtual row can mount before the list receives its resized viewport.
  button.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/** 触发器 + 动作列表的下拉菜单,用于容纳卡片上的次要操作。 */
export function ActionMenu(props: ActionMenuProps) {
  const { active, _cacheKey } = useKeepAliveContext();
  // A cached page is hidden, not necessarily unmounted. The menu is a body
  // portal, so unmount its transient owner when that actual route is inactive.
  // Components outside a KeepAlive provider have an empty key and work as before.
  return _cacheKey && !active ? null : <RouteActionMenu {...props} />;
}

function RouteActionMenu({ label, items, disabled, triggerRef }: ActionMenuProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const setTrigger = useCallback((button: HTMLButtonElement | null) => {
    trigger.current = button;
    if (triggerRef) triggerRef.current = button;
  }, [triggerRef]);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const list = useRef<VirtualListApi | null>(null);
  const pendingFocus = useRef<number | null>(null);
  const virtual = items.length > visibleRows;
  const actions = items.flatMap((item, index) => item.type === "text" ? [] : [index]);
  const enabled = actions.filter((index) => {
    const item = items[index];
    return item.type !== "text" && !item.disabled;
  });
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number; maxHeight?: number }>({ left: 0, top: 0 });

  const focus = (index: number | undefined) => {
    if (index === undefined) return;
    const root = menu.current;
    pendingFocus.current = index;
    if (!root) return;
    if (virtual) list.current?.scrollToIndex(index);
    const target = root.querySelector<HTMLButtonElement>(`[data-action-index="${index}"]`);
    if (target) {
      pendingFocus.current = null;
      focusAction(target);
    } else {
      // Keep key events inside the menu until the destination row mounts.
      root.focus({ preventScroll: true });
    }
  };

  useLayoutEffect(() => {
    const reference = trigger.current;
    const popup = menu.current;
    if (!open || !reference || !popup) return;
    let revision = 0;
    const stop = autoUpdate(reference, popup, () => {
      const request = ++revision;
      let maxHeight: number | undefined;
      void computePosition(reference, popup, {
        placement: "bottom-end",
        middleware: [
          offset(5),
          flip({ padding: 10 }),
          shift({ padding: 10 }),
          size({ padding: 10, apply: ({ availableHeight }) => {
            maxHeight = Math.max(0, availableHeight);
          } }),
        ],
      }).then(({ x, y }) => {
        if (request === revision) setPosition({ left: x, top: y, maxHeight });
      });
    });
    return () => {
      revision++;
      stop();
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) {
      pendingFocus.current = null;
      list.current = null;
      return;
    }
    const active = document.activeElement;
    if (pendingFocus.current !== null) focus(pendingFocus.current);
    else if (active instanceof HTMLButtonElement && menu.current?.contains(active)) {
      active.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [open, virtual, position.maxHeight]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!trigger.current?.contains(event.target as Node) && !menu.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };

  const renderItem = (item: ActionMenuItem, index: number) => item.type === "text" ? (
    <span key={item.id} className={styles.textItem}>{item.label}</span>
  ) : (
    <button
      key={item.id}
      ref={(node) => {
        if (!node) return;
        if (pendingFocus.current === index) {
          pendingFocus.current = null;
          focusAction(node);
        }
        return () => {
          const popup = menu.current;
          const focusedEnabled = document.activeElement === node && !node.disabled;
          restoreFocusOnRemoval(node, menu);
          if (!popup || !focusedEnabled) return;
          // The ref is retired before a host update. A still-mounted focused
          // action becoming disabled can lose native focus to body even
          // though its menu remains open. Return to that exact menu only.
          queueMicrotask(() => {
            const active = document.activeElement;
            if (node.isConnected && node.disabled && popup.isConnected &&
                popup === menu.current && popup.contains(node) &&
                document.hasFocus() && popup.getClientRects().length > 0 &&
                getComputedStyle(popup).visibility === "visible" &&
                !popup.closest("[inert],[hidden],[aria-hidden=true]") &&
                (active === document.body || active === node)) {
              popup.focus({ preventScroll: true });
            }
          });
        };
      }}
      type="button"
      role="menuitem"
      tabIndex={-1}
      disabled={item.disabled}
      data-action-index={index}
      aria-posinset={virtual ? actions.indexOf(index) + 1 : undefined}
      aria-setsize={virtual ? actions.length : undefined}
      onClick={() => {
        // The action can open a dialog, which must capture the trigger as its opener.
        close();
        item.onSelect();
      }}
    >{item.label}</button>
  );

  return <>
    <Button
      ref={triggerRef ? setTrigger : trigger}
      size="small"
      disabled={disabled}
      aria-haspopup="menu"
      aria-controls={open ? menuId : undefined}
      aria-expanded={open}
      onClick={(event) => {
        // Native keyboard or assistive activation has no click count.
        if (!open && event.detail === 0) focus(enabled[0]);
        setOpen(!open);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          close();
        } else if (event.key === "Tab" && open) {
          setOpen(false);
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          focus(event.key === "ArrowDown" ? enabled[0] : enabled.at(-1));
          setOpen(true);
        }
      }}
    >
      {label}
      <Icon icon={chevronDownIcon} size="1em" className={open ? styles.openIcon : undefined} />
    </Button>
    {open && createPortal(
      <div
        id={menuId}
        ref={menu}
        className={virtual ? `${styles.menu} ${styles.longMenu}` : styles.menu}
        role="menu"
        tabIndex={-1}
        style={position}
        onPointerDown={(event) => event.stopPropagation()}
        onWheelCapture={(event) => {
          if (event.ctrlKey || !event.deltaY) return;
          pendingFocus.current = null;
          if (event.currentTarget.contains(document.activeElement)) event.currentTarget.focus({ preventScroll: true });
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            close();
          } else if (event.key === "Tab") {
            // Continue the browser's normal tab order from the trigger, not the portal.
            trigger.current?.focus({ preventScroll: true });
            setOpen(false);
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!enabled.length) return;
            const current = pendingFocus.current ?? Number((event.target as HTMLElement).dataset.actionIndex);
            const index = enabled.indexOf(current);
            const step = event.key === "ArrowDown" ? 1 : -1;
            const next = index < 0 ? (step === 1 ? 0 : enabled.length - 1)
              : (index + step + enabled.length) % enabled.length;
            focus(enabled[next]);
          }
        }}
      >
        {virtual ? <VirtualList
          items={items}
          itemKey="id"
          estimatedItemHeight={rowHeight}
          style={{ height: Math.max(0, Math.min(rowHeight * visibleRows, (position.maxHeight ?? Infinity) - 10)) }}
          onReady={(api) => {
            list.current = api;
            if (pendingFocus.current !== null) api.scrollToIndex(pendingFocus.current);
          }}
        >{renderItem}</VirtualList> : items.map(renderItem)}
      </div>,
      document.body,
    )}
  </>;
}
