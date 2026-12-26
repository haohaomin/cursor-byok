import { useCallback, useEffect, useId, useRef, useState, type InputHTMLAttributes } from "react";
import { Icon } from "./Icon";
import { TooltipTrigger } from "./TooltipTrigger";
import { useTooltip, type TooltipAnchor } from "./Tooltip";
import { eyeIcon, eyeOffIcon, informationOutlineIcon } from "./icons";
import styles from "./FormControls.module.scss";

export function TextInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={[styles.input, props.className].filter(Boolean).join(" ")} />;
}

export function SecretTextInput({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  const [visible, setVisible] = useState(false);
  return <div className={styles.secret}>
    <input {...props} type={visible ? "text" : "password"} className={[styles.input, className].filter(Boolean).join(" ")} />
    <button type="button" className={styles.secretToggle} aria-label={visible ? t("隐藏敏感内容") : t("显示敏感内容")} onClick={() => setVisible((current) => !current)}>
      <Icon icon={visible ? eyeOffIcon : eyeIcon} size="1.1em" />
    </button>
  </div>;
}

export function FormField({ label, hint, className, children }: { label: string; hint?: string; className?: string; children: React.ReactNode }) {
  const hintId = useId();
  const { show: showTooltip, release: releaseTooltip } = useTooltip();
  const focusAnchor = useRef<TooltipAnchor | null>(null);
  const releaseFocusHint = useCallback(() => {
    if (focusAnchor.current) releaseTooltip(focusAnchor.current);
    focusAnchor.current = null;
  }, [releaseTooltip]);
  useEffect(() => releaseFocusHint, [hint, releaseFocusHint]);
  const linked = useRef<HTMLElement | null>(null);
  const linkHint = useCallback((element: HTMLLabelElement | null) => {
    const control = hint ? element?.control ?? null : null;
    const previous = linked.current;
    if (previous && previous !== control) {
      const ids = (previous.getAttribute("aria-describedby") ?? "").split(/\s+/).filter((id) => id && id !== hintId);
      if (ids.length) previous.setAttribute("aria-describedby", ids.join(" "));
      else previous.removeAttribute("aria-describedby");
    }
    linked.current = control;
    if (control) {
      const ids = (control.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
      if (!ids.includes(hintId)) control.setAttribute("aria-describedby", [...ids, hintId].join(" "));
    }
  }, [hint, hintId]);
  return <label ref={linkHint} onFocusCapture={(event) => {
    linkHint(event.currentTarget);
    const target = event.target;
    if (!hint || !(target instanceof HTMLElement) || !event.currentTarget.contains(target) || !target.matches(":focus-visible")) return;
    // Help belongs to the focused field, but must not reflow the next
    // control between its pointerdown (focus changes) and pointerup.
    const anchor: TooltipAnchor = { contextElement: target, getBoundingClientRect: () => target.getBoundingClientRect() };
    focusAnchor.current = anchor;
    showTooltip(anchor, undefined, <span className={styles.focusHelp}>{hint}</span>);
  }} onBlurCapture={releaseFocusHint} onKeyDownCapture={(event) => {
    if (event.key === "Escape") releaseFocusHint();
  }} className={[styles.field, className].filter(Boolean).join(" ")}>
    <div className={styles.label}>
      <div>{label}</div>
      {hint && <TooltipTrigger label={hint}><div className={styles.hint}><Icon icon={informationOutlineIcon} size="1.1em" /></div></TooltipTrigger>}
    </div>
    {children}
    {hint && <span className={styles.focusHint} id={hintId} aria-hidden="true">{hint}</span>}
  </label>;
}
