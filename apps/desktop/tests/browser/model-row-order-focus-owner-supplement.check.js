async page => {
  // Regression-only supplement: user leaves keyboard reorder focus ownership while the real fake receipt is held.
  // Exact V1 synthetic business transport; no real API, provider, account or configuration.
  const check=(ok,m,v)=>{if(!ok)throw Error(m+(v===undefined?"":": "+JSON.stringify(v)))};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const boot=new URL(page.url()),origin=boot.origin;check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(()=>document.documentElement.dataset.fixtureBootstrap==="model-row-order-focus-owner-v1"),"Exact neutral synthetic source bootstrap required");
  const ABC=["A","B","C"],names=ABC.map(k=>"Fictional keyboard model "+k),name=k=>names[ABC.indexOf(k)];
  const label=(k,dir)=>(dir==="up"?"上移模型 ":"下移模型 ")+name(k);
  const FAIL="Synthetic reorder refused";
  const cases=[
    {tag:"native-tab-success",control:"native-tab",source:"B",dir:"down",first:["A","C","B"],status:200,next:"up",tab:"Tab",shift:false},
    {tag:"native-tab-failure",control:"native-tab",source:"B",dir:"up",first:["B","A","C"],status:503,next:"up",tab:"Shift+Tab",shift:true},
    {tag:"blank-pointer-success",control:"blank-pointer",source:"B",dir:"down",first:["A","C","B"],status:200,next:"up"},
    {tag:"blank-pointer-failure",control:"blank-pointer",source:"B",dir:"up",first:["B","A","C"],status:503,next:"up"}
  ];
  const actualTransport=[],pageErrors=[],consoleErrors=[],httpErrors=[],popups=[],downloads=[],pickers=[],records=[];
  const handlers={pageerror:e=>pageErrors.push(String(e)),console:m=>{if(m.type()==="error")consoleErrors.push(m.text())},
    response:r=>{if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname])},
    popup:p=>{popups.push(true);void p.close().catch(()=>{})},download:d=>{downloads.push(true);void d.cancel().catch(()=>{})},
    filechooser:()=>pickers.push(true)};
  for(const [k,v] of Object.entries(handlers))page.on(k,v);
  const outer=route=>{
    const r=route.request(),u=new URL(r.url()),m=r.method().toUpperCase();
    const api=u.pathname==="/api"||u.pathname.startsWith("/api/")||u.pathname==="/__byok-api__/api"||u.pathname.startsWith("/__byok-api__/api/");
    if(m!=="GET"||u.origin!==origin||api){actualTransport.push([m,u.origin,u.pathname]);return route.abort("blockedbyclient")}
    return route.fallback();
  };
  await page.route("**/*",outer);
  await page.addInitScript(()=>{
    const g=window.modelOrderKeyboardBoundary={ready:false,armed:null,blocked:[],forbidden:[],clicks:[],focusEvents:[],
      openAttempts:0,clipboardAttempts:0,fileAttempts:0,fixtureCommitReads:0,ownerArm:null,ownerInputs:[]};
    const permittedPath="/__byok-api__/api/models/order";
    // All actual writes blocked at browser boundary; this additionally
    // denies source/demo boot writes and all in-page writes except the top
    // armed, explicitly trusted synthetic interceptor, which never delegates.
    const wrap=fn=>function(input,init){
      const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
      const m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(u.origin!==location.origin||(m!=="GET"&&!(m==="PUT"&&g.ready&&g.armed?.clicked&&u.pathname===permittedPath&&!u.search))){
        g.blocked.push([m,u.origin,u.pathname]);return Promise.resolve(Response.json({message:"Fixture denies operation"},{status:403}));
      }
      if(m==="GET"&&u.pathname==="/__byok-api__/api/settings/commit"&&!u.search){
        g.fixtureCommitReads++;return Promise.resolve(Response.json({model_id:"",prompt:"",prompt_locale:"zh-CN",default_prompt:"Fictional default"}));
      }
      return fn.call(window,input,init);
    };
    let wrapped=wrap(window.fetch.bind(window));
    Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>wrapped,set:fn=>{wrapped=wrap(fn)}});
    window.open=()=>{g.openAttempts++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      async readText(){g.clipboardAttempts++;throw Error("No clipboard")},async writeText(){g.clipboardAttempts++;throw Error("No clipboard")},
      async read(){g.clipboardAttempts++;throw Error("No clipboard")},async write(){g.clipboardAttempts++;throw Error("No clipboard")}
    }});
    for(const name of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
      Object.defineProperty(window,name,{configurable:true,value:async()=>{g.fileAttempts++;throw Error("No picker")}});
    const nativeClick=HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){g.fileAttempts++;return}return nativeClick.apply(this,args)};
    const nativePicker=HTMLInputElement.prototype.showPicker;
    if(typeof nativePicker==="function")HTMLInputElement.prototype.showPicker=function(...args){
      if(this.type==="file"){g.fileAttempts++;return}return nativePicker.apply(this,args);
    };
    const reject=(e,label)=>{g.forbidden.push(label);e.preventDefault();e.stopImmediatePropagation()};
    const interactive='button,a,input,select,textarea,[contenteditable=true],[role=button],[role=link],[role=menuitem],[role=switch],[role=dialog],nav,[data-cursor-model-focus]';
    // Do not prevent the exact native Tab or blank pointer. All unrelated
    // armed input is rejected, and neither action can authorize a PUT.
    document.addEventListener("keydown",e=>{
      const arm=g.ownerArm;
      if(arm?.kind!=="tab")return;
      if(e.isTrusted&&e.key==="Shift"&&arm.shift)return;
      if(e.isTrusted&&e.key==="Tab"&&e.shiftKey===arm.shift){
        g.ownerInputs.push({kind:"tab",trusted:true,key:"Tab",shift:e.shiftKey});g.ownerArm=null;return;
      }
      reject(e,"unexpected armed ownership key");
    },true);
    const matchesBlank=(e,arm)=>{
      const target=e.target instanceof HTMLElement?e.target:null,expected=window.modelOrderOwnerBlankTarget;
      return e.isTrusted&&!!target&&target===expected&&!target.closest(interactive)&&target.tabIndex<0&&
        target.closest("main")!==null&&target.getClientRects().length>0&&
        Math.abs(e.clientX-arm.x)<=2&&Math.abs(e.clientY-arm.y)<=2;
    };
    document.addEventListener("pointerdown",e=>{
      const arm=g.ownerArm;
      if(arm?.kind!=="pointer")return;
      if(matchesBlank(e,arm)&&e.pointerType==="mouse"&&e.button===0&&!arm.down){
        arm.down=true;g.ownerInputs.push({kind:"pointerdown",trusted:true,tag:e.target.tagName});return;
      }
      reject(e,"unexpected armed ownership pointer");
    },true);
    document.addEventListener("click",e=>{
      const el=e.target instanceof Element?e.target:null;
      if(!el)return;
      if(g.ownerArm?.kind==="pointer"){
        const arm=g.ownerArm;
        if(arm.down&&matchesBlank(e,arm)&&e.detail>0){
          g.ownerInputs.push({kind:"pointerclick",trusted:true,tag:e.target.tagName,detail:e.detail});g.ownerArm=null;return;
        }
        reject(e,"unexpected armed blank click");return;
      }
      if(el.closest('input[type="file"]')){g.fileAttempts++;reject(e,"file input");return}
      const button=el.closest("button,a,[role=button],[role=menuitem],[role=switch]");
      if(!button)return;
      const text=(button.textContent??"").trim(),aria=button.getAttribute("aria-label")??"";
      if(e.isTrusted&&button.matches("nav a")&&/^Cursor/.test(text))return;
      if(e.isTrusted&&/^未分配渠道 · 3$/.test(text))return;
      const row=button.closest("[data-cursor-model-focus]"),hash=row?.getAttribute("data-cursor-model-focus");
      const plan=g.armed;
      if(e.isTrusted&&plan&&!plan.clicked&&hash===plan.hash&&aria===plan.label&&
        (plan.input==="keyboard"?e.detail===0:e.detail>0)){
        plan.clicked=true;g.clicks.push({hash,label:aria,input:plan.input,trusted:true,detail:e.detail});return;
      }
      reject(e,[hash,aria||text,e.isTrusted,e.detail]);
    },true);
    document.addEventListener("submit",e=>reject(e,"unexpected submit"),true);
    for(const kind of ["focusin","focusout"])document.addEventListener(kind,e=>{
      const el=e.target;if(!(el instanceof Element)||g.focusEvents.length>=250)return;
      const row=el.closest("[data-cursor-model-focus]");
      g.focusEvents.push({kind,tag:el.tagName,label:el.getAttribute("aria-label"),hash:row?.getAttribute("data-cursor-model-focus")??null,
        route:location.hash});
    },true);
  });
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const nav=page.getByRole("navigation").getByRole("link",{name:/^Cursor/});
  const arrow=(k,dir)=>page.getByRole("button",{name:label(k,dir),exact:true});
  const actionActive=loc=>loc.evaluate(el=>el===document.activeElement);
  const audit=()=>page.evaluate(()=>window.modelOrderKeyboardProbe.audit());
  const focus=()=>page.evaluate(()=>{
    const a=document.activeElement,row=a?.closest("[data-cursor-model-focus]"),hash=row?.getAttribute("data-cursor-model-focus")??null;
    return {tag:a?.tagName??null,hash,label:a?.getAttribute("aria-label")??null,disabled:a instanceof HTMLButtonElement?a.disabled:null,
      body:a===document.body||a===document.documentElement,sidebar:!!a?.closest("nav"),link:a instanceof HTMLAnchorElement?a.textContent?.trim():null};
  });
  const uiOrder=()=>page.locator("[data-cursor-model-focus]:visible").evaluateAll(els=>els
    .map(el=>({hash:el.getAttribute("data-cursor-model-focus"),top:el.getBoundingClientRect().top,h:el.getBoundingClientRect().height}))
    .filter(x=>x.h>0).sort((a,b)=>a.top-b.top).map(x=>x.hash));
  const boundarySafe=()=>[actualTransport,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers].every(x=>x.length===0);
  const safe=s=>boundarySafe()&&!s.blocked.length&&!s.guard.blocked.length&&!s.guard.forbidden.length&&!s.guard.openAttempts&&
    !s.guard.clipboardAttempts&&!s.guard.fileAttempts&&s.underlyingUnchanged&&s.underlyingWrites.length===0;
  async function setup(mode){
    const entry=new URL("/__byok-api__/tests/browser/channels.html",origin);
    entry.searchParams.set("locale","zh-CN");entry.searchParams.set("modelKeyboardOrder",mode.tag);entry.hash="/model-groups";
    await page.setViewportSize({width:1440,height:1000});
    await page.goto(entry.href,{waitUntil:"domcontentloaded",timeout:90000});await nav.waitFor();
    await page.evaluate(async({ABC,names,FAIL})=>{
      if("__TAURI_INTERNALS__" in window||!window.channelFixture)throw Error("Synthetic web only");
      const fx=window.channelFixture,old=window.fetch,g=window.modelOrderKeyboardBoundary,prefix="/__byok-api__/api";
      const rows=[];
      for(const [i,k] of ABC.entries()){
        const m={model_hash:"",sort_order:i+1,display_name:names[i],group_name:null,type:"openai",
          base_url:"http://127.0.0.1:"+(9+i),use_full_url:false,api_key:"unused-fictional-order-"+k,
          tooltip_data:"Fictional order source "+k,model_id:"fictional-order-model-"+k,reasoning_effort:"medium",openai_endpoint:"/v1/responses",
          openai_extra_params_enabled:false,openai_extra_params:{},custom_headers_enabled:false,custom_headers:{},strip_images:false,
          anthropic_extra_params_enabled:false,anthropic_extra_params:{},context_window_tokens:4096,max_completion_tokens:512,
          anthropic_max_tokens:null,anthropic_thinking_effort:null,thinking_budget_tokens:null,system_prompt_enabled:false,
          system_prompt:"",system_prompt_position:"after",created_at_ms:100+i,updated_at_ms:100+i};
        const parts=[m.base_url+m.openai_endpoint,m.model_id,m.api_key,m.display_name,m.openai_endpoint].join("\n");
        const d=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(parts));
        m.model_hash=[...new Uint8Array(d).slice(0,8)].map(x=>x.toString(16).padStart(2,"0")).join("");
        rows.push(m);
      }
      const ids=rows.map(m=>m.model_hash);
      if(new Set(ids).size!==3||ids.some(x=>! /^[a-f0-9]{16}$/.test(x)))throw Error("Invalid fictional normalized source hashes");
      const p=window.modelOrderKeyboardProbe={rows,ids,server:structuredClone(rows),attempts:[],reads:[],blocked:[],pending:null,
        underlyingModels:structuredClone(fx.models),underlyingCatalog:structuredClone(fx.catalog),catalog:{selection:{mode:"all"},channels:[]}};
      p.arm=plan=>{
        if(p.pending||g.armed||plan.ids.length!==3||new Set(plan.ids).size!==3||plan.ids.some(id=>!ids.includes(id))||!ids.includes(plan.hash))
          throw Error("Bad/duplicate synthetic order plan");
        g.armed={ids:plan.ids.slice(),hash:plan.hash,label:plan.label,input:plan.input,clicked:false};
      };
      const consume=(res,record)=>{
        record.status=res.status;
        for(const k of ["json","text"]){
          const fn=res[k].bind(res);res[k]=async()=>{const data=await fn();record.parsed=k;return data};
        }
        return res;
      };
      p.release=status=>{
        if(!p.pending||![200,503].includes(status))throw Error("No exact held synthetic receipt");
        const {record,resolve}=p.pending;p.pending=null;record.released=true;
        if(status===503){resolve(consume(Response.json({message:FAIL},{status}),record));return}
        // Sole simulated in-page mutation, complete current permutation,
        // preserve generation and model config, backend sort order is 1-based.
        p.server=record.ids.map((hash,i)=>{
          const before=p.server.find(m=>m.model_hash===hash);if(!before)throw Error("Unknown fictional source hash");
          return {...before,sort_order:i+1,updated_at_ms:200+p.attempts.length};
        });
        resolve(consume(Response.json(structuredClone(p.server),{status:200}),record));
      };
      window.fetch=async(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
        const m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(u.origin===location.origin&&m==="PUT"&&u.pathname===prefix+"/models/order"&&!u.search){
          const plan=g.armed;let body;try{body=JSON.parse(String(init?.body))}catch{}
          if(!plan?.clicked||p.pending||!body||Object.keys(body).join(",")!=="model_hashes"||
            !Array.isArray(body.model_hashes)||JSON.stringify(body.model_hashes)!==JSON.stringify(plan.ids)||
            new Set(body.model_hashes).size!==p.server.length||body.model_hashes.some(h=>!p.server.some(m=>m.model_hash===h))){
            p.blocked.push(["invalid-reorder",u.pathname]);return Response.json({message:"Fixture denies invalid order"},{status:403});
          }
          const record={sequence:p.attempts.length+1,ids:body.model_hashes.slice(),hash:plan.hash,label:plan.label,input:plan.input,
            status:null,parsed:null,released:false,serverBefore:structuredClone(p.server)};
          g.armed=null;p.attempts.push(record);
          return new Promise(resolve=>{p.pending={record,resolve}});
        }
        if(m!=="GET"||u.origin!==location.origin){
          p.blocked.push([m,u.origin,u.pathname]);return Response.json({message:"Fixture denies all other operations"},{status:403});
        }
        if(u.pathname===prefix+"/models"){
          const r={path:"/models",status:null,parsed:null,server:structuredClone(p.server)};p.reads.push(r);
          return consume(Response.json(p.server),r);
        }
        if(u.pathname===prefix+"/channels"){
          const r={path:"/channels",status:null,parsed:null,server:structuredClone(p.catalog)};p.reads.push(r);
          return consume(Response.json(p.catalog),r);
        }
        return old(input,init);
      };
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
      p.snapshot=()=>{
        const s=appStore.getSnapshot();return {models:structuredClone(s.models),channels:structuredClone(s.modelChannels),busy:s.busy,cursorBusy:s.cursorBusy,error:s.error};
      };
      p.audit=()=>({base:structuredClone(rows),ids:ids.slice(),server:structuredClone(p.server),snapshot:p.snapshot(),catalog:structuredClone(p.catalog),
        attempts:structuredClone(p.attempts),reads:structuredClone(p.reads),pending:!!p.pending,blocked:structuredClone(p.blocked),
        underlyingWrites:fx.events.slice(),underlyingUnchanged:JSON.stringify(fx.models)===JSON.stringify(p.underlyingModels)&&
          JSON.stringify(fx.catalog)===JSON.stringify(p.underlyingCatalog),guard:structuredClone(g),route:location.hash});
      g.ready=true;await appStore.refresh();
    },{ABC,names,FAIL});
    const initial=await audit();
    check(safe(initial)&&initial.ids.length===3&&new Set(initial.ids).size===3&&initial.ids.every(h=>/^[a-f0-9]{16}$/.test(h))&&
      eq(initial.snapshot.models,initial.base)&&eq(initial.server,initial.base)&&eq(initial.snapshot.channels,initial.catalog)&&
      !initial.snapshot.cursorBusy&&!initial.snapshot.busy&&!initial.attempts.length&&!initial.guard.clicks.length&&
      ["/models","/channels"].every(path=>initial.reads.some(r=>r.path===path&&r.status===200&&r.parsed==="json")),
      "Actual accepted fictional order / consumed initial GETs absent",initial);
    await nav.click();await page.waitForURL(u=>u.hash==="#/harness/cursor");await frames();
    await arrow("B","up").waitFor({state:"visible",timeout:6000});
    check(eq(await uiOrder(),initial.ids)&&await arrow("B","up").isEnabled()&&await arrow("B","down").isEnabled(),
      "Actual three-row original order/controls missing");
    return initial;
  }
  try{
    for(const mode of cases){
      const initial=await setup(mode),ids=initial.ids;
      const hash=k=>ids[ABC.indexOf(k)],order=letters=>letters.map(hash);
      const validRows=(rows,wanted,strictSort=true)=>Array.isArray(rows)&&eq(rows.map(m=>m.model_hash),order(wanted))&&
        rows.every((m,i)=>{
          const base=initial.base.find(x=>x.model_hash===m.model_hash);
          const {sort_order,updated_at_ms,...actual}=m;
          const {sort_order:_sort,updated_at_ms:_updated,...original}=base;
          return eq(actual,original)&&(!strictSort||sort_order===i+1);
        });
      async function waitOrder(wanted){
        const hashes=order(wanted);
        await page.waitForFunction(hashes=>{
          const rows=[...document.querySelectorAll("[data-cursor-model-focus]")]
            .filter(el=>el.getClientRects().length>0).map(el=>({hash:el.getAttribute("data-cursor-model-focus"),top:el.getBoundingClientRect().top}))
            .sort((a,b)=>a.top-b.top).map(x=>x.hash);
          return JSON.stringify(rows)===JSON.stringify(hashes);
        },hashes,{timeout:6000});
        await frames();check(eq(await uiOrder(),hashes),"Actual visible optimistic/accepted row order mismatch");
      }
      async function arm(letters,dir,input){
        const button=arrow(mode.source,dir),old=await audit();
        check(await button.count()===1&&await button.isEnabled(),"Exact row direction not currently enabled");
        await page.evaluate(plan=>window.modelOrderKeyboardProbe.arm(plan),{ids:order(letters),hash:hash(mode.source),label:label(mode.source,dir),input});
        return {button,before:old.attempts.length};
      }
      async function held(before,proposed,previous){
        await page.waitForFunction(n=>window.modelOrderKeyboardProbe.attempts.length===n+1&&window.modelOrderKeyboardProbe.pending&&
          window.modelOrderKeyboardProbe.snapshot().cursorBusy,before,{timeout:6000});
        await waitOrder(proposed);
        await page.waitForFunction(()=>{
          const buttons=[...document.querySelectorAll('main button[aria-label^="上移模型 "], main button[aria-label^="下移模型 "]')];
          return buttons.length===6&&buttons.every(b=>b.disabled);
        },{},{timeout:6000});
        const s=await audit(),w=s.attempts.at(-1);
        check(safe(s)&&s.pending&&s.snapshot.cursorBusy&&validRows(s.snapshot.models,proposed)&&validRows(s.server,previous)&&
          eq(s.snapshot.channels,initial.catalog)&&w.sequence===before+1&&!w.released&&w.parsed===null&&w.status===null&&eq(w.ids,order(proposed))&&
          validRows(w.serverBefore,previous)&&s.guard.clicks.length===s.attempts.length&&!s.guard.armed,
          "Actual model optimistic order/old server/disabled pending controls/armed receipt mismatch",s);
        return {state:s,focus:await focus()};
      }
      async function settle(status,expected,visible=true){
        await page.evaluate(code=>window.modelOrderKeyboardProbe.release(code),status);
        await page.waitForFunction(status=>{
          const p=window.modelOrderKeyboardProbe,s=p.snapshot(),r=p.attempts.at(-1);
          return !p.pending&&!s.cursorBusy&&!s.busy&&r.status===status&&r.released&&r.parsed===(status===200?"json":"text");
        },status,{timeout:6000});
        if(status===503&&visible)await page.getByText(FAIL,{exact:true}).first().waitFor({state:"visible",timeout:4000});
        if(visible)await waitOrder(expected);
        await frames();
        const s=await audit();
        check(safe(s)&&!s.pending&&!s.snapshot.cursorBusy&&validRows(s.snapshot.models,expected)&&validRows(s.server,expected)&&
          eq(s.snapshot.models,s.server)&&eq(s.snapshot.channels,initial.catalog),"Actual consumed receipt/rollback or accepted identities invalid",s);
        if(visible){
          await page.waitForFunction(()=>{
            const buttons=[...document.querySelectorAll('main button[aria-label^="上移模型 "],main button[aria-label^="下移模型 "]')];
            return buttons.length===6&&buttons.filter(b=>!b.disabled).length===4;
          },{},{timeout:6000});
          await frames();
        }
        return {state:s,focus:await focus()};
      }
      const first=await arm(mode.first,mode.dir,mode.control==="pointer"?"pointer":"keyboard");
      let firstFocus=null;
      if(mode.control==="pointer")await first.button.click();
      else{
        await first.button.focus();check(await actionActive(first.button),"Actual initial arrow focus missing");
        firstFocus=await focus();await page.keyboard.press("Enter");
      }
      const firstHeld=await held(first.before,mode.first,ABC);
      const beforeMove=firstHeld.state.guard.clicks.at(-1);
      check(beforeMove.trusted&&beforeMove.hash===hash(mode.source)&&beforeMove.label===label(mode.source,mode.dir)&&
        (mode.control==="pointer"?beforeMove.detail>0:beforeMove.detail===0),"Actual initial trusted input not established");
      // The held receipt still owns exactly the original synthetic
      // permutation. No programmatic focus movement after the first Enter.
      let point=null;
      if(mode.control==="native-tab"){
        await page.evaluate(shift=>{
          const g=window.modelOrderKeyboardBoundary,p=window.modelOrderKeyboardProbe;
          if(g.ownerArm||g.ownerInputs.length||!p.pending||!p.snapshot().cursorBusy)throw Error("Bad native ownership arm");
          g.ownerArm={kind:"tab",shift};
        },mode.shift);
        await page.keyboard.press(mode.tab);await frames();
      }else{
        // Find an actual blank, noninteractive main-background point,
        // outside every row/control and outside text, using hit testing.
        // No DOM injection, focus(), scrollIntoView or coordinate guess.
        point=await page.evaluate(()=>{
          const g=window.modelOrderKeyboardBoundary,p=window.modelOrderKeyboardProbe;
          if(g.ownerArm||g.ownerInputs.length||!p.pending||!p.snapshot().cursorBusy)throw Error("Bad blank ownership arm");
          const main=document.querySelector("main");
          if(!main)throw Error("No real main content");
          const r=main.getBoundingClientRect();
          const interactive='button,a,input,select,textarea,[contenteditable=true],[role=button],[role=link],[role=menuitem],[role=switch],[role=dialog],nav,[data-cursor-model-focus]';
          const xs=[r.left+6,r.right-6,r.left+16,r.right-16,r.left+28,r.right-28];
          const ys=[r.top+70,r.top+115,r.top+180,r.top+r.height*.38,r.top+r.height*.60,r.bottom-45,r.bottom-15];
          for(const x0 of xs)for(const y0 of ys){
            const x=Math.round(x0),y=Math.round(y0);
            if(x<0||x>=innerWidth||y<0||y>=innerHeight)continue;
            const hit=document.elementFromPoint(x,y);
            if(!(hit instanceof HTMLElement)||!main.contains(hit)||!["DIV","MAIN","SECTION"].includes(hit.tagName)||
              hit.closest(interactive)||hit.tabIndex>=0||getComputedStyle(hit).cursor==="pointer")continue;
            const directText=[...hit.childNodes].filter(n=>n.nodeType===Node.TEXT_NODE&&n.textContent.trim());
            const textAtPoint=directText.some(n=>{
              const range=document.createRange();range.selectNodeContents(n);
              return [...range.getClientRects()].some(q=>x>=q.left&&x<=q.right&&y>=q.top&&y<=q.bottom);
            });
            if(textAtPoint)continue;
            window.modelOrderOwnerBlankTarget=hit;g.ownerArm={kind:"pointer",x,y,down:false};
            return {x,y,tag:hit.tagName,blank:true,noninteractive:true};
          }
          return null;
        });
        check(point?.blank&&point.noninteractive,"No actual safe blank background point; fixture inconclusive");
        await page.mouse.click(point.x,point.y);await frames();
      }
      const afterUser=await focus();
      const user=await page.evaluate(()=>{
        const g=window.modelOrderKeyboardBoundary;
        window.modelOrderOwnerDestination=document.activeElement;
        return {input:g.ownerInputs.slice(),armed:!!g.ownerArm,destinationConnected:!!document.activeElement?.isConnected};
      });
      const ownerInputOK=mode.control==="native-tab"
        ? eq(user.input,[{kind:"tab",trusted:true,key:"Tab",shift:mode.shift}])
        : user.input.length===2&&user.input[0].kind==="pointerdown"&&user.input[1].kind==="pointerclick"&&
          user.input.every(x=>x.trusted&&x.tag===point.tag)&&user.input[1].detail>0;
      check(ownerInputOK&&!user.armed&&user.destinationConnected&&afterUser.hash!==hash(mode.source)&&
        (mode.control==="native-tab"||afterUser.body),
        "Exact trusted movement away / blank pointer returning BODY not established",{tag:mode.tag,afterUser,user});
      const beforeSettle=await audit();
      check(safe(beforeSettle)&&beforeSettle.pending&&beforeSettle.snapshot.cursorBusy&&
        beforeSettle.attempts.length===1&&beforeSettle.guard.clicks.length===1&&
        validRows(beforeSettle.snapshot.models,mode.first)&&validRows(beforeSettle.server,ABC)&&
        beforeSettle.guard.focusEvents.length<240,
        "User movement changed the held receipt or safety boundary");
      const firstAccepted=mode.status===200?mode.first:ABC;
      const firstSettled=await settle(mode.status,firstAccepted,true);
      const target=arrow(mode.source,mode.next);
      // Prove that the owner could otherwise reclaim focus: the exact valid
      // current B direction is visible, enabled and actually hit-testable.
      const targetReady=await target.evaluate(el=>{
        const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,hit=document.elementFromPoint(x,y);
        return {enabled:!el.disabled,visible:r.width>0&&r.height>0&&x>=0&&x<innerWidth&&y>=0&&y<innerHeight,
          hit:!!hit&&(hit===el||el.contains(hit)),inert:!!el.closest('[inert],[aria-hidden="true"]'),connected:el.isConnected};
      });
      check(await target.isEnabled()&&targetReady.enabled&&targetReady.visible&&targetReady.hit&&targetReady.connected&&!targetReady.inert,
        "Restorable expected same-row action is not actually usable; cannot test ownership",targetReady);
      await frames();
      const destination=await page.evaluate(()=>{
        const original=window.modelOrderOwnerDestination;
        return {same:original===document.activeElement,connected:!!original?.isConnected,
          body:document.activeElement===document.body||document.activeElement===document.documentElement};
      });
      check(destination.connected,"The user destination was replaced during receipt; do not attribute unrelated focus loss");
      const afterSettlement=await focus();
      const focusEvidence=(await audit()).guard.focusEvents;
      check(focusEvidence.length<250,"Focus audit truncated");
      const newFocusEvidence=focusEvidence.slice(beforeSettle.guard.focusEvents.length);
      const reclaimed=newFocusEvidence.some(e=>e.kind==="focusin"&&e.hash===hash(mode.source))||
        afterSettlement.hash===hash(mode.source)||await actionActive(target);
      const unrelatedDrift=!destination.same&&!reclaimed;
      const controlOK=destination.same&&!reclaimed&&(mode.control==="native-tab"||destination.body);
      const final=await audit(),expectedFinal=firstAccepted;
      const statuses=[mode.status];
      check(safe(final)&&!final.pending&&!final.guard.armed&&!final.snapshot.cursorBusy&&validRows(final.snapshot.models,expectedFinal)&&
        validRows(final.server,expectedFinal)&&eq(final.snapshot.models,final.server)&&eq(final.snapshot.channels,initial.catalog)&&
        eq(final.attempts.map(r=>r.status),statuses)&&final.attempts.every(r=>r.released&&r.parsed===(r.status===200?"json":"text"))&&
        final.guard.clicks.length===statuses.length&&final.guard.clicks.every(x=>x.trusted)&&!final.guard.ownerArm&&eq(final.guard.ownerInputs,user.input)&&eq(await uiOrder(),order(expectedFinal)),
        "Final exact synthetic business receipts, visible order or safety violated",final);
      records.push({tag:mode.tag,control:mode.control,status:mode.status,initial,firstFocus,firstHeld,point,afterUser,user,beforeSettle,firstSettled,
        targetReady,destination,afterSettlement,newFocusEvidence,reclaimed,unrelatedDrift,controlOK,final});
    }
  }finally{
    await page.unroute("**/*",outer);for(const [k,v] of Object.entries(handlers))page.off(k,v);
  }
  const complete=records.length===4&&records.filter(r=>r.control==="native-tab").length===2&&records.filter(r=>r.control==="blank-pointer").length===2;
  const boundaryClean=boundarySafe()&&records.every(r=>r.final.guard.forbidden.length===0&&r.final.guard.blocked.length===0);
  return {passed:complete&&boundaryClean&&records.every(r=>r.controlOK),coverageComplete:complete,boundarySafe:boundaryClean,
    unexpectedReclaims:complete&&boundaryClean?records.filter(r=>r.reclaimed).map(r=>r.tag):[],
    unrelatedExternalDrift:records.filter(r=>r.unrelatedDrift).map(r=>r.tag),
    accepted:records.filter(r=>r.controlOK).length,tests:4,records,actualTransport,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers,
    realWrites:0,realProviderCalls:0,scope:"Negative controls only: exact held fictional reorder receipt, trusted native Tab away or blank pointer, no programmatic focus after departure, visible restorable current row, no automatic focus reclaim. Not an independent bug reproduction."};
}
