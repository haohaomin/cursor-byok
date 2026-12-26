import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { compileFunction } from "node:vm";
import { parse } from "@babel/parser";
import { createElement, Fragment, useId } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { transformWithOxc } from "vite";

// Use the real TSX and an explicit module map, without a dev server or DOM.
async function loadTsx(path, exportName) {
  const file = fileURLToPath(new URL(path, import.meta.url));
  const { code } = await transformWithOxc(readFileSync(file, "utf8"), file, {
    jsx: { runtime: "classic", pragma: "createElement", pragmaFrag: "Fragment" },
  });
  const nodes = parse(code, { sourceType: "module" }).program.body;
  return (modules) => {
    const locals = { createElement, Fragment, t: (message) => message };
    let body = code;
    for (const node of [...nodes].reverse()) {
      if (node.type === "ImportDeclaration") {
        assert.ok(Object.hasOwn(modules, node.source.value), node.source.value);
        const module = modules[node.source.value];
        for (const spec of node.specifiers) {
          locals[spec.local.name] = spec.type === "ImportNamespaceSpecifier" ? module
            : module[spec.type === "ImportDefaultSpecifier" ? "default" : spec.imported.name];
        }
        body = body.slice(0, node.start) + body.slice(node.end);
      } else if (node.type === "ExportNamedDeclaration") {
        assert.ok(node.declaration, "expected an exported declaration");
        body = body.slice(0, node.start) + body.slice(node.declaration.start);
      }
    }
    const run = compileFunction(body + "\nreturn " + exportName + ";", Object.keys(locals), { filename: file });
    return run(...Object.values(locals));
  };
}

const button = await loadTsx("../src/shared/ui/Button.tsx", "Button");
const Button = button({ "./Controls.module.scss": { default: {} } });
const images = await loadTsx("../src/features/calls/ConversationImages.tsx", "ConversationImages");

function mountImages() {
  let resolve, reject, start, cursor = 0;
  const state = [];
  const pendingMetadata = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  const requests = [];
  const ConversationImages = images({
    react: {
      useId,
      useEffect(effect) { start ??= effect; },
      useRef(value) { const i = cursor++; return state[i] ??= { current: value }; },
      useState(initial) {
        const i = cursor++;
        if (!(i in state)) state[i] = initial;
        return [state[i], (value) => { state[i] = typeof value === "function" ? value(state[i]) : value; }];
      },
    },
    "../../shared/api": { api: {
      generatedImages(id) { requests.push(id); return pendingMetadata; },
      generatedImageUrl(_id, image) { return "/fake-image/" + image; },
      generatedArchiveUrl() { return "/fake-archive.zip"; },
    } },
    "../../shared/ui/Button": { Button },
    "./CallDetails.module.scss": { default: { empty: "empty", gallery: "gallery", imageStage: "imageStage" } },
  });
  const render = () => {
    cursor = 0;
    let host;
    const html = renderToStaticMarkup(createElement(() => (host = ConversationImages({ callId: "fake-call" }))));
    return { host, html };
  };
  const first = render();
  start();
  assert.deepEqual(requests, ["fake-call"]);
  return { first, render, async publish(value) {
    if (value instanceof Error) reject(value);
    else resolve(value);
    await new Promise(setImmediate);
    assert.deepEqual(requests, ["fake-call"]);
    return render();
  } };
}

function expectStatic({ host, html }, copy, role) {
  assert.equal(host.type, "section");
  assert.equal(host.props.tabIndex, 0);
  assert.equal(host.props["aria-label"], "对话图片");
  const note = host.props.children.type === Fragment ? host.props.children.props.children[0] : host.props.children;
  assert.ok(note.props.id);
  assert.equal(host.props["aria-describedby"], note.props.id);
  assert.equal(note.props.role, role);
  assert.equal((html.match(/tabindex="0"/g) ?? []).length, 1);
  assert.ok(html.includes(copy));
}

test("loading feedback has one sequential stop and a linked description", () => {
  expectStatic(mountImages().first, "加载中…");
});
test("empty feedback has one sequential stop and a linked description", async () => {
  expectStatic(await mountImages().publish([]), "此对话暂无可下载的原图。");
});
test("failure feedback keeps its labelled region and alert and offers a retry", async () => {
  const failure = await mountImages().publish(new Error("synthetic 503"));
  expectStatic(failure, "synthetic 503", "alert");
  assert.match(failure.html, /<button[^>]*>重试<\/button>/);
});
test("loading to ready keeps the keyed host and no extra sequential stop", async () => {
  const fixture = mountImages();
  const { host, html } = await fixture.publish([7]);
  assert.equal(host.type, fixture.first.host.type);
  assert.equal(host.key, fixture.first.host.key);
  assert.equal(host.props.tabIndex, -1);
  assert.equal((html.match(/<button[^>]* disabled=""/g) ?? []).length, 2);
  assert.match(html, /<a href="\/fake-archive.zip" download="generated-images.zip"/);
  assert.match(html, /<div class="imageStage" tabindex="0"/);
  assert.equal((html.match(/tabindex="0"/g) ?? []).length, 1);
});
test("ready gallery preserves the image stage and ArrowRight advances the image", async () => {
  const fixture = mountImages();
  const { host, html } = await fixture.publish([7, 8]);
  assert.match(html, /<img[^>]*src="\/fake-image\/7"/);
  assert.equal(host.props.children[1].props.tabIndex, 0);
  let prevented = false;
  host.props.onKeyDown({ key: "ArrowRight", preventDefault() { prevented = true; } });
  assert.ok(prevented);
  assert.match(fixture.render().html, /<img[^>]*src="\/fake-image\/8"/);
});
