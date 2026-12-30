// Synthetic, test-only module. Import only into the exact neutral fixture.
import { useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { RangeMap } from "../../src/shared/virtual/rangeMap";
import { VirtualList } from "../../src/shared/virtual/VirtualListEngine";

const MARKER = "virtual-range-map-allocation-v1-2";
const N = 2000;
const PULSES = 60;
type Row = { id: string; height: number };
type Counts = { id: number; size: number; phase: string };
const rows: Row[] = Array.from({ length: N }, (_, i) => ({ id: "row-" + i, height: 30 }));
const getKey = (item: Row) => item.id;
const estimateSize = () => 30;
const renderRow = (item: Row) => <div data-synthetic-row={item.id} style={{ height: item.height, boxSizing: "border-box", margin: 0, padding: 0 }}>{item.id}</div>;

export function mount() {
  if (location.pathname !== "/__byok-api__/__fixture_bootstrap__" ||
      !/^http:\/\/127\.0\.0\.1:\d+$/.test(location.origin) ||
      document.documentElement.dataset.fixtureBootstrap !== MARKER ||
      "__TAURI_INTERNALS__" in window || document.querySelector("[data-range-allocation-host]")) {
    throw Error("Exact neutral fixture required");
  }
  const proto = RangeMap.prototype;
  const rawCount = Object.getOwnPropertyDescriptor(proto, "count")?.get;
  const rawTotal = Object.getOwnPropertyDescriptor(proto, "totalSize")?.get;
  const rebuild = Object.getOwnPropertyDescriptor(proto, "rebuildPrefixSums");
  if (!rawCount || !rawTotal || typeof rebuild?.value !== "function") throw Error("Expected original RangeMap shape");
  const originals = new Map<string, PropertyDescriptor>();
  const ids = new WeakMap<RangeMap, number>();
  const instances: Counts[] = [];
  const used = new Set<number>();
  let phase = "mount";
  let rebuilds = 0, resets = 0, changedUpdates = 0, changedDelta = 0, commits = 0;
  const mark = (map: RangeMap) => {
    const id = ids.get(map);
    if (id === undefined) throw Error("Geometry call before constructor instrumentation");
    used.add(id);
  };
  const replace = (name: string, replacement: PropertyDescriptor) => {
    const old = Object.getOwnPropertyDescriptor(proto, name);
    if (!old) throw Error("Missing method " + name);
    originals.set(name, old);
    Object.defineProperty(proto, name, { ...old, ...replacement });
  };
  // TypeScript's private method is a regular runtime prototype method.
  // This test records object identity, not elapsed wall-clock latency.
  // WeakMap avoids retaining the discarded objects themselves.
  replace("rebuildPrefixSums", { value: function(this: RangeMap, ...args: unknown[]) {
    if (!ids.has(this)) {
      const id = instances.length + 1;
      ids.set(this, id);
      instances.push({ id, size: rawCount.call(this), phase });
    }
    rebuilds++;
    return rebuild.value.apply(this, args);
  } });
  for (const name of ["count", "totalSize"] as const) {
    const original = Object.getOwnPropertyDescriptor(proto, name)?.get;
    if (!original) throw Error("Missing original getter");
    replace(name, { get: function(this: RangeMap) { mark(this); return original.call(this); } });
  }
  for (const name of ["sizeAt", "positionAt", "indexAt", "indexAfter", "reset", "updateSize"] as const) {
    const original = Object.getOwnPropertyDescriptor(proto, name)?.value;
    if (typeof original !== "function") throw Error("Missing original method");
    replace(name, { value: function(this: RangeMap, ...args: unknown[]) {
      mark(this);
      const result = original.apply(this, args);
      if (name === "reset") resets++;
      if (name === "updateSize" && result !== 0) { changedUpdates++; changedDelta += Number(result); }
      return result;
    } });
  }
  let setPulse: (() => void) | null = null;
  let setGrowth: ((id: string, height: number) => void) | null = null;
  let setReplacement: (() => void) | null = null;
  let anchorNode: Element | null = null;
  const host = document.createElement("div");
  host.dataset.rangeAllocationHost = "";
  Object.assign(host.style, { position: "relative", width: "420px", height: "300px", margin: "24px", fontSize: "13px" });
  document.body.replaceChildren(host);
  function Fixture() {
    const [items, setItems] = useState(rows);
    const [pulse, pulseState] = useState(0);
    useLayoutEffect(() => { commits++; });
    useLayoutEffect(() => {
      setPulse = () => flushSync(() => pulseState(v => v + 1));
      setGrowth = (id, height) => flushSync(() => setItems(previous => previous.map(item => item.id === id ? { ...item, height } : item)));
      setReplacement = () => flushSync(() => setItems(previous => previous.map((item, i) => i === 0 ? { ...item, id: "row-replaced-zero" } : item)));
      return () => { setPulse = null; setGrowth = null; setReplacement = null; };
    }, []);
    return <div data-synthetic-pulse={pulse}>
      <VirtualList items={items} getKey={getKey} estimateSize={estimateSize} renderItem={renderRow}
        overscan={2} keyboardScrollLabel="Synthetic range allocation viewport"
        style={{ height: 300, width: 420 }} />
    </div>;
  }
  const root = createRoot(host);
  flushSync(() => root.render(<Fixture />));
  const viewport = () => {
    const candidates = [...host.querySelectorAll<HTMLElement>('[role="region"][aria-label="Synthetic range allocation viewport"]')];
    if (candidates.length !== 1 || getComputedStyle(candidates[0]).overflowY !== "auto" || candidates[0].clientHeight <= 0)
      throw Error("Expected exact current scroll viewport");
    return candidates[0];
  };
  const stats = () => ({
    constructed: instances.length, used: [...used].sort((a,b) => a-b),
    discarded: instances.filter(x => !used.has(x.id)).length,
    constructorRowSlots: instances.reduce((n,x) => n + x.size, 0),
    discardedRowSlots: instances.filter(x => !used.has(x.id)).reduce((n,x) => n+x.size,0),
    instances: instances.map(x => ({ ...x })), rebuilds, resets, changedUpdates, changedDelta, commits,
  });
  const snapshot = () => {
    const vp=viewport(),vr=vp.getBoundingClientRect();
    const mounted=[...vp.querySelectorAll<HTMLElement>("[data-index]")].map(node=>{
      const item=node.querySelector<HTMLElement>("[data-synthetic-row]"),r=node.getBoundingClientRect(),i=Number(node.dataset.index);
      if(!item||!Number.isInteger(i))throw Error("Expected unique synthetic measured row");
      return { index:i,id:item.dataset.syntheticRow,top:r.top-vr.top,bottom:r.bottom-vr.top,height:r.height,
        inViewport:r.bottom>vr.top&&r.top<vr.bottom,fullyVisible:r.top>=vr.top-1&&r.bottom<=vr.bottom+1 };
    });
    const spacer=vp.querySelector<HTMLElement>("[data-index]")?.parentElement;
    return { ...stats(), pulse:Number(host.querySelector<HTMLElement>("[data-synthetic-pulse]")?.dataset.syntheticPulse),
      scrollTop:vp.scrollTop, scrollHeight:vp.scrollHeight, viewportHeight:vp.clientHeight,
      spacerHeight:spacer?.getBoundingClientRect().height ?? null,
      viewportRect:{left:vr.left,top:vr.top,right:vr.right,bottom:vr.bottom},
      mounted, anchorStillMounted:anchorNode===null?null:anchorNode.isConnected&&vp.contains(anchorNode),
      documentFocused:document.hasFocus() };
  };
  return {
    snapshot,
    pulses() { phase="stable-pulses"; if(!setPulse)throw Error("No fixture commit handler"); for(let i=0;i<PULSES;i++)setPulse(); },
    markScroll() { phase="native-wheel"; },
    growAboveAnchor() {
      phase="measure-growth";
      const s=snapshot(),anchor=s.mounted.find(r=>r.fullyVisible);
      const above=anchor&&s.mounted.find(r=>r.index===anchor.index-1);
      if(!anchor||!above||above.height!==30||!anchor.id||!above.id||!setGrowth)throw Error("No measured overscan predecessor");
      anchorNode=viewport().querySelector('[data-synthetic-row="'+anchor.id+'"]');
      if(!anchorNode)throw Error("Missing exact original anchor");
      setGrowth(above.id,60);
      return {anchor:anchor.id,anchorIndex:anchor.index,anchorTop:anchor.top,grown:above.id,oldHeight:above.height,delta:30};
    },
    shrinkGrown(id: string) { phase="measure-shrink"; if(!setGrowth)throw Error("No growth handler"); setGrowth(id,30); },
    replaceFirst() { phase="signature-reset"; if(!setReplacement)throw Error("No replacement handler"); setReplacement(); },
    dispose() {
      flushSync(()=>root.unmount());
      host.remove();
      for(const [name,descriptor] of originals)Object.defineProperty(proto,name,descriptor);
    }
  };
}
