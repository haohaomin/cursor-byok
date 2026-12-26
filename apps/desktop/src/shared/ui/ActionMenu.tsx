import { autoUpdate, computePosition, flip, offset, shift, size } from "@floating-ui/dom";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useKeepAliveContext } from "keepalive-for-react";
import { Button } from "./Button";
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

type MenuEdge = "first" | "last";

function availableActions(menu: HTMLElement | null) {
  return Array.from(menu?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)') ?? []);
}

function revealAction(menu: HTMLElement, action: HTMLElement) {
  const frame = menu.getBoundingClientRect();
  const item = action.getBoundingClientRect();
  const top = frame.top + menu.clientTop;
  const bottom = top + menu.clientHeight;
  // Scroll the portal itself, without moving the page underneath it.
  if (item.top < top) menu.scrollTop += item.top - top;
  else if (item.bottom > bottom) menu.scrollTop += item.bottom - bottom;
}

function focusAction(menu: HTMLElement | null, action: HTMLButtonElement | undefined) {
  if (!menu || !action) return;
  action.focus({ preventScroll: true });
  revealAction(menu, action);
}

function focusMenuEdge(menu: HTMLElement | null, edge: MenuEdge) {
  focusAction(menu, availableActions(menu).at(edge === "first" ? 0 : -1));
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
  const focusOnOpen = useRef<MenuEdge | null>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0 });

  useLayoutEffect(() => {
    if (!open || !trigger.current || !menu.current) return;
    return autoUpdate(trigger.current, menu.current, () =>
      void computePosition(trigger.current!, menu.current!, {
        placement: "bottom-end",
        middleware: [
          offset(5),
          flip({ padding: 10 }),
          shift({ padding: 10 }),
          size({ padding: 10, apply: ({ availableHeight, elements }) => {
            elements.floating.style.maxHeight = `${Math.max(0, availableHeight)}px`;
            const active = document.activeElement;
            if (active instanceof HTMLButtonElement && elements.floating.contains(active)) {
              revealAction(elements.floating, active);
            }
          } }),
        ],
      }).then(({ x, y }) => setPosition({ left: x, top: y })));
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !focusOnOpen.current) return;
    focusMenuEdge(menu.current, focusOnOpen.current);
    focusOnOpen.current = null;
  }, [open]);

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
    trigger.current?.focus();
  };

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
        if (!open) focusOnOpen.current = event.detail === 0 ? "first" : null;
        setOpen(!open);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          close();
        } else if (event.key === "Tab" && open) {
          setOpen(false);
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const edge = event.key === "ArrowDown" ? "first" : "last";
          if (open) {
            focusMenuEdge(menu.current, edge);
          } else {
            focusOnOpen.current = edge;
            setOpen(true);
          }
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
        className={styles.menu}
        role="menu"
        style={{ left: position.left, top: position.top }}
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
            const actions = availableActions(event.currentTarget);
            if (!actions.length) return;
            const index = actions.findIndex((action) => action === event.target);
            const step = event.key === "ArrowDown" ? 1 : -1;
            const next = index < 0 ? (step === 1 ? 0 : actions.length - 1)
              : (index + step + actions.length) % actions.length;
            focusAction(event.currentTarget, actions[next]);
          }
        }}
      >
        {items.map((item) => item.type === "text" ? (
          <span key={item.id} className={styles.textItem}>
            {item.label}
          </span>
        ) : (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            tabIndex={-1}
            disabled={item.disabled}
            onClick={() => {
              // Restore the opener before invoking an action. An action that
              // opens a dialog can then capture the trigger for its return focus.
              close();
              item.onSelect();
            }}
          >
            {item.label}
          </button>
        ))}
      </div>,
      document.body,
    )}
  </>;
}
