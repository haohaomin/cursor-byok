import { useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { init, Rect, type ElementEvent } from "zrender";
import type { Locale } from "../../../i18n/runtime";
import { useI18n } from "../../../i18n/store";
import { useTooltip, type TooltipAnchor } from "../../../shared/ui/Tooltip";
import styles from "./ContributionCalendarChart.module.scss";

export type ContributionDay = {
  date: string;
  tokens: number;
};

type ContributionCalendarChartProps = {
  data: ContributionDay[];
};

type CalendarCell = ContributionDay & {
  column: number;
  row: number;
  level: number;
};

type CellExtra = CalendarCell & {
  kind: "calendar-cell";
  x: number;
  y: number;
  width: number;
  height: number;
};

type CellSize = { width: number; height: number };

type AxisLabel = {
  key: string;
  text: string;
  left: number;
};

const levelColors = [
  "rgba(139, 148, 158, 0.20)",
  "#9be9a8",
  "#40c463",
  "#30a14e",
  "#216e39",
];
const DAY_IN_MS = 24 * 60 * 60 * 1000;
const CALENDAR_CONFIG = {
  cellAspectRatio: 0.9,
  cellGap: 3,
  minCellWidth: 6,
  resizeTransitionMs: 180,
  rowCount: 7,
  axisLabelGap: 8,
  axisLabelWidth: 28,
} as const;
function parseDate(date: string) {
  return new Date(`${date}T00:00:00Z`);
}

function mondayIndex(date: Date) {
  return (date.getUTCDay() + 6) % 7;
}

function cellOffset(index: number, cellSize: number) {
  return index * (cellSize + CALENDAR_CONFIG.cellGap);
}

function revealCalendarColumn(scroller: HTMLDivElement, column: number, cellWidth: number) {
  // Do not scroll the surrounding virtual page to reveal a date.
  const left = cellOffset(column, cellWidth);
  const right = left + cellWidth;
  if (left < scroller.scrollLeft) scroller.scrollLeft = Math.floor(left);
  else if (right > scroller.scrollLeft + scroller.clientWidth) {
    scroller.scrollLeft = Math.ceil(right - scroller.clientWidth);
  }
}

function isCellExtra(value: unknown): value is CellExtra {
  return typeof value === "object" && value !== null && (value as CellExtra).kind === "calendar-cell";
}

function buildCalendarLayout(data: ContributionDay[], locale: Locale) {
  if (data.length === 0) return null;

  const monthFormatter = new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" });
  const maximum = Math.max(1, ...data.map(({ tokens }) => tokens));
  const firstDate = parseDate(data[0].date);
  const calendarStart = new Date(firstDate.getTime() - mondayIndex(firstDate) * DAY_IN_MS);
  const dates: Date[] = [];
  const cells: CalendarCell[] = data.map((day, index) => {
    const date = parseDate(day.date);
    dates[index] = date;
    const daysFromStart = Math.round((date.getTime() - calendarStart.getTime()) / DAY_IN_MS);
    const level = day.tokens === 0 ? 0 : Math.max(1, Math.ceil((day.tokens / maximum) * 4));
    return { ...day, column: Math.floor(daysFromStart / 7), row: mondayIndex(date), level };
  });
  const columnCount = cells.at(-1)!.column + 1;
  const monthTicks = cells.reduce<Array<{ key: string; text: string; column: number }>>((ticks, cell, index) => {
    const date = dates[index];
    const key = `${date.getUTCFullYear()}-${date.getUTCMonth()}`;
    if (ticks.at(-1)?.key !== key) ticks.push({ key, text: monthFormatter.format(date), column: cell.column });
    return ticks;
  }, []);
  return { cells, columnCount, monthTicks };
}

function dayIndex(cells: CalendarCell[], date: string | null) {
  if (date === null) return cells.length - 1;
  const exact = cells.findIndex((day) => day.date === date);
  if (exact !== -1) return exact;
  const stamp = parseDate(date).getTime();
  let nearest = 0;
  let distance = Infinity;
  for (const [index, cell] of cells.entries()) {
    const next = Math.abs(parseDate(cell.date).getTime() - stamp);
    if (next >= distance) continue;
    nearest = index;
    distance = next;
  }
  return nearest;
}

function CalendarAxis({ labels, canvasRef }: {
  labels: AxisLabel[];
  canvasRef: RefObject<HTMLDivElement | null>;
}) {
  const axisRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const axis = axisRef.current;
    const canvas = canvasRef.current;
    if (!axis || !canvas) return;
    const nodes = [...axis.querySelectorAll<HTMLSpanElement>("span")];
    const place = () => {
      // Use the full chart content width, not the narrower scrolling viewport.
      const width = canvas.clientWidth;
      if (width <= 0) return;
      const sizes = nodes.map((node) => node.getBoundingClientRect().width);
      let lastEnd = -Infinity;
      nodes.forEach((node, index) => {
        const size = sizes[index];
        const left = Math.max(0, Math.min(labels[index].left, width - size));
        node.style.left = `${left}px`;
        const fits = size <= width && left >= lastEnd;
        node.style.visibility = fits ? "" : "hidden";
        if (fits) lastEnd = left + size;
      });
    };
    place();
    // Font/locale changes and chart resizes can change the actual text width.
    const observer = new ResizeObserver(place);
    observer.observe(canvas);
    nodes.forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, [labels, canvasRef]);

  return <div ref={axisRef} className={styles.axis} aria-hidden="true">
    {labels.map((label) => <span key={label.key} style={{ left: label.left }}>{label.text}</span>)}
  </div>;
}

