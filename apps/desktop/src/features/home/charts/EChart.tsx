import { BarChart, GaugeChart, LineChart } from "echarts/charts";
import { GridComponent, LegendComponent, MarkLineComponent, TooltipComponent } from "echarts/components";
import { getInstanceByDom, init, use, type EChartsCoreOption } from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import type { XAxisComponentOption } from "echarts";
import { useEffect, useRef, type MouseEventHandler } from "react";
import styles from "./EChart.module.scss";

use([BarChart, GaugeChart, LineChart, GridComponent, LegendComponent, MarkLineComponent, TooltipComponent, CanvasRenderer]);

type EChartProps = {
  option: EChartsCoreOption;
  className?: string;
  onMouseEnter?: MouseEventHandler<HTMLDivElement>;
  onMouseLeave?: MouseEventHandler<HTMLDivElement>;
  // Optional color override for a single Cartesian x axis.
  xAxisLabelColor?: string;
};

export function EChart({ option, className = styles.root, onMouseEnter, onMouseLeave, xAxisLabelColor }: EChartProps) {
  const element = useRef<HTMLDivElement>(null);
  const axisColorRef = useRef(xAxisLabelColor);
  const appliedAxisColor = useRef<string | undefined>(undefined);
  axisColorRef.current = xAxisLabelColor;

  useEffect(() => {
    const node = element.current;
    if (!node) return;
    const chart = init(node, undefined, { renderer: "canvas" });
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(node);
    const dismissTooltip = (event: KeyboardEvent) => {
      // ECharts owns its HTML tooltip separately from the shared Tooltip provider.
      if (event.key === "Escape" && node.matches(":hover")) chart.dispatchAction({ type: "hideTip" });
    };
    document.addEventListener("keydown", dismissTooltip);
    return () => {
      document.removeEventListener("keydown", dismissTooltip);
      observer.disconnect();
      chart.dispose();
    };
  }, []);

  useEffect(() => {
    const node = element.current;
    const chart = node && getInstanceByDom(node);
    if (!chart) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => {
      const color = axisColorRef.current;
      const axis = option.xAxis as XAxisComponentOption | undefined;
      const styled = color && axis && !Array.isArray(axis) ? {
        ...option,
        xAxis: { ...axis, axisLabel: { ...axis.axisLabel, color } },
      } : option;
      chart.setOption(motion.matches ? { ...styled, animation: false } : styled, { notMerge: true });
      appliedAxisColor.current = color;
    };
    apply();
    motion.addEventListener("change", apply);
    return () => motion.removeEventListener("change", apply);
  }, [option]);

  useEffect(() => {
    if (!xAxisLabelColor || appliedAxisColor.current === xAxisLabelColor) return;
    const node = element.current;
    const chart = node && getInstanceByDom(node);
    if (!chart) return;
    // A resolved theme change only changes the axis text, not bars, averages or the tooltip.
    chart.setOption({ xAxis: { axisLabel: { color: xAxisLabelColor } } });
    appliedAxisColor.current = xAxisLabelColor;
  }, [xAxisLabelColor]);

  return <div ref={element} className={className} onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave} />;
}
