import { autoUpdate, computePosition, flip, offset, shift, size, type VirtualElement } from "@floating-ui/dom";
import { createContext, useContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import styles from "./Tooltip.module.scss";

export type TooltipAnchor = VirtualElement;

type RetireTooltip = (anchor: TooltipAnchor) => void;
type ActiveTooltip = { anchor: TooltipAnchor; id?: string; content: ReactNode; onRetire?: RetireTooltip };

type TooltipContextValue = {
  show: (anchor: TooltipAnchor, id: string | undefined, content: ReactNode, onRetire?: RetireTooltip) => void;
  hide: (anchor: TooltipAnchor) => void;
  release: (anchor: TooltipAnchor) => void;
  updateContent: (anchor: TooltipAnchor, content: ReactNode) => void;
};

const TooltipContext = createContext<TooltipContextValue | null>(null);

export function useTooltip() {
  const context = useContext(TooltipContext);
  if (!context) throw new Error("useTooltip must be used within TooltipProvider");
  return context;
}

export function TooltipProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState<ActiveTooltip | null>(null);
  // An old pointerleave can arrive after keyboard focus has already moved,
  // even before React commits the replacement portal.
  const owner = useRef<ActiveTooltip | null>(null);
  const hideTimer = useRef<number | null>(null);
  const clearHide = useCallback(() => {
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    hideTimer.current = null;
  }, []);
  const replace = useCallback((next: ActiveTooltip | null) => {
    clearHide();
    const previous = owner.current;
    owner.current = next;
    setActive(next);
    if (previous && previous.anchor !== next?.anchor) previous.onRetire?.(previous.anchor);
  }, [clearHide]);
  const context = useMemo<TooltipContextValue>(() => {
    const release = (anchor: TooltipAnchor) => {
      if (owner.current?.anchor === anchor) replace(null);
    };
    return {
      release,
      show: (anchor, id, content, onRetire) => replace({ anchor, id, content, onRetire }),
      updateContent: (anchor, content) => {
        const current = owner.current;
        if (!current || current.anchor !== anchor || current.content === content) return;
        // Update the exact current owner without replacing its anchor or
        // extending an existing pointer-leave delay.
        const next = { ...current, content };
        owner.current = next;
        setActive(next);
      },
      hide: (anchor) => {
        if (owner.current?.anchor !== anchor) return;
        clearHide();
        hideTimer.current = window.setTimeout(() => release(anchor), 150);
      },
    };
  }, [clearHide, replace]);
  useEffect(() => clearHide, [clearHide]);
  const open = active !== null;
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape") replace(null);
    };
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [open, replace]);

  return <TooltipContext.Provider value={context}>
    {children}
    <Tooltip
      id={active?.id}
      anchor={active?.anchor ?? null}
      onAnchorHidden={context.release}
      onPointerEnter={clearHide}
      onPointerLeave={() => { if (active) context.hide(active.anchor); }}
    >{active?.content}</Tooltip>
  </TooltipContext.Provider>;
}

export function Tooltip({ id, anchor, children, onAnchorHidden, onPointerEnter, onPointerLeave }: {
  id?: string;
  anchor: TooltipAnchor | null;
  children: ReactNode;
  onAnchorHidden?: (anchor: TooltipAnchor) => void;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
}) {
  const tooltipRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{
    left: number; top: number; maxHeight: number; ready: boolean;
  } | null>(null);

  useLayoutEffect(() => {
    const tooltip = tooltipRef.current;
    setPosition(null);
    if (!anchor || !tooltip) return;

    let revision = 0;
    const stop = autoUpdate(anchor, tooltip, () => {
      const request = ++revision;
      const source = anchor.contextElement;
      if (source && (!source.isConnected || source.getClientRects().length === 0)) {
        onAnchorHidden?.(anchor);
        return;
      }
      let maxHeight = 0;
      let ready = false;
      void computePosition(anchor, tooltip, {
        placement: "top",
        strategy: "fixed",
        middleware: [
          offset(8),
          flip({ padding: 12 }),
          shift({ padding: 12 }),
          size({
            padding: 12,
            apply({ availableHeight, rects }) {
              maxHeight = Math.max(0, availableHeight);
              // React applies the height after this measurement. If it shrinks
              // the box, let autoUpdate measure it again before revealing it.
              ready = rects.floating.height <= Math.ceil(maxHeight);
            },
          }),
        ],
      }).then(({ x, y }) => {
        if (request === revision) setPosition({ left: x, top: y, maxHeight, ready });
      });
    });
    return () => {
      revision++;
      stop();
    };
  }, [anchor, onAnchorHidden]);

  if (!anchor) return null;

  // Tooltip overlays always live under body, outside the trigger's layout and stacking context.
  return createPortal(
    <div
      ref={tooltipRef}
      id={id}
      className={styles.root}
      role="tooltip"
      style={{
        left: position?.left ?? 0,
        top: position?.top ?? 0,
        maxHeight: position?.maxHeight,
        visibility: position?.ready ? "visible" : "hidden",
      }}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      {children}
    </div>,
    document.body,
  );
}
