import { useLayoutEffect, useState, type ComponentProps } from "react";
import { EChart } from "./EChart";

function readLightTheme() {
  return document.documentElement.dataset.theme === "default-light";
}

export function DailyUsageEChart(props: Omit<ComponentProps<typeof EChart>, "xAxisLabelColor" | "usageOutputMarkLineLabelColor">) {
  const [light, setLight] = useState(readLightTheme);
  useLayoutEffect(() => {
    const sync = () => setLight(readLightTheme());
    sync();
    // The resolved attribute changes for both explicit and system theme preferences.
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);
  return <EChart {...props} xAxisLabelColor={light ? "#626262" : "#8c8c8c"} usageOutputMarkLineLabelColor={light ? "#806600" : "#E7B40B"} />;
}
