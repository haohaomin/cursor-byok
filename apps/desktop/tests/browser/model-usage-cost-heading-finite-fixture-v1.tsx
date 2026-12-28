// Test-only isolated React fixture: no application entry, store or service.
import { useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { KeepAlive, useKeepAliveContext } from "keepalive-for-react";
import { ModelUsageDialog, type UsageMetric } from "../../src/features/home/metrics/ModelUsageDialog";
import type { ModelTokenPricing, ModelUsage, TokenPricingSettings } from "../../src/shared/api";
import { setRuntimeLocale, type Locale } from "../../src/i18n/runtime";
import { setNumberFormatLocale } from "../../src/shared/utils/numberFormat";
import "../../src/styles/globals.scss";

const marker = "model-usage-cost-heading-finite-v1";
const scenes = {
  "zh-light": { locale:"zh-CN" as Locale, theme:"default-light" },
  "en-dark": { locale:"en-US" as Locale, theme:"default-dark" },
};
type Scene = keyof typeof scenes;
const hash = (i:number) => i.toString(16).padStart(16,"0");
const fields = ["input_per_million","output_per_million","cache_read_per_million","cache_write_per_million"] as const;
function prices(a:number,b:number,c:number,d:number):TokenPricingSettings {
  return Object.freeze({input_per_million:a,output_per_million:b,cache_read_per_million:c,cache_write_per_million:d});
}
function row(id:number,name:string,tokens:readonly [number,number,number,number]):ModelUsage {
  const [input,output,read,write]=tokens,prompt=input+read+write;
  return Object.freeze({
    model_hash:hash(id),model_id:"fictional-cost-"+id,display_name:name,
    provider_type:"openai-responses",provider_url:"https://fictional.invalid/v1/responses",
    metrics:Object.freeze({llm_calls:1,successful_calls:1,failed_calls:0,token_usage:prompt+output,prompt_tokens:prompt,
      input_tokens:input,output_tokens:output,cache_read_tokens:read,cache_write_tokens:write}),
  });
}
function requireNeutral() {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(location.origin) ||
      location.pathname!=="/__byok-api__/__fixture_bootstrap__" || location.search || location.hash ||
      document.documentElement.dataset.fixtureBootstrap!==marker || "__TAURI_INTERNALS__" in window ||
      document.querySelector("[data-usage-heading-host]"))
    throw Error("Exact isolated built synthetic cost heading");
}
function mount(scene:Scene) {
  requireNeutral();
  if(!Object.hasOwn(scenes,scene))throw Error("Invalid scene");
  const {locale,theme}=scenes[scene];
  setRuntimeLocale(locale);setNumberFormatLocale(locale);
  document.documentElement.lang=locale;document.documentElement.dataset.theme=theme;
  const global=prices(2,3,4,5);
  // Canonical distinct fictional identities, sorted as the actual overview by usage.
  const rows:ModelUsage[]=[
    row(1,"Fictional ordinary cost",[1_000_000,2_000_000,250_000,0]),
    row(2,"Fictional genuine overflow",[2_000_000,0,0,0]),
    row(3,"Fictional finite heading",[1,1,1,1]),
  ];
  const overrides:ModelTokenPricing[]=[
    Object.freeze({model_hash:hash(2),...prices(Number.MAX_VALUE,0,0,0)}),
    Object.freeze({model_hash:hash(3),...prices(1e308,1e308,1e308,1e308)}),
  ];
  Object.freeze(rows);Object.freeze(overrides);
  const host=document.createElement("div");host.dataset.usageHeadingHost=scene;
  Object.assign(host.style,{margin:"24px",height:"calc(100% - 48px)"});document.body.appendChild(host);
  let commits=0,active=false,current:UsageMetric|null=null,opens=0,closes=0;
  function Fixture() {
    const [metric,setMetric]=useState<UsageMetric|null>(null);
    const owner=useKeepAliveContext();
    useLayoutEffect(()=>{active=owner.active;current=metric;commits++;});
    return <div data-usage-heading-scene={scene} data-active={owner.active?"true":"false"}>
      <button type="button" data-fixture-cost-opener onClick={()=>{opens++;setMetric("cost")}}>Fictional cost details</button>
      <ModelUsageDialog metric={metric} rows={rows} pricing={global} modelPricing={overrides}
        onClose={()=>{closes++;setMetric(null)}}/>
    </div>;
  }
  const root=createRoot(host);
  flushSync(()=>root.render(<KeepAlive activeCacheKey={marker} max={1} enableActivity={false}><Fixture/></KeepAlive>));
  return {
    snapshot:()=>({scene,active,metric:current,commits,opens,closes,
      inputs:rows.map(r=>({name:r.display_name,tokens:[r.metrics.input_tokens,r.metrics.output_tokens,r.metrics.cache_read_tokens,r.metrics.cache_write_tokens],
        tokenUsage:r.metrics.token_usage,prices:fields.map(f=>(overrides.find(x=>x.model_hash===r.model_hash)??global)[f])})),
      unique:new Set(rows.map(x=>x.model_hash)).size===rows.length,overrides:overrides.length,
    }),
    dispose:()=>{root.unmount();host.remove()},
  };
}
requireNeutral();
Object.defineProperty(window,"__usageHeadingMount",{value:mount,writable:false,configurable:false});
