import { cloneElement, useCallback, useEffect, useId, useRef, useState, type FocusEventHandler, type MouseEventHandler, type PointerEventHandler, type ReactElement } from "react";
import { useTooltip, type TooltipAnchor } from "./Tooltip";
import { useLayoutEffectOnActive } from "keepalive-for-react";


function anchorFor(element: HTMLElement): TooltipAnchor {
  return { contextElement: element, getBoundingClientRect: () => element.getBoundingClientRect() };
}

type TriggerProps = {
  "aria-describedby"?: string;
  onClick?: MouseEventHandler<HTMLElement>;
  onPointerMove?: PointerEventHandler<HTMLElement>;
  onPointerLeave?: PointerEventHandler<HTMLElement>;
  onPointerDown?: PointerEventHandler<HTMLElement>;
  onFocus?: FocusEventHandler<HTMLElement>;
  onBlur?: FocusEventHandler<HTMLElement>;
};

export function TooltipTrigger({ label, children, shouldShow }: { label: string; children: ReactElement<TriggerProps>; shouldShow?: () => boolean }) {
  const { show: showTooltip, hide: hideTooltip, release: releaseTooltip } = useTooltip();
  const [anchor, setAnchor] = useState<TooltipAnchor | null>(null);
  const ownedAnchor = useRef<TooltipAnchor | null>(null);
  const tooltipId = useId();
  const timerRef = useRef<ReturnType<typeof window.setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);
  // The provider can retire a tooltip when its cached route is hidden, even
  // though this trigger (and its hover state) remains mounted. Reset precisely
  // this trigger's ownership before paint when that route becomes active again.
  useLayoutEffectOnActive(() => {
    clearTimer();
    const previous = ownedAnchor.current;
    ownedAnchor.current = null;
    if (previous) releaseTooltip(previous);
    setAnchor(null);
  }, [clearTimer, releaseTooltip], true);

  const hide = useCallback(() => {
    clearTimer();
    setAnchor(null);
    hideTooltip();
  }, [clearTimer, hideTooltip]);
  const scheduleHide = useCallback(() => {
    clearTimer();
    setAnchor(null);
    hideTooltip();
  }, [clearTimer, hideTooltip]);

  useEffect(() => () => {
    clearTimer();
    const leaving = ownedAnchor.current;
    // Check the actual DOM after unmount, not visibility inside a scroll area.
    if (leaving && leaving.contextElement?.isConnected === false) releaseTooltip(leaving);
  }, [clearTimer, releaseTooltip]);
  useEffect(() => {
    if (!anchor) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") hide(); };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [anchor, hide]);

  const showFor = (element: HTMLElement) => {
    const nextAnchor = anchorFor(element);
    // A pointer can leave while its tooltip is still visible during the hide delay.
    ownedAnchor.current = nextAnchor;
    setAnchor(nextAnchor);
    showTooltip(nextAnchor, tooltipId, label);
  };

  const trigger = cloneElement(children, {
    "aria-describedby": [children.props["aria-describedby"], anchor ? tooltipId : null].filter(Boolean).join(" ") || undefined,
    onClick: (event) => {
      children.props.onClick?.(event);
      hide();
    },
    onPointerMove: (event) => {
      children.props.onPointerMove?.(event);
      if (event.pointerType === "touch" || event.buttons !== 0) return;
      if (shouldShow?.() === false) {
        if (anchor) hide();
        return;
      }
      if (!anchor) showFor(event.currentTarget);
    },
    onPointerLeave: (event) => {
      children.props.onPointerLeave?.(event);
      scheduleHide();
    },
    onPointerDown: (event) => {
      children.props.onPointerDown?.(event);
      hide();
    },
    onFocus: (event) => {
      children.props.onFocus?.(event);
      clearTimer();
      if (event.currentTarget.matches(":focus-visible") && shouldShow?.() !== false) {
        showFor(event.currentTarget);
      } else {
        setAnchor(null);
      }
    },
    onBlur: (event) => {
      children.props.onBlur?.(event);
      scheduleHide();
    },
  });

  return trigger;
}

