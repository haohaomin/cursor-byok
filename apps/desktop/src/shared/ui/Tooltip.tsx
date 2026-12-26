import { autoUpdate, computePosition, flip, offset, shift, size, type VirtualElement } from "@floating-ui/dom";
import { createContext, useContext, useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import styles from "./Tooltip.module.scss";

export type TooltipAnchor = VirtualElement;

type RetireTooltip = (anchor: TooltipAnchor) => void;
type TooltipState = { anchor: TooltipAnchor; id?: string; content: ReactNode; onRetire?: RetireTooltip } | null;

type TooltipContextValue = {
  show: (anchor: TooltipAnchor, id: string | undefined, content: ReactNode, onRetire?: RetireTooltip) => void;
  hide: () => void;
  hideOwned: (anchor: TooltipAnchor) => void;
  release: (anchor: TooltipAnchor) => void;
};

const TooltipContext = createContext<TooltipContextValue | null>(null);

export function useTooltip() {
  const context = useContext(TooltipContext);
  if (!context) throw new Error("useTooltip must be used within TooltipProvider");
  return context;
}

export function TooltipProvider({ children }: { children: ReactNode }) {
  const [active, updateActive] = useState<TooltipState>(null);
  const activeRef = useRef<TooltipState>(null);
  // Provider events and delayed dismissal need the actual current owner, not
  // whichever tooltip a previous render captured. Retire only its own trigger.
  const setActive = useCallback((next: TooltipState | ((current: TooltipState) => TooltipState)) => {
    const previous = activeRef.current;
    const current = typeof next === "function" ? next(previous) : next;
    if (previous === current) return;
    activeRef.current = current;
    updateActive(current);
    if (previous && previous.anchor !== current?.anchor) previous.onRetire?.(previous.anchor);
  }, []);
  const dismissAnchor = useCallback((anchor: TooltipAnchor) => {
    setActive((current) => current?.anchor === anchor ? null : current);
  }, []);
  const hideTimer = useRef<ReturnType<typeof window.setTimeout> | null>(null);
  const clearHide = () => {
    if (hideTimer.current !== null) {
      window.clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
  };
  const context = useMemo(() => {
    const scheduleHide = (owner?: TooltipAnchor) => {
      const current = activeRef.current?.anchor;
      // Leaving an older pointer owner must not cancel or schedule the focused
      // replacement's hide timer. Keep the ordinary popup hover grace period.
      if (owner && owner !== current) return;
      clearHide();
      if (!current) return;
      hideTimer.current = window.setTimeout(() => {
        hideTimer.current = null;
        setActive((active) => active?.anchor === current ? null : active);
      }, 150);
    };
    return {
      release: (anchor: TooltipAnchor) => {
        // Unmounting a previous trigger must not hide its replacement or touch its timer.
        setActive((current) => current?.anchor === anchor ? null : current);
      },
      show: (anchor: TooltipAnchor, id: string | undefined, content: ReactNode, onRetire?: RetireTooltip) => {
        clearHide();
        setActive({ anchor, id, content, onRetire });
      },
      hide: () => scheduleHide(),
      hideOwned: (anchor: TooltipAnchor) => scheduleHide(anchor),
    };
  }, []);

  return <TooltipContext.Provider value={context}>
    {children}
    <Tooltip
      id={active?.id}
      anchor={active?.anchor ?? null}
      onAnchorHidden={dismissAnchor}
      onPointerEnter={clearHide}
      onPointerLeave={context.hide}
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
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const [availableHeight, setAvailableHeight] = useState<number | null>(null);

  useLayoutEffect(() => {
    const tooltip = tooltipRef.current;
    if (!anchor || !tooltip) {
      setPosition(null);
      setAvailableHeight(null);
      return;
    }

    setPosition(null);
    setAvailableHeight(null);
    const updatePosition = () => {
      const source = anchor.contextElement;
      if (source && (!source.isConnected || source.getClientRects().length === 0)) {
        onAnchorHidden?.(anchor);
        return;
      }
      void computePosition(anchor, tooltip, {
        placement: "top",
        middleware: [
          offset(8),
          flip({ padding: 12 }),
          shift({ padding: 12 }),
          size({
            padding: 12,
            apply({ availableHeight }) {
              setAvailableHeight((current) => current === availableHeight ? current : availableHeight);
            },
          }),
        ],
      }).then(({ x, y }) => setPosition({ left: x, top: y }));
    };

    return autoUpdate(anchor, tooltip, updatePosition);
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
        maxHeight: availableHeight ? `${availableHeight}px` : undefined,
        visibility: position ? "visible" : "hidden",
      }}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      {children}
    </div>,
    document.body,
  );
}
