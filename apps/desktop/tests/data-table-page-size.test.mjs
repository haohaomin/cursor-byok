import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";
import { transformWithOxc } from "vite";

// Run the real JSX callbacks with synthetic hooks and leaves, without a DOM or network.
const ui = new URL("../src/shared/ui/", import.meta.url);
async function componentSource(filename, name) {
  const source = await readFile(new URL(filename, ui), "utf8");
  const { code } = await transformWithOxc(source, filename, {
    jsx: { runtime: "classic", pragma: "el", pragmaFrag: "frag" },
  });
  return code
    .replace(/^import [^\n]+;\s*$/gm, "")
    .replace(/^export (?=(function|const)\b)/gm, "") + "\n" + name;
}

const [tableSource, paginationSource, selectSource] = await Promise.all([
  componentSource("DataTable.tsx", "DataTable"),
  componentSource("Pagination.tsx", "Pagination"),
  componentSource("Select.tsx", "Select"),
]);

function hooks() {
  const slots = [];
  let cursor = 0, pending = [];
  const useState = initial => {
    const i = cursor++;
    if (!(i in slots)) slots[i] = initial;
    return [slots[i], value => { slots[i] = typeof value === "function" ? value(slots[i]) : value; }];
  };
  const useEffect = (callback, deps) => {
    const i = cursor++, previous = slots[i];
    if (!previous || deps.some((value, n) => !Object.is(value, previous.deps[n]))) {
      pending.push(() => {
        previous?.cleanup?.();
        slots[i] = { deps, cleanup: callback() };
      });
    }
  };
  return {
    useState, useEffect, useLayoutEffect: useEffect,
    useMemo: select => select(),
    useRef: current => {
      const i = cursor++;
      if (!(i in slots)) slots[i] = { current };
      return slots[i];
    },
    useId: () => "test-page-size-listbox",
    render(component, props) {
      cursor = 0;
      let element = component(props);
      if (element.type?.name === "PaginatedDataTable") element = element.type(element.props);
      pending.splice(0).forEach(effect => effect());
      return element;
    },
  };
}

const el = (type, props, ...children) => ({ type, props: props ?? {}, children });
const frag = Symbol("fragment");
const trans = (text, params = {}) => text.replace(/\{(\w+)\}/g, (_, field) => String(params[field]));
const styles = new Proxy({}, { get: (_, name) => String(name) });
const leaf = () => null;
const virtualList = () => null;
const nodes = value => Array.isArray(value) ? Array.from(value).flatMap(nodes)
  : value?.type ? [value, ...nodes(value.children)] : [];
function one(tree, matches) {
  const found = nodes(tree).filter(matches);
  assert.equal(found.length, 1);
  return found[0];
}
function keys(from, to) {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

function fixture() {
  const SelectHooks = hooks(), TableHooks = hooks(), PagerHooks = hooks();
  const env = { el, frag, t: trans, styles, controls: styles, Icon: leaf };
  const Select = vm.runInNewContext(selectSource, {
    ...env, ...SelectHooks, forwardRef: render => render,
    useKeepAliveContext: () => ({ active: false, _cacheKey: "" }),
    chevronDownIcon: "", VirtualList: virtualList, createPortal: child => child,
    document: { body: {}, addEventListener() {}, removeEventListener() {} },
  });
  const Pagination = vm.runInNewContext(paginationSource, {
    ...env, ...PagerHooks, Select, TooltipTrigger: leaf,
    chevronDoubleLeftIcon: "", chevronDoubleRightIcon: "", chevronLeftIcon: "", chevronRightIcon: "",
  });
  const DataTable = vm.runInNewContext(tableSource, {
    ...env, ...TableHooks, Pagination, ScrollableContent: leaf,
  });
  const tableProps = {
    rows: keys(1, 61).map(id => ({ id })), columns: [{ key: "id", header: "Call ID", render: row => row.id }],
    rowKey: row => row.id,
  };
  function snapshot() {
    const tree = TableHooks.render(DataTable, tableProps);
    const props = one(tree, node => node.type === Pagination).props;
    const controls = PagerHooks.render(Pagination, props);
    const tbody = one(tree, node => node.type?.name === "PageBody");
    return {
      page: props.page, pageSize: props.pageSize, pageCount: props.pageCount,
      rows: nodes(tbody).filter(node => node.type === "td").map(node => node.children[0]),
      selectProps: one(controls, node => node.type === Select).props,
      button: name => one(controls, node => node.type === "button" && node.props["aria-label"] === name),
    };
  }
  const trigger = tree => one(tree, node => node.type === "button" && node.props["aria-haspopup"] === "listbox");
  return {
    snapshot,
    press(name) {
      const control = snapshot().button(name);
      assert.equal(control.props.disabled, false);
      control.props.onClick({ detail: 1 });
      return snapshot();
    },
    choose(size, input = "click") {
      const { selectProps } = snapshot();
      const render = () => SelectHooks.render(Select, selectProps);
      trigger(render()).props.onClick();
      const menu = render();
      assert.equal(trigger(menu).props["aria-expanded"], true);
      const list = one(menu, node => node.type === virtualList);
      const choices = Array.from(list.props.items, list.children[0]);
      const index = list.props.items.findIndex(item => item.value === String(size));
      assert.notEqual(index, -1);
      if (input === "enter") {
        assert.equal(choices[index].props["data-active"], true);
        let handled = false;
        trigger(menu).props.onKeyDown({ key: "Enter", preventDefault() { handled = true; } });
        assert.equal(handled, true);
      } else {
        choices[index].props.onClick();
      }
      assert.equal(trigger(render()).props["aria-expanded"], false);
      return snapshot();
    },
  };
}

test("confirming the initial page size keeps the first page", () => {
  const app = fixture();
  const state = app.choose(20);
  assert.equal(state.page, 1);
  assert.equal(state.pageSize, 20);
  assert.deepEqual(state.rows, keys(1, 20));
});

test("clicking the active page size keeps the current page and rows", () => {
  const app = fixture();
  assert.equal(app.press("下一页").page, 2);
  const state = app.choose(20);
  assert.equal(state.page, 2);
  assert.equal(state.pageSize, 20);
  assert.deepEqual(state.rows, keys(21, 40));
});

test("pressing Enter on the active size keeps the last page and its buttons", () => {
  const app = fixture();
  const last = app.press("最后一页");
  assert.equal(last.page, 4);
  assert.deepEqual(last.rows, [61]);
  const state = app.choose(20, "enter");
  assert.equal(state.page, 4);
  assert.deepEqual(state.rows, [61]);
  assert.equal(state.button("上一页").props.disabled, false);
  assert.equal(state.button("下一页").props.disabled, true);
  assert.equal(state.button("最后一页").props.disabled, true);
});

test("changing size returns to the first page and preserves the bounds", () => {
  const app = fixture();
  app.press("最后一页");
  const resized = app.choose(50);
  assert.deepEqual([resized.page, resized.pageCount, resized.pageSize], [1, 2, 50]);
  assert.deepEqual(resized.rows, keys(1, 50));
  assert.equal(resized.button("上一页").props.disabled, true);
  const last = app.press("下一页");
  assert.deepEqual(last.rows, keys(51, 61));
  assert.equal(last.button("下一页").props.disabled, true);
  const all = app.choose(100);
  assert.deepEqual([all.page, all.pageCount, all.pageSize], [1, 1, 100]);
  assert.deepEqual(all.rows, keys(1, 61));
  for (const direction of ["第一页", "上一页", "下一页", "最后一页"]) {
    assert.equal(all.button(direction).props.disabled, true);
  }
});
