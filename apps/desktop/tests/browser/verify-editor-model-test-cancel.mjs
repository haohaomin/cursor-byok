import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile,readdir} from "node:fs/promises";
import {extname,resolve} from "node:path";
import check from "./editor-model-test-cancel.check.js";

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");

const [dir="dist",mode="candidate"] = process.argv.slice(2);
assert(["baseline","candidate"].includes(mode));
const dist = resolve(dir), origin="http://127.0.0.1:39880", base="/__byok-api__";
const index=await readFile(resolve(dist,"index.html"));
const mimes={".js":"application/javascript",".css":"text/css",".svg":"image/svg+xml",".png":"image/png",".ico":"image/x-icon",
  ".ttf":"font/ttf",".woff2":"font/woff2",".woff":"font/woff",".json":"application/json"};
const assets=new Map();
for(const n of await readdir(resolve(dist,"assets"))){
  assert(/^[\w.-]+$/.test(n));const type=mimes[extname(n)];assert(type);
  assets.set(base+"/assets/"+n,{type,body:await readFile(resolve(dist,"assets",n))});
}
const fakeHash="fixture-r58-model";
const fakeModel={
  model_hash:fakeHash,created_at_ms:1,updated_at_ms:1,sort_order:1,model_id:"fixture-do-not-contact",display_name:"Inert trial model",
  type:"openai",group_name:null,base_url:"https://fixture.invalid",api_key:"inert-fixture-not-a-credential",
  tooltip_data:"",use_full_url:false,openai_endpoint:"/v1/responses",reasoning_effort:null,
  custom_headers:{},custom_headers_enabled:false,openai_extra_params:{},openai_extra_params_enabled:false,
  anthropic_extra_params:{},anthropic_extra_params_enabled:false,strip_images:false,anthropic_thinking_effort:null,
  system_prompt:"",system_prompt_enabled:false,system_prompt_position:"after",context_window_tokens:null,
  max_completion_tokens:null,anthropic_max_tokens:null,thinking_budget_tokens:null,
};
const overview={metrics:{llm_calls:0,successful_calls:0,failed_calls:0,token_usage:0,prompt_tokens:0,input_tokens:0,
  cache_read_tokens:0,cache_write_tokens:0,output_tokens:0},model_usage:[],token_usage_series:[],token_usage_granularity:"day"};
const reads=new Map(Object.entries({
  "/models":[fakeModel],"/overview":overview,"/channels":{channels:[],selection:{mode:"all"}},
  "/aliases":[],"/aliases/settings":{},"/aliases/metrics":[],"/settings/observability":{detailed:false},
  "/settings/ports":{proxy_port:0,service_port:0},
  "/settings/token-pricing":{global:{input_per_million:1,output_per_million:2,cache_read_per_million:0,cache_write_per_million:0},models:[]},
  "/harness/cursor/status":{platform:"linux",ca:"ready",configured_models:1,enabled_models:1,integration:"enabled",settings_applied:true,proxy_url:null,ca_install_command:null},
  "/plugins/runtime":{state:"uninitialized"},"/plugins":[],"/llm-calls":[],
}));
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const checkedBytes = await readFile(new URL("./editor-model-test-cancel.check.js",import.meta.url));
const modelFor = (id) => {
  if (id===fakeHash) return fakeModel;
  return {...fakeModel,model_hash:id,display_name:"Inert batch control model",model_id:"fixture-other-model"};
};
const batchHash="fixture-r58-other";
const harmlessGetReads=(batch)=>batch ? new Map([...reads,["/models",[fakeModel,modelFor(batchHash)]]]) : reads;
const testApi = /^\/__byok-api__\/api\/models\/(fixture-r58-(?:model|other))\/test\/([a-f\d-]+)$/;
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE,
  args:["--disable-background-networking","--disk-cache-size=1048576"]});
