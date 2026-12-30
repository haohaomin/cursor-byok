import { cloneElement, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FocusEventHandler, type MouseEventHandler, type PointerEventHandler, type ReactElement } from "react";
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

export function TooltipTrigger({ label, children, shouldShow, liveLabel = false }: { label: string; children: ReactElement<TriggerProps>; shouldShow?: () => boolean; liveLabel?: boolean }) {
  const { show: showTooltip, hide: hideTooltip, release: releaseTooltip, updateContent: updateTooltipContent } = useTooltip();
  const [anchor, setAnchor] = useState<TooltipAnchor | null>(null);
  const ownedAnchor = useRef<TooltipAnchor | null>(null);
  const tooltipId = useId();

  const retire = useCallback((previous: TooltipAnchor) => {
    if (ownedAnchor.current !== previous) return;
    ownedAnchor.current = null;
    setAnchor(null);
  }, []);
  useLayoutEffectOnActive(() => {
    if (ownedAnchor.current) releaseTooltip(ownedAnchor.current);
  }, [releaseTooltip], true);
  useEffect(() => () => {
    const leaving = ownedAnchor.current;
    if (leaving?.contextElement?.isConnected === false) {
      ownedAnchor.current = null;
      releaseTooltip(leaving);
    }
  }, [releaseTooltip]);
  useLayoutEffect(() => {
    // Keep the visible exact owner current even during pointer-leave grace
    // or a hover over its portal. A true retirement clears ownedAnchor, and
    // the provider guard never recreates a released or different owner.
    const current = ownedAnchor.current;
    if (liveLabel && current) updateTooltipContent(current, label);
  }, [label, liveLabel, updateTooltipContent]);

  const hide = () => {
    setAnchor(null);
    if (ownedAnchor.current) hideTooltip(ownedAnchor.current);
  };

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
      hide();
    },
    onPointerDown: (event) => {
      children.props.onPointerDown?.(event);
      hide();
    },
    onFocus: (event) => {
      children.props.onFocus?.(event);
      if (event.currentTarget.matches(":focus-visible") && shouldShow?.() !== false) {
        showFor(event.currentTarget);
      } else {
        setAnchor(null);
      }
    },
    onBlur: (event) => {
      children.props.onBlur?.(event);
      hide();
    },
  });

  return trigger;
}

