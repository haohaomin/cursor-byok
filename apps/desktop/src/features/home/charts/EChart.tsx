import { BarChart, GaugeChart, LineChart, type BarSeriesOption } from "echarts/charts";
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
  // Optional color override for the output average annotation only.
  usageOutputMarkLineLabelColor?: string;
};

export function EChart({ option, className = styles.root, onMouseEnter, onMouseLeave, xAxisLabelColor, usageOutputMarkLineLabelColor }: EChartProps) {
  const element = useRef<HTMLDivElement>(null);
  const axisColorRef = useRef(xAxisLabelColor);
  const appliedAxisColor = useRef<string | undefined>(undefined);
  const markLineColorRef = useRef(usageOutputMarkLineLabelColor);
  const appliedMarkLineColor = useRef<string | undefined>(undefined);
  axisColorRef.current = xAxisLabelColor;
  markLineColorRef.current = usageOutputMarkLineLabelColor;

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
      let styled = color && axis && !Array.isArray(axis) ? {
        ...option,
        xAxis: { ...axis, axisLabel: { ...axis.axisLabel, color } },
      } : option;
      const markLineColor = markLineColorRef.current;
      const series = styled.series as BarSeriesOption[] | undefined;
      if (markLineColor && Array.isArray(series)) {
        styled = {
          ...styled,
          series: series.map(item => item.id === "usage-output" && item.markLine
            ? { ...item, markLine: { ...item.markLine, label: { ...item.markLine.label, color: markLineColor } } }
            : item),
        };
      }
      chart.setOption(motion.matches ? { ...styled, animation: false } : styled, { notMerge: true });
      appliedAxisColor.current = color;
      appliedMarkLineColor.current = markLineColor;
    };
    apply();
    motion.addEventListener("change", apply);
    return () => motion.removeEventListener("change", apply);
  }, [option]);

  useEffect(() => {
    const axisChanged = xAxisLabelColor && appliedAxisColor.current !== xAxisLabelColor;
    const markLineChanged = usageOutputMarkLineLabelColor && appliedMarkLineColor.current !== usageOutputMarkLineLabelColor;
    if (!axisChanged && !markLineChanged) return;
    const node = element.current;
    const chart = node && getInstanceByDom(node);
    if (!chart) return;
    const patch: EChartsCoreOption = {};
    if (axisChanged) patch.xAxis = { axisLabel: { color: xAxisLabelColor } };
    if (markLineChanged) patch.series = [{ id: "usage-output", markLine: { label: { color: usageOutputMarkLineLabelColor } } }];
    // Merge only text colors; preserve bars, average, hover and current tooltip.
    chart.setOption(patch);
    if (axisChanged) appliedAxisColor.current = xAxisLabelColor;
    if (markLineChanged) appliedMarkLineColor.current = usageOutputMarkLineLabelColor;
  }, [xAxisLabelColor, usageOutputMarkLineLabelColor]);

  return <div ref={element} className={className} onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave} />;
}
