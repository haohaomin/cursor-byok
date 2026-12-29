import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { ScrollArea, type ScrollAreaApi, type ScrollAreaState } from "/src/shared/scrollable/ScrollArea";
import { VirtualList } from "/src/shared/virtual/VirtualListEngine";

const items = Array.from({ length: 30 }, (_, i) => ({ id: "fixture-row-" + i }));
const getKey = (item: (typeof items)[number]) => item.id;
const estimateSize = (_item: (typeof items)[number], index: number) => index === 24 ? 100 : 40;
const audit = {
  denied: [] as string[],
  ordinaryCalls: [] as Array<{ action: string; value: number | null }>,
  notifications: [] as ScrollAreaState[],
  stages: [] as string[],
  rowChanges: [] as Array<{ index: number; height: number }>,
};
for (const type of ["pointerdown", "pointerup", "click", "keydown", "submit", "copy", "paste"]) {
  document.addEventListener(type, event => {
    audit.denied.push(event.type); event.preventDefault(); event.stopImmediatePropagation();
  }, { capture: true, passive: false });
}
window.open = () => { audit.denied.push("open"); return null; };

function Fixture() {
  const [stage, setStage] = useState<"ordinary" | "list">("ordinary");
  const stageRef = useRef(stage);
  stageRef.current = stage;
  const ordinary = useRef<ScrollAreaApi | null>(null);
  const [heights, setHeights] = useState<Record<number, number>>({ 24: 100 });
  useEffect(() => {
    const controller = {
      marker: "virtual-list-pre-grown-shrink-v3",
      audit,
      ordinaryReady: () => ordinary.current !== null,
      ordinaryScroll(action: "scrollTo" | "scrollBy" | "scrollToTop" | "scrollToBottom", value?: number) {
        const api = ordinary.current;
        if (stageRef.current !== "ordinary" || !api || !["scrollTo", "scrollBy", "scrollToTop", "scrollToBottom"].includes(action)) {
          audit.denied.push("illegal ordinary fixture action"); throw Error("Ordinary fixture only");
        }
        audit.ordinaryCalls.push({ action, value: value ?? null });
        if (action === "scrollTo") api.scrollTo(value ?? 0);
        else if (action === "scrollBy") api.scrollBy(value ?? 0);
        else if (action === "scrollToTop") api.scrollToTop();
        else api.scrollToBottom();
      },
      mountList() {
        if (stageRef.current !== "ordinary" || audit.stages.length) {
          audit.denied.push("illegal fixture stage"); throw Error("One fresh list after ordinary extent control");
        }
        audit.stages.push("list"); flushSync(() => setStage("list"));
      },
      rowHeight(index: number, height: number) {
        const expected = audit.rowChanges.length === 0 ? 40 : null;
        if (stageRef.current !== "list" || index !== 24 || height !== expected) {
          audit.denied.push("illegal row extent change"); throw Error("One independently pre-grown synthetic row shrinks only");
        }
        audit.rowChanges.push({ index, height });
        flushSync(() => setHeights({ [index]: height }));
      },
    };
    Object.assign(window, { virtualListBottomGrowthControlsFixture: controller });
    return () => { delete (window as unknown as { virtualListBottomGrowthControlsFixture?: unknown }).virtualListBottomGrowthControlsFixture; };
  }, []);
  if (stage === "ordinary") return <ScrollArea
    className="fixture-ordinary" style={{ width: "100%", height: "100vh" }} contentHeight={400}
    keyboardScrollLabel="Ordinary declared size" scrollbarVisibility="always"
    onReady={api => { ordinary.current = api; }}
    onScroll={state => audit.notifications.push({ ...state })}
  ><div style={{ height: 600, boxSizing: "border-box", background: "white", color: "black" }}>
    Ordinary fictional scroll content
  </div></ScrollArea>;
  return <VirtualList
    className="fixture-list" items={items} getKey={getKey} estimateSize={estimateSize}
    overscan={2} itemGap={0} keyboardScrollLabel="Ordinary fixture list" scrollbarVisibility="always"
    style={{ width: "100%", height: "100vh" }}
    renderItem={(_item, context) => <div data-fixture-row={"fixture-row-" + context.index}
      style={{ height: heights[context.index] ?? 40, boxSizing: "border-box", borderBottom: "1px solid #b8b8b8",
        background: "white", color: "black", fontFamily: "sans-serif", padding: "4px", lineHeight: "20px" }}>
      Ordinary row {context.index}
    </div>}
  />;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
