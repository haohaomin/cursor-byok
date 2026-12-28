// Test-only direct React fixture for ordinary read-only ModelUsageDialog.
// Nothing imports the application entry or a transport, provider or settings store.
import { useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { KeepAlive, useKeepAliveContext } from "keepalive-for-react";
import { ModelUsageDialog, type UsageMetric } from "../../src/features/home/metrics/ModelUsageDialog";
import type { ModelTokenPricing, ModelUsage, TokenPricingSettings } from "../../src/shared/api";
import { setRuntimeLocale, type Locale } from "../../src/i18n/runtime";
import { setNumberFormatLocale } from "../../src/shared/utils/numberFormat";
import "../../src/styles/globals.scss";

const marker = "model-usage-token-price-lookup-v1";
const N = 2048;
const scenes = {
  "zh-light": { locale: "zh-CN" as Locale, theme: "default-light" },
  "en-dark": { locale: "en-US" as Locale, theme: "default-dark" },
};
type Scene = keyof typeof scenes;
type Counter = { identity: number; modelRates: number; globalRates: number };
const hash = (i: number) => (i + 1).toString(16).padStart(16, "0");
const fields = ["input_per_million", "output_per_million", "cache_read_per_million", "cache_write_per_million"] as const;

function requireNeutral() {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(location.origin) ||
      location.pathname !== "/__byok-api__/__fixture_bootstrap__" ||
      location.search || location.hash || document.documentElement.dataset.fixtureBootstrap !== marker ||
      "__TAURI_INTERNALS__" in window || document.querySelector("[data-usage-price-host]"))
    throw Error("Exact isolated built synthetic ModelUsageDialog fixture");
}

function observedPrices(target: object, values: readonly number[], counter: Counter, kind: "modelRates" | "globalRates") {
  fields.forEach((field, i) => Object.defineProperty(target, field, { enumerable: true, configurable: false,
    get() { ++counter[kind]; return values[i]; } }));
  return Object.freeze(target);
}

function mount(scene: Scene) {
  requireNeutral();
  if (!Object.hasOwn(scenes, scene)) throw Error("Invalid synthetic scene");
  const { locale, theme } = scenes[scene];
  setRuntimeLocale(locale);
  setNumberFormatLocale(locale);
  document.documentElement.lang = locale;
  document.documentElement.dataset.theme = theme;
  const counts: Counter[] = Array.from({length:2}, () => ({identity:0,modelRates:0,globalRates:0}));
  const overrides = [0, 1].map(revision => Array.from({length:N}, (_, i) => {
    // Sorted, unique canonical public-fictional hashes, finite nonnegative rates.
    const id = hash(i), value = {};
    Object.defineProperty(value, "model_hash", { enumerable:true, configurable:false,
      get() { ++counts[revision].identity; return id; } });
    const base = i === N - 1 ? [2,3,4,5] : i === N - 2 ? [6,7,8,9] : [1,1,1,1];
    return observedPrices(value, base.map(n => n + revision), counts[revision], "modelRates") as ModelTokenPricing;
  }));
  const globals = [0,1].map(revision => observedPrices({}, [1,2,3,4].map(n => n + revision*10),
    counts[revision], "globalRates") as TokenPricingSettings);
  // Actual Overview returns rows sorted by total token usage; all arithmetic is legal.
  const rows: ModelUsage[] = [
    { label:"A", index:N-1, input:4, output:3, read:2, write:1, calls:9, success:8 },
    { label:"B", index:N-2, input:3, output:2, read:1, write:0, calls:5, success:4 },
    { label:"C", index:8191, input:0, output:1, read:0, write:0, calls:1, success:1 },
  ].map(item => {
    const input=item.input*1_000_000,output=item.output*1_000_000,
      read=item.read*1_000_000,write=item.write*1_000_000,prompt=input+read+write;
    return Object.freeze({
      model_hash:hash(item.index),model_id:"fictional-public-model-"+item.label.toLowerCase(),
      display_name:"Fictional usage "+item.label,provider_type:"openai-responses",
      provider_url:"https://fictional.invalid/v1/responses",
      metrics:Object.freeze({llm_calls:item.calls,successful_calls:item.success,failed_calls:item.calls-item.success,
        token_usage:prompt+output,prompt_tokens:prompt,input_tokens:input,output_tokens:output,
        cache_read_tokens:read,cache_write_tokens:write}),
    });
  });
  const host=document.createElement("div");
  host.dataset.usagePriceHost=scene;
  Object.assign(host.style,{margin:"24px",height:"calc(100% - 48px)"});
  document.body.appendChild(host);
  let commits=0,current:UsageMetric|null=null,revision=0,active=false,opens:UsageMetric[]=[],closes=0,
    replace: (()=>void)|null=null;
  function Fixture() {
    const [metric,setMetric]=useState<UsageMetric|null>(null);
    const [generation,setGeneration]=useState(0);
    const state=useKeepAliveContext();
    useLayoutEffect(()=>{current=metric;revision=generation;active=state.active;commits++});
    useLayoutEffect(()=>{
      replace=()=>flushSync(()=>setGeneration(1));
      return ()=>{replace=null};
    },[]);
    const launch=(metric:UsageMetric)=>{opens.push(metric);setMetric(metric)};
    return <div data-usage-price-scene={scene} data-active={state.active ? "true" : "false"}>
      {(["tokens","calls","cache","cost"] as const).map(metric=><button type="button" key={metric}
        data-fixture-usage-open={metric} onClick={()=>launch(metric)}>{"Fictional "+metric+" details"}</button>)}
      <ModelUsageDialog metric={metric} rows={rows} pricing={globals[generation]} modelPricing={overrides[generation]}
        onClose={()=>{closes++;setMetric(null)}} />
    </div>;
  }
  const root=createRoot(host);
  // The installed package's default context is inactive. Use its real KeepAlive
  // active owner, not a fake context or a forced ModelUsageDialog state.
  flushSync(()=>root.render(<KeepAlive activeCacheKey={marker} max={1} enableActivity={false}><Fixture/></KeepAlive>));
  return {
    snapshot:()=>({scene,revision,active,metric:current,commits,opens:[...opens],closes,
      counts:counts.map(c=>({...c})),overrideCount:N,usageRows:rows.length}),
    replace:()=>{if(!replace||!active||revision!==0||current!==null||document.querySelector('[role="dialog"]'))
      throw Error("Replace only closed fictional pricing props");replace()},
    dispose:()=>{root.unmount();host.remove()},
  };
}
requireNeutral();
Object.defineProperty(window,"__usagePriceLookupMount",{value:mount,writable:false,configurable:false});