export function ContributionCalendarChart({ data }: ContributionCalendarChartProps) {
  const { locale } = useI18n();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const layoutRef = useRef<ReturnType<typeof buildCalendarLayout>>(null);
  const scheduleDrawRef = useRef<() => void>(() => undefined);
  const { show: showTooltip, hide, release } = useTooltip();
  const cellAnchor = useRef<TooltipAnchor | null>(null);
  const hideTooltip = () => { if (cellAnchor.current) hide(cellAnchor.current); };
  const [axisLabels, setAxisLabels] = useState<AxisLabel[]>([]);
  const [cellSize, setCellSize] = useState<CellSize | null>(null);
  const [viewedDate, setViewedDate] = useState<string | null>(null);
  const dateExplorerId = useId();
  const dateReadoutId = `${dateExplorerId}-readout`;
  const layout = useMemo(() => buildCalendarLayout(data, locale), [data, locale]);
  const tokenFormatter = useMemo(() => new Intl.NumberFormat(locale), [locale]);
  // The chart's persistent pointer handler must read the current locale after a settings change.
  const tokenFormatterRef = useRef(tokenFormatter);
  tokenFormatterRef.current = tokenFormatter;
  const explorerDateFormatter = useMemo(() => new Intl.DateTimeFormat(locale, {
    year: "numeric", month: "short", day: "numeric", timeZone: "UTC",
  }), [locale]);
  layoutRef.current = layout;

  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const node = canvasRef.current;
    if (!scroller || !node) return;

    const chart = init(node, {
      renderer: "canvas",
      width: 1,
      height: 1,
      useDirtyRect: true,
    });

    const handleMouseOver = (event: ElementEvent) => {
      const extra = event.target?.extra;
      if (!isCellExtra(extra)) return;
      const anchor: TooltipAnchor = {
        contextElement: node,
        getBoundingClientRect: () => {
          const bounds = node.getBoundingClientRect();
          return new DOMRect(bounds.left + extra.x, bounds.top + extra.y, extra.width, extra.height);
        },
      };
      cellAnchor.current = anchor;
      showTooltip(anchor, undefined, <div className={styles.tooltipContent}>
        <strong>{extra.date} UTC</strong>
        <span>{t("Token 用量：{tokens}", { tokens: tokenFormatterRef.current.format(extra.tokens) })}</span>
      </div>);
    };
    const handleMouseOut = (event: ElementEvent) => {
      if (isCellExtra(event.target?.extra)) hideTooltip();
    };

    chart.on("mouseover", handleMouseOver);
    chart.on("mouseout", handleMouseOut);

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const cellRects = new Map<string, Rect>();
    let drawFrame = 0;
    let lastAvailableWidth = -1;
    let lastCanvasWidth = -1;
    let lastCanvasHeight = -1;
    let lastLayout: typeof layout = null;
    const draw = () => {
      const currentLayout = layoutRef.current;
      if (!currentLayout) return;
      const availableWidth = Math.floor(scroller.getBoundingClientRect().width);
      if (availableWidth <= 0 || (availableWidth === lastAvailableWidth && currentLayout === lastLayout)) return;
      const gapsWidth = (currentLayout.columnCount - 1) * CALENDAR_CONFIG.cellGap;
      const width = Math.max(availableWidth, currentLayout.columnCount * CALENDAR_CONFIG.minCellWidth + gapsWidth);
      const cellWidth = (width - gapsWidth) / currentLayout.columnCount;
      const cellHeight = cellWidth / CALENDAR_CONFIG.cellAspectRatio;
      const height = CALENDAR_CONFIG.rowCount * cellHeight
        + (CALENDAR_CONFIG.rowCount - 1) * CALENDAR_CONFIG.cellGap;

      let lastLabelEnd = -Infinity;
      const nextAxisLabels = currentLayout.monthTicks.flatMap((tick) => {
        const left = Math.min(
          cellOffset(tick.column, cellWidth),
          width - CALENDAR_CONFIG.axisLabelWidth,
        );
        if (left < lastLabelEnd + CALENDAR_CONFIG.axisLabelGap) return [];
        lastLabelEnd = left + CALENDAR_CONFIG.axisLabelWidth;
        return [{ ...tick, left }];
      });
      setAxisLabels(nextAxisLabels);

      if (availableWidth !== lastAvailableWidth || width !== lastCanvasWidth || height !== lastCanvasHeight) {
        node.style.width = `${width}px`;
        node.style.height = `${height}px`;
        chart.resize({ width, height });
        setCellSize({ width: cellWidth, height: cellHeight });
        lastAvailableWidth = availableWidth;
        lastCanvasWidth = width;
        lastCanvasHeight = height;
      }
      lastLayout = currentLayout;

      const currentDates = new Set(currentLayout.cells.map((cell) => cell.date));
      for (const [date, rect] of cellRects) {
        if (currentDates.has(date)) continue;
        chart.remove(rect);
        cellRects.delete(date);
      }

      for (const cell of currentLayout.cells) {
        const x = cellOffset(cell.column, cellWidth);
        const y = cellOffset(cell.row, cellHeight);
        const shape = {
          x,
          y,
          width: cellWidth,
          height: cellHeight,
          r: Math.min(3, Math.min(cellWidth, cellHeight) / 4),
        };
        const extra = {
          ...cell,
          kind: "calendar-cell" as const,
          x,
          y,
          width: cellWidth,
          height: cellHeight,
        } satisfies CellExtra;
        const current = cellRects.get(cell.date);

        if (current) {
          current.extra = extra;
          current.stopAnimation();
          const target = { shape, style: { fill: levelColors[cell.level] } };
          if (reducedMotion.matches) current.attr(target);
          else current.animateTo(target, { duration: CALENDAR_CONFIG.resizeTransitionMs, easing: "cubicOut" });
          continue;
        }

        const rect = new Rect({
          shape,
          style: {
            fill: levelColors[cell.level],
            stroke: "rgba(139, 148, 158, 0.10)",
            lineWidth: 1,
          },
          cursor: "default",
          extra,
        });
        cellRects.set(cell.date, rect);
        chart.add(rect);
      }
      hideTooltip();
    };
    const scheduleDraw = () => {
      window.cancelAnimationFrame(drawFrame);
      drawFrame = window.requestAnimationFrame(draw);
    };
    const onMotionChange = () => {
      if (!reducedMotion.matches) return;
      // Finish an active resize at its target even if the chart dimensions didn't change.
      lastLayout = null;
      scheduleDraw();
    };
    reducedMotion.addEventListener("change", onMotionChange);
    scheduleDrawRef.current = scheduleDraw;
    const observer = new ResizeObserver(scheduleDraw);
    observer.observe(scroller);
    scheduleDraw();

    return () => {
      reducedMotion.removeEventListener("change", onMotionChange);
      observer.disconnect();
      window.cancelAnimationFrame(drawFrame);
      scheduleDrawRef.current = () => undefined;
      if (cellAnchor.current) release(cellAnchor.current);
      cellAnchor.current = null;
      chart.dispose();
    };
  }, [layout !== null]);

  useLayoutEffect(() => {
    scheduleDrawRef.current();
  }, [layout]);

  const viewedIndex = layout ? dayIndex(layout.cells, viewedDate) : 0;
  const viewedCell = layout?.cells[viewedIndex];
  const viewedColumn = viewedCell?.column;
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller && cellSize && viewedColumn !== undefined) {
      revealCalendarColumn(scroller, viewedColumn, cellSize.width);
    }
  }, [viewedColumn, viewedCell?.date, cellSize]);

  if (!layout || !viewedCell) return null;
  const dateText = explorerDateFormatter.format(parseDate(viewedCell.date));
  const tokenText = t("Token 用量：{tokens}", { tokens: tokenFormatter.format(viewedCell.tokens) });
  const readout = `${dateText} UTC · ${tokenText}`;

  return (
    <section className={styles.root} aria-label={t("过去一年的 Token 用量")}>
      <div ref={scrollerRef} className={styles.scroller} onScroll={hideTooltip}>
        <div
          ref={canvasRef}
          className={styles.canvas}
          role="img"
          aria-label={t("过去一年的 Token 用量日历")}
        />
        {cellSize && <span aria-hidden="true" className={styles.exploredCell} style={{
          left: cellOffset(viewedCell.column, cellSize.width),
          top: cellOffset(viewedCell.row, cellSize.height),
          width: cellSize.width,
          height: cellSize.height,
        }} />}
        <CalendarAxis labels={axisLabels} canvasRef={canvasRef} />
      </div>
      <div className={styles.dateExplorer}>
        <label htmlFor={dateExplorerId}>{t("按日期查看 Token 用量")}</label>
        <span id={dateReadoutId} aria-hidden="true" className={styles.dateReadout}>{readout}</span>
        <input
          className={styles.dateRange}
          id={dateExplorerId}
          type="range"
          min={0}
          max={layout.cells.length - 1}
          step={1}
          value={viewedIndex}
          // Some native accessibility trees expose only the numeric index as the
          // slider value. Also associate the same visible, non-live readout.
          aria-describedby={dateReadoutId}
          aria-valuetext={readout}
          onFocus={() => {
            if (scrollerRef.current && cellSize) revealCalendarColumn(scrollerRef.current, viewedCell.column, cellSize.width);
          }}
          onChange={(event) => {
            const day = layout.cells[event.currentTarget.valueAsNumber];
            if (day) setViewedDate(day.date);
          }}
        />
      </div>
    </section>
  );
}
