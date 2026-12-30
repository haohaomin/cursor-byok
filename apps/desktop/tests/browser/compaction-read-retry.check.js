// Photo-free, read-only real Settings diagnostic. No actual file access,
// compaction execution, upstream model, or preference write.
async (page,{mode="probe"}={})=>{
 const check=(ok,m)=>{if(!ok)throw Error(m)};
 check(["probe","candidate"].includes(mode),"Unknown mode");
 const root=new URL("/__byok-api__/tests/browser/compaction.html#/harness/cursor",page.url());
 check(/^http:\/\/127\.0\.0\.1:\d+$/.test(root.origin),"Only loopback fixture");
 const card=page.getByText("自动压缩设置",{exact:true}).locator("xpath=ancestor::section[1]");
 const edit=card.getByRole("button",{name:"编辑",exact:true});
 const retry=card.getByRole("button",{name:"重试",exact:true});
 const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
 async function nav(label,hash){
  await page.getByRole("link",{name:label,exact:true}).click();
  await page.waitForURL(u=>u.hash===hash);
 }
 async function start(healthy){
  const url=new URL(root.href);url.searchParams.set("initialCompactionRead",healthy?"healthy":"fault");
  await page.goto(url.href);
  await page.waitForFunction(()=>Boolean(window.compactionFixture));
  await page.getByRole("link",{name:"系统设置",exact:true}).waitFor();
  await page.evaluate(healthy=>{
   const old=window.fetch;
   const p=window.compactionReadProbe={healthy,forceHealthy:false,holdNext:false,release:null,reads:[],parsed:[],writes:0,writeAttempts:[]};
   const data=structuredClone(window.compactionFixture.settings);
   p.statuses=[];
   const observe=()=>{for(const node of document.querySelectorAll('[role="status"]')){const t=node.textContent.trim();if(t&&!p.statuses.includes(t))p.statuses.push(t);}};
   new MutationObserver(observe).observe(document.documentElement,{childList:true,subtree:true,characterData:true});
   window.fetch=(input,init)=>{
    const u=new URL(input instanceof Request?input.url:input,location.href);
    const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
    if(u.pathname.startsWith("/__byok-api__/api/")&&!(method==="GET"||method==="HEAD")){p.writes++;p.writeAttempts.push([method,u.pathname]);throw Error("Read-only synthetic management probe");}
    // Preset the independent commit card's locale via its synthetic GET to
    // prevent its automatic locale-sync PATCH; this probe permits no writes.
    if(u.pathname==="/__byok-api__/api/settings/commit"&&method==="GET"){
     return Promise.resolve(old(input,init)).then(async response=>{
      const data=await response.json();return Response.json({...data,prompt_locale:"zh-CN"});
     });
    }
    if(u.pathname!=="/__byok-api__/api/settings/compaction")return old(input,init);
    const index=p.reads.length,status=p.healthy||p.forceHealthy||index>=2?200:503;
    p.reads.push({index,status});
    const reply=()=>{
     const r=Response.json(status===200?data:{message:"Synthetic compaction read unavailable"},{status});
     for(const type of ["json","text"]){
      const parse=r[type].bind(r);
      r[type]=async()=>{const value=await parse();p.parsed.push({index,status});return value;};
     }
     return r;
    };
    if(p.holdNext){p.holdNext=false;return new Promise(resolve=>{p.release=()=>{p.release=null;resolve(reply());};});}
    return Promise.resolve(reply());
   };
  },healthy);
  await nav("系统设置","#/settings");
  await card.waitFor();
  await page.waitForFunction(()=>window.compactionReadProbe.parsed.length>=1);
  await frames();
 }
 const state=()=>page.evaluate(()=>({reads:window.compactionReadProbe.reads,parsed:window.compactionReadProbe.parsed,writes:window.compactionReadProbe.writes,statuses:window.compactionReadProbe.statuses,writeAttempts:window.compactionReadProbe.writeAttempts}));
 const canEdit=async()=>await edit.count()>0&&await edit.isEnabled();
 const retryReady=async()=>await retry.count()>0&&await retry.isEnabled()&&await retry.isVisible();
 const snapshot=async()=>({
  editable:await canEdit(), retryReady:await retryReady(),
  unavailable:await card.getByText("来源不可用",{exact:true}).count(),
  loading:await card.getByText("加载中…",{exact:true}).count(),
  state:await state()
 });
 await start(false);
 // Let the transient error clear; the card itself should explain and recover.
 const faultToast=page.getByRole("status").filter({hasText:"Synthetic compaction read unavailable"});
 await page.waitForTimeout(3000);
 await faultToast.waitFor({state:"detached",timeout:7000});
 const failed=await snapshot();
 check(failed.state.statuses.includes("Synthetic compaction read unavailable"),"Expected synthetic error notification to have appeared");
 check(!failed.editable&&failed.state.reads.length===1&&failed.state.writes===0,"Failed initial read cannot be editable or write: "+JSON.stringify(failed));
 let recovery;
 if(failed.retryReady){
  check(failed.unavailable>0,"Show persistent unavailable state rather than indefinite loading");
  await page.evaluate(()=>{window.compactionReadProbe.holdNext=true;});
  await retry.click();
  await page.waitForFunction(()=>typeof window.compactionReadProbe.release==="function");
  check(!await canEdit()&&!await retryReady(),"Retry must remain disabled while pending");
  if(await retry.count())await retry.evaluate(el=>el.click());
  check((await state()).reads.length===2,"Pending retry issued duplicate read");
  await page.evaluate(()=>window.compactionReadProbe.release());
  await page.waitForFunction(()=>window.compactionReadProbe.parsed.length===2);
  await frames();
  check(await retryReady()&&!await canEdit(),"A failed retry must permit another read");
  await retry.click();
  await page.waitForFunction(()=>window.compactionReadProbe.parsed.length===3);
  await edit.waitFor();
  check(await canEdit()&&await retry.count()===0&&await card.getByText("180",{exact:true}).count()===1,"Healthy retry must restore confirmed values");
  recovery={path:"in-place",state:await state()};
 }else{
  check(failed.loading===4&&!failed.unavailable,"Missing retry does not match the expected four misleading loading values");
  // Baseline fallback proves the settings are actually available on a future
  // route revisit, not that the user can recover while staying on this page.
  await page.evaluate(()=>{window.compactionReadProbe.forceHealthy=true});
  await nav("数据概览","#/");await card.waitFor({state:"hidden"});await page.waitForTimeout(700);
  await nav("系统设置","#/settings");
  await page.waitForFunction(()=>window.compactionReadProbe.parsed.length===2);
  await edit.waitFor();
  check(await canEdit()&&await card.getByText("180",{exact:true}).count()===1,"Route revisit can load the synthetic settings");
  recovery={path:"route-revisit-only",state:await state()};
 }
 check(recovery.state.writes===0,"Recovery must never patch compaction settings");
 await start(true);
 const healthy=await snapshot();
 check(healthy.editable&&healthy.state.reads.length===1&&healthy.state.writes===0&&!healthy.retryReady&&!healthy.loading,"Healthy read displays normal form without retry or write");
 const correct=failed.retryReady&&failed.unavailable>0&&recovery.path==="in-place";
 if(mode==="candidate")check(correct,"Initial read failure left no persistent failure/retry");
 return {passed:correct,mode,failed,recovery,healthy,correct};
}
