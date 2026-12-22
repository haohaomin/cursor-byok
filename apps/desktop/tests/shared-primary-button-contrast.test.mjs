import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { transformWithOxc } from "vite";

const source = new URL("../src/", import.meta.url);
const get = path => readFile(new URL(path, source), "utf8");
const [buttonCode, controls, themes, overview, globals] = await Promise.all([
  "shared/ui/Button.tsx", "shared/ui/Controls.module.scss", "styles/_themes.scss",
  "features/home/overview/OverviewTimeRangeFilter.tsx", "styles/globals.scss",
].map(get));
const css = new Proxy({}, { get: (_, name) => String(name) });
const { code } = await transformWithOxc(buttonCode, "Button.tsx", { jsx: { runtime: "classic", pragma: "element" } });
const body = code.replace(/^import [^;]+;\s*$/gm, "").replace(/^export function /gm, "function ");
assert.doesNotMatch(body, /^(?:import|export)\s/m);
const Button = Function("element", "controls", body + "\nreturn Button")(createElement, css);
const render = props => renderToStaticMarkup(createElement(Button, props, "Synthetic label"));
const classes = html => html.match(/class="([^"]*)"/)?.[1].split(/\s+/) ?? [];

const baselinePrimary = controls.match(/^\.primary\s*\{([\s\S]*?)^\}/m)?.[1];
assert.match(baselinePrimary, /color: var\(--vscode-button-foreground\);/);
assert.match(baselinePrimary, /background: var\(--vscode-button-background\);/);
const scoped = controls.match(/^@media not all and \(forced-colors: active\) \{([\s\S]*?)^\}/m);
const darkSelector = ".primary:where(.sharedPrimaryButton:enabled)";
const lightSelector = ':where(:root[data-theme="default-light"]) ' + darkSelector;
function colorDeclaration(selector) {
  const match = scoped?.[1].split("\n").findIndex(line => line.trim() === selector + " {") ?? -1;
  if (match < 0) return undefined;
  return scoped[1].split("\n")[match + 1].match(/^\s*background-color: (#[a-f\d]{6});$/i)?.[1];
}
function themeToken(key, light) {
  const roots = themes.split(':root[data-theme="default-light"]');
  assert.equal(roots.length, 2);
  return roots[light ? 1 : 0].match(new RegExp("\\b" + key + ":\\s*(#[a-f0-9]{6}),", "i"))?.[1];
}
function luminance(hex) {
  assert.match(hex, /^#[a-f\d]{6}$/i);
  return [0.2126,0.7152,0.0722].reduce((total,weight,index) => {
    const normalized = parseInt(hex.slice(index*2+1,index*2+3),16)/255;
    return total + weight*(normalized<=0.04045 ? normalized/12.92 : ((normalized+0.055)/1.055)**2.4);
  },0);
}
function ratio(foreground, background) {
  const colors=[luminance(foreground),luminance(background)].sort((a,b)=>a-b);
  return (colors[1]+0.05)/(colors[0]+0.05);
}
function sourceBackground(html, light, forced = false) {
  if (classes(html).includes("sharedPrimaryButton") && !/ disabled(?:=""|[\s>])/.test(html) && !forced) {
    const found = colorDeclaration(light ? lightSelector : darkSelector);
    if (found) return found;
  }
  return themeToken("button-background", light);
}

for (const light of [true,false]) {
  test((light ? "light" : "dark") + " enabled shared primary foreground meets 4.5:1 using exact source colors", context => {
    const btn = render({ variant: "primary" });
    const foreground = themeToken("button-foreground",light);
    const background = sourceBackground(btn,light);
    assert.equal(foreground,"#ffffff");
    const actual=ratio(foreground,background);
    context.diagnostic(JSON.stringify({foreground,background,sourceContrast:actual}));
    assert.ok(actual>=4.5,"actual source contrast "+actual.toFixed(4)+" is below 4.5");
    assert.equal(background,light ? "#2667ec" : "#2969e4");
  });
}
test("only the new shared primary marker can use the scoped rules; disabled and forced are excluded by source", () => {
  assert.deepEqual(classes(render({ variant:"primary", size:"small" })),["primary","sharedPrimaryButton","small"]);
  assert.deepEqual(classes(render({ variant:"secondary" })),["secondary"]);
  assert.deepEqual(classes(render({})),["secondary"]);
  assert(scoped);
  assert.doesNotMatch(controls.replace(scoped[0],""),/\.sharedPrimaryButton/);
  assert.equal(scoped[1].match(/\.sharedPrimaryButton:enabled/g).length,2);
  const disabled=render({ variant:"primary", disabled:true });
  assert.match(disabled,/ disabled=""/);
  const primary=render({ variant:"primary" });
  for (const light of [true,false]) {
    assert.equal(sourceBackground(disabled,light),themeToken("button-background",light));
    assert.equal(sourceBackground(primary,light,true),themeToken("button-background",light));
    assert.equal(sourceBackground('<button class="primary">Native</button>',light),themeToken("button-background",light));
  }
});
test("native Apply and the existing hover/secondary/disabled CSS remain on their old paths", () => {
  assert.match(overview, /<button type="button" className=\{controls\.primary\} disabled=\{!customValid\}/);
  assert.doesNotMatch(overview,/sharedPrimaryButton/);
  assert.doesNotMatch(baselinePrimary,/:hover/);
  assert.match(baselinePrimary, /&:disabled \{ opacity: \.5;/);
  assert.match(controls,/&:hover \{ background: var\(--vscode-list-hoverBackground\); \}/);
  assert.match(globals,/button \{\s*cursor: pointer;\s*\}/);
  assert.equal(themeToken("button-background", true),"#317cff");
  assert.equal(themeToken("button-background", false),"#4489ff");
});
