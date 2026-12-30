// Test-only instrument for the real, inert Overview daily token chart.
import { getInstanceByDom, type EChartsType } from "echarts/core";

type PublicPoint = number | string | { value?: unknown };
const point = (value: PublicPoint): number => {
  const raw = typeof value === "object" && value !== null ? value.value : value;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw Error("Expected finite synthetic public chart point");
  return n;
};
function publicSeries(option: unknown) {
  const shape = option as {
    xAxis?: { data?: PublicPoint[] } | { data?: PublicPoint[] }[];
    series?: { id?: string; data?: PublicPoint[] }[];
    animation?: boolean;
  };
  const axis = Array.isArray(shape.xAxis) ? shape.xAxis[0] : shape.xAxis;
  const output = shape.series?.find(item => item.id === "usage-output");
  if (!axis?.data || !Array.isArray(axis.data) || !output?.data || !Array.isArray(output.data))
    throw Error("Expected actual daily usage-output series and category axis");
  return { buckets: axis.data.map(point), output: output.data.map(point), animation: shape.animation ?? null };
}

function uniqueChart(): { node: HTMLElement; chart: EChartsType } {
  const a = (window as unknown as { dailyOptionAudit?: { boot:number } }).dailyOptionAudit;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(location.origin) ||
      location.pathname!=="/__byok-api__/demo/index.html" || location.hash!=="#/" ||
      !new URL(location.href).searchParams.has("dailyOptionCase") ||
      !a || a.boot!==performance.timeOrigin || "__TAURI_INTERNALS__" in window) throw Error("Only actual inert synthetic Home fixture");
  const matched = [...document.querySelectorAll<HTMLElement>("[_echarts_instance_]")].flatMap(node => {
    const chart = getInstanceByDom(node);
    if (!chart || chart.isDisposed() || !node.isConnected) return [];
    const option = chart.getOption() as { series?: { id?: string }[] };
    return option.series?.some(item => item.id === "usage-output") ? [{ node, chart }] : [];
  });
  if (matched.length !== 1) throw Error("Expected one actual mounted daily ECharts instance, got " + matched.length);
  return matched[0];
}

export function current() {
  const { node, chart } = uniqueChart();
  const r=node.getBoundingClientRect();
  return { ...publicSeries(chart.getOption()), connected: node.isConnected,
    visible: r.width>0 && r.height>0 && getComputedStyle(node).visibility==="visible",
    width:r.width,height:r.height };
}

export function attach() {
  const { node, chart } = uniqueChart();
  const original = chart.setOption;
  const own = Object.getOwnPropertyDescriptor(chart, "setOption");
  if (typeof original !== "function" || own && !("value" in own)) throw Error("Unexpected setOption descriptor");
  const calls: Array<{ full: boolean; thisOkay: boolean; series: ReturnType<typeof publicSeries> | null }> = [];
  const wrapped = function(this: EChartsType, ...args: Parameters<EChartsType["setOption"]>) {
    const second = args[1] as unknown;
    const full = second === true || typeof second === "object" && second !== null && (second as { notMerge?: boolean }).notMerge === true;
    // Read only synthetic public supplied series, before the exact same call;
    // no mutation, replacement parameters, extra chart call or return change.
    const series = full ? publicSeries(args[0]) : null;
    const result = Reflect.apply(original, this, args);
    calls.push({ full, thisOkay:this === chart, series });
    return result;
  };
  Object.defineProperty(chart, "setOption", own ? { ...own, value:wrapped } :
    { configurable:true, enumerable:false, writable:true, value:wrapped });
  return {
    snapshot() {
      const currentChart=uniqueChart();
      return { same:currentChart.node===node && currentChart.chart===chart && node.isConnected && !chart.isDisposed(),
        calls:calls.map(item => ({ ...item })),
        actual:current() };
    },
    restore() {
      if(chart.setOption!==wrapped) throw Error("Unexpected chart instrumentation replacement");
      if(own) Object.defineProperty(chart,"setOption",own);
      else delete (chart as unknown as { setOption?: unknown }).setOption;
    },
  };
}