try{
  const open=async ({batch=false,manualClock=false}={})=>{
    const context=await browser.newContext({locale:"en-US",timezoneId:"UTC",colorScheme:"light",viewport:{width:1240,height:900},
      serviceWorkers:"block",acceptDownloads:false});
    const failures={outside:[],unknown:[],unexpectedMethods:[],sockets:[],downloads:[],exceptions:[],consoleErrors:[],fixtureDelivery:[]};
    const allowedModels=new Set(batch?[fakeHash,batchHash]:[fakeHash]);
    const localReads=harmlessGetReads(batch);
    const posts=[],deletes=[],trace=[];
    const expectedHttpErrorCodes=new Set();
    let cannedReads=0,docLoads=0,closing=false;
    const page=await context.newPage();
    page.setDefaultTimeout(10000);
    await context.routeWebSocket(/.*/,s=>{failures.sockets.push("blocked");s.close();});
    page.on("pageerror",e=>failures.exceptions.push(e.message));
    page.on("console",m=>{
      if(m.type()!=="error")return;
      const http=m.text().match(/^Failed to load resource:.*\b(409|502|503)\b/);
      if(!http||!expectedHttpErrorCodes.has(Number(http[1])))failures.consoleErrors.push(m.text());
    });
    page.on("download",()=>failures.downloads.push("blocked"));
    page.on("requestfailed",req=>{
      const all=req.method()==="POST"?posts:req.method()==="DELETE"?deletes:null;
      const slot=all?.find(x=>x.request===req);
      if(!slot)return;
      slot.aborted=true;
      slot.abortReason=req.failure()?.errorText;
      trace.push([req.method(),slot.model,slot.id,"local transport ended",slot.abortReason]);
    });
    await context.route("**/*",async route=>{
      const req=route.request(),u=new URL(req.url()),m=req.method();
      if(u.origin!==origin){failures.outside.push("blocked origin");return route.abort();}
      if(m==="GET"){
        if(u.pathname===base||u.pathname===base+"/"){docLoads++;return route.fulfill({body:index,contentType:"text/html"});}
        if(u.pathname===base+"/api/settings/theme.js")return route.fulfill({body:'document.documentElement.dataset.themePreference="default-light";',contentType:"application/javascript"});
        if(u.pathname===base+"/favicon.ico"||u.pathname==="/favicon.ico")return route.fulfill({status:204});
        const a=assets.get(u.pathname);
        if(a)return route.fulfill({body:a.body,contentType:a.type});
        if(u.pathname.startsWith(base+"/api/")){
          const v=localReads.get(u.pathname.slice(base.length+4));
          if(v!==undefined){cannedReads++;return route.fulfill({json:v});}
        }
        failures.unknown.push(u.pathname);return route.abort();
      }
      const matched=testApi.exec(u.pathname);
      if(!matched||!allowedModels.has(matched[1])||(m!=="POST"&&m!=="DELETE")){
        failures.unexpectedMethods.push(m);return route.abort();
      }
      const [,model,id]=matched;
      if((m==="POST"&&posts.some(x=>x.id===id))||(m==="DELETE"&&!posts.some(x=>x.model===model&&x.id===id))){
        failures.fixtureDelivery.push("unrecognized synthetic test generation");return route.abort();
      }
      let release;
      const gate=new Promise(r=>{release=r;});
      const slot={model,id,request:req,aborted:false,abortReason:null,response:null,settled:false,release};
      (m==="POST"?posts:deletes).push(slot);
      trace.push([m,model,id,"outstanding"]);
      const reply=await gate;
      if(closing||slot.aborted||!reply)return;
      try {
        if(reply.status===204)await route.fulfill({status:204});
        else await route.fulfill({status:reply.status,json:reply.json});
        slot.settled=true;
      } catch(cause) {
        if(!slot.aborted&&!closing)failures.fixtureDelivery.push(cause instanceof Error?cause.message:String(cause));
      }
    });
    if(manualClock)await page.clock.install({time:Date.UTC(2026,0,8,12)});
    const url=origin+base+"/?fixture=editor-cancel-r58"+(batch?"-batch":"")+"#/harness/cursor";
    const response=await page.goto(url);assert.equal(response?.status(),200);
    const snapshot=x=>({model:x.model,id:x.id,aborted:x.aborted,abortReason:x.abortReason,status:x.response?.status??null,settled:x.settled});
    const waitFor=async(condition,label)=>{
      const end=Date.now()+8000;
      while(!condition()&&Date.now()<end)await new Promise(r=>setTimeout(r,20));
      assert(condition(),label);
    };
    const waitCalls=async(kind,n)=>{
      const slots=kind==="POST"?posts:deletes;
      await waitFor(()=>slots.length>=n,"Expected "+n+" intercepted "+kind+" fixtures");
    };
    const reply=(kind,i,status,code)=>{
      const slots=kind==="POST"?posts:deletes;
      const s=slots[i];
      assert(s, "Missing exact synthetic attempt");
      assert(!s.response,"Do not reply twice to a synthetic attempt");
      assert([200,204,409,502,503].includes(status));
      const json=status===200
        ? {duration_ms:50,first_valid_response_ms:2,output_tokens:1,tokens_per_second:20,tokens_estimated:false,output:"inert"}
        : {code:code??"unavailable",message:"Controlled fixture status "+status};
      if(status>=400)expectedHttpErrorCodes.add(status);
      s.response={status,json};
      trace.push([kind,s.model,s.id,"fixture allowed reply",status,code??null]);
      s.release(s.response);
    };
    return {page,waitCalls,waitFor,reply,
      state:()=>({posts:posts.map(snapshot),deletes:deletes.map(snapshot),trace:trace.slice()}),
      finish:async()=>{
        assert.equal(page.url(),url);assert.equal(docLoads,1);
        assert(Object.values(failures).every(x=>x.length===0),JSON.stringify(failures));
        closing=true;
        for(const slot of [...posts,...deletes])if(!slot.response)slot.release(null);
        await context.close();
        return {failures,docLoads,cannedReads,posts:posts.map(snapshot),deletes:deletes.map(snapshot),trace};
      }};
  };
  const outcome=await check({mode,open},assert);
  console.log(JSON.stringify({mode,standardDist:true,fixtureAsEntry:false,syntheticOnly:true,
    actualNetwork:0,actualModels:0,modelSettingsWrites:0,
    indexSHA:hash(index),testSHA:hash(checkedBytes),chrome:browser.version(),outcome}));
}finally{await browser.close();console.log("STANDARD_CHROMIUM_CLOSED=true");}
