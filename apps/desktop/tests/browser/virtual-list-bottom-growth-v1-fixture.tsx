import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { VirtualList } from "/src/shared/virtual/VirtualListEngine";

const items = Array.from({ length: 30 }, (_, index) => ({ id: "fixture-row-" + index }));
const getKey = (item: (typeof items)[number]) => item.id;
const estimateSize = () => 40;
type Audit = { growth: Array<{ index: number; height: number }>; denied: string[] };
const audit: Audit = { growth: [], denied: [] };
for (const type of ["pointerdown", "pointerup", "click", "keydown", "submit", "copy", "paste"]) {
  document.addEventListener(type, event => {
    audit.denied.push(event.type);
    event.preventDefault();
    event.stopImmediatePropagation();
  }, { capture: true, passive: false });
}
window.open = () => { audit.denied.push("open"); return null; };

function Fixture() {
  const [heights, setHeights] = useState<Record<number, number>>({});
  useEffect(() => {
    const controller = {
      marker: "virtual-list-bottom-growth-v1",
      audit,
      grow(index: number) {
        if (!Number.isInteger(index) || index < 0 || index >= items.length || audit.growth.length) {
          audit.denied.push("illegal fixture growth");
          throw Error("Only one ordinary synthetic row may grow");
        }
        audit.growth.push({ index, height: 100 });
        flushSync(() => setHeights({ [index]: 100 }));
      },
    };
    Object.assign(window, { virtualListBottomGrowthFixture: controller });
    return () => { delete (window as unknown as { virtualListBottomGrowthFixture?: unknown }).virtualListBottomGrowthFixture; };
  }, []);
  return <VirtualList
    className="fixture-list"
    items={items}
    getKey={getKey}
    estimateSize={estimateSize}
    overscan={2}
    itemGap={0}
    keyboardScrollLabel="Ordinary fixture list"
    style={{ width: "100%", height: "100vh" }}
    renderItem={(item, context) => <div
      data-fixture-row={item.id}
      style={{
        height: heights[context.index] ?? 40,
        boxSizing: "border-box",
        borderBottom: "1px solid #b8b8b8",
        background: "white",
        color: "black",
        fontFamily: "sans-serif",
        padding: "4px",
        lineHeight: "20px",
      }}
    >Ordinary row {context.index}</div>}
  />;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
