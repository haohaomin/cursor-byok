import { cloneElement, useCallback, useEffect, useId, useRef, useState, type FocusEventHandler, type MouseEventHandler, type PointerEventHandler, type ReactElement } from "react";
import { useTooltip, type TooltipAnchor } from "./Tooltip";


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
  const { show: showTooltip, hideOwned: hideTooltip, release: releaseTooltip } = useTooltip();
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
  const hide = useCallback(() => {
    clearTimer();
    setAnchor(null);
    if (ownedAnchor.current) hideTooltip(ownedAnchor.current);
  }, [clearTimer, hideTooltip]);
  const scheduleHide = hide;

  useEffect(() => () => {
    clearTimer();
    const leaving = ownedAnchor.current;
    // Check the actual DOM after unmount, not visibility inside a scroll area.
    if (leaving && leaving.contextElement?.isConnected === false) {
      ownedAnchor.current = null;
      releaseTooltip(leaving);
    }
  }, [clearTimer, releaseTooltip]);
  useEffect(() => {
    if (!anchor) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") hide(); };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [anchor, hide]);

  const retire = useCallback((previous: TooltipAnchor) => {
    if (ownedAnchor.current !== previous) return;
    ownedAnchor.current = null;
    setAnchor((current) => current === previous ? null : current);
  }, []);

  const showFor = (element: HTMLElement) => {
    const nextAnchor = anchorFor(element);
    // A pointer can leave while its tooltip is still visible during the hide delay.
    ownedAnchor.current = nextAnchor;
    setAnchor(nextAnchor);
    showTooltip(nextAnchor, tooltipId, label, retire);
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

