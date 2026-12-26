import { useLayoutEffect, useState, type ComponentProps } from "react";
import { EChart } from "./EChart";

function readAxisColor() {
  return document.documentElement.dataset.theme === "default-light" ? "#626262" : "#8c8c8c";
}

export function DailyUsageEChart(props: Omit<ComponentProps<typeof EChart>, "xAxisLabelColor">) {
  const [color, setColor] = useState(readAxisColor);
  useLayoutEffect(() => {
    const sync = () => setColor(readAxisColor());
    sync();
    // The resolved attribute changes for both explicit and system theme preferences.
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);
  return <EChart {...props} xAxisLabelColor={color} />;
}
