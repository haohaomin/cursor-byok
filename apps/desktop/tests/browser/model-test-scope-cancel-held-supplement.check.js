async page=>{
  const check=(ok,msg)=>{if(!ok)throw Error(msg)};
  const origin=new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated loopback synthetic test only");
  const NAME="Fictional connectivity scope model",MID="fictional-connectivity-scope";
  const oldLabel="111.1 tokens/s",newLabel="222.2 tokens/s";
  const actualTransport=[],pageErrors=[],consoleErrors=[],httpErrors=[],popups=[],downloads=[],pickers=[];
  const guard=async route=>{
    const r=route.request(),u=new URL(r.url()),m=r.method().toUpperCase(),isApi=/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname);
    if(u.origin!==origin||m!=="GET"||isApi){actualTransport.push({method:m,kind:u.origin!==origin?"external":m!=="GET"?"nonget":"actual-api"});await route.abort("blockedbyclient");return}
    await route.fallback();
  };
  const onPopup=p=>{popups.push(true);void p.close().catch(()=>{})};
  const onDownload=d=>{downloads.push(true);void d.cancel().catch(()=>{})};
  const onPicker=()=>pickers.push(true),onError=()=>pageErrors.push(true);
  const onConsole=m=>{if(m.type()==="error")consoleErrors.push(true)};
  const onResponse=r=>{if(r.status()>=400)httpErrors.push({status:r.status()})};
  page.on("popup",onPopup);page.on("download",onDownload);page.on("filechooser",onPicker);
  page.on("pageerror",onError);page.on("console",onConsole);page.on("response",onResponse);
  await page.route("**/*",guard);
  await page.addInitScript(()=>{
    const b=window.modelTestAuthorityBoundary={ready:false,stage:"boot",modelHash:null,testPrefix:null,oldPath:null,
      testClicks:0,cancelClicks:0,deny:[],forbidden:[],openCalls:0,clipboardCalls:0,fileCalls:0,fetchAssignments:0};
    const pattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    b.isExactTestPath=u=>!!b.testPrefix&&u.pathname.startsWith(b.testPrefix)&&
      pattern.test(u.pathname.slice(b.testPrefix.length))&&!u.search;
    const isOperation=u=>/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)&&
      /\/(?:test|discover|export|import|refresh|actions|open-external-url|oauth|begin|poll|sync)(?:\/|$)/i.test(u.pathname);
    const wrap=fn=>function(input,init){
      const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href),
        m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      const postAllowed=m==="POST"&&b.ready&&b.isExactTestPath(u)&&init?.body==null&&
        ((b.stage==="test-a"&&b.testClicks===1)||(b.stage==="test-b"&&b.testClicks===2));
      const deleteAllowed=m==="DELETE"&&b.ready&&b.isExactTestPath(u)&&u.pathname===b.oldPath&&init?.body==null&&
        ((b.stage==="cancel-1"&&b.cancelClicks===1)||(b.stage==="cancel-2"&&b.cancelClicks===2));
      const allowed=u.origin===location.origin&&((m==="GET"&&!isOperation(u))||postAllowed||deleteAllowed);
      if(!allowed){
        b.deny.push({method:m,kind:u.origin!==location.origin?"external":m!=="GET"?"unapproved-operation":"operation-get"});
        return Promise.resolve(Response.json({message:"Only exact synthetic test permitted"},{status:403}));
      }
      if(m==="GET"&&u.pathname==="/__byok-api__/api/settings/commit"&&!u.search)
        return Promise.resolve(Response.json({model_id:"",prompt:"FIXTURE ONLY",prompt_locale:"zh-CN",default_prompt:"FIXTURE ONLY"}));
      return fn.call(window,input,init);
    };
    let current=wrap(window.fetch.bind(window));
    Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>current,
      set:fn=>{b.fetchAssignments++;current=wrap(fn)}});
    window.open=()=>{b.openCalls++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      async readText(){b.clipboardCalls++;throw Error("No clipboard")},async writeText(){b.clipboardCalls++;throw Error("No clipboard")},
      async read(){b.clipboardCalls++;throw Error("No clipboard")},async write(){b.clipboardCalls++;throw Error("No clipboard")}
    }});
    for(const n of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
      Object.defineProperty(window,n,{configurable:true,value:async()=>{b.fileCalls++;throw Error("No picker")}});
    const nativeClick=HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){b.fileCalls++;return}return nativeClick.apply(this,args)};
    const nativePicker=HTMLInputElement.prototype.showPicker;
    if(typeof nativePicker==="function")HTMLInputElement.prototype.showPicker=function(...args){
      if(this.type==="file"){b.fileCalls++;return}return nativePicker.apply(this,args);
    };
    const stop=e=>{e.preventDefault();e.stopImmediatePropagation()};
    document.addEventListener("click",e=>{
      const target=e.target instanceof Element?e.target:null;if(!target)return;
      if(target.closest("input[type=file]")){b.fileCalls++;stop(e);return}
      const button=target.closest("button,a,[role=button],[role=menuitem]");if(!button)return;
      const label=(button.getAttribute("aria-label")||button.textContent||"").trim();
      if(label==="测试"){
        const row=button.closest("[data-cursor-model-focus]");
        const expected=b.stage==="test-a"&&b.testClicks===0||b.stage==="test-b"&&b.testClicks===1;
        if(!e.isTrusted||!b.ready||!expected||row?.getAttribute("data-cursor-model-focus")!==b.modelHash){
          b.forbidden.push("unexpected-test");stop(e);return;
        }
        b.testClicks++;return;
      }
      if(label==="取消测试"){
        const row=button.closest("[data-cursor-model-focus]");
        const expected=b.stage==="cancel-1"&&b.cancelClicks===0||b.stage==="cancel-2"&&b.cancelClicks===1;
        if(!e.isTrusted||!b.ready||!expected||row?.getAttribute("data-cursor-model-focus")!==b.modelHash||!b.oldPath){
          b.forbidden.push("unexpected-cancel");stop(e);return;
        }
        b.cancelClicks++;return;
      }
      if(/^(取消测试|保存|保存并测试|处理中…|全部测试|一键测试|取消全部测试|获取模型|已发现模型|添加模型|批量添加|删除|复制|目录测速|全部目录测速|导入|导出|开户|开启接管Cursor|关闭接管Cursor|安装本地 CA|打开终端|确认|确定)/.test(label)){
        b.forbidden.push("forbidden-control");stop(e);
      }
    },true);
    document.addEventListener("submit",e=>{b.forbidden.push("submit");stop(e)},true);
    document.addEventListener("keydown",e=>{
      if((e.key==="Enter"||e.key===" ")&&(e.target instanceof Element)&&
        e.target.closest("[data-cursor-model-focus],[role=dialog],[role=alertdialog]")){
        b.forbidden.push("keyboard-activation");stop(e);
      }
    },true);
  });
  const stable=v=>Array.isArray(v)?v.map(stable):v!==null&&typeof v==="object"?
    Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;
  const equal=(a,b)=>JSON.stringify(stable(a))===JSON.stringify(stable(b));
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const boundarySafe=()=>[actualTransport,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers].every(v=>v.length===0);
  try{
    const entry=new URL("/__byok-api__/tests/browser/model-json-drafts.html",origin);
    entry.searchParams.set("locale","zh-CN");entry.searchParams.set("modelTestScopeCancel","held-a-to-b");entry.hash="/model-groups";
    await page.setViewportSize({width:1280,height:900});await page.goto(entry.href,{waitUntil:"domcontentloaded",timeout:90000});
    const nav=page.getByRole("navigation").getByRole("link",{name:/^Cursor/});await nav.waitFor();
    await page.evaluate(async({NAME,MID})=>{
      const f=window.modelJsonDraftFixture,b=window.modelTestAuthorityBoundary;
      if(!f||!b||"__TAURI_INTERNALS__" in window)throw Error("Synthetic Web only");
      const prior=window.fetch,prefix="/__byok-api__/api";
      const a={model_hash:"",sort_order:1,display_name:NAME,group_name:null,type:"openai",
        base_url:"http://127.0.0.1:9",use_full_url:false,api_key:"unused-fictional-test-authority-marker",tooltip_data:"Fictional note A",model_id:MID,
        reasoning_effort:"medium",openai_endpoint:"/v1/responses",openai_extra_params_enabled:false,openai_extra_params:{},
        custom_headers_enabled:false,strip_images:false,custom_headers:{},anthropic_extra_params_enabled:false,anthropic_extra_params:{},
        context_window_tokens:4096,max_completion_tokens:32,anthropic_max_tokens:null,anthropic_thinking_effort:null,thinking_budget_tokens:null,
        system_prompt_enabled:false,system_prompt:"",system_prompt_position:"after",created_at_ms:100,updated_at_ms:100};
      const hash=async m=>{
        const data=[m.base_url+m.openai_endpoint,m.model_id,m.api_key,m.display_name,m.openai_endpoint].join("\n");
        const h=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(data));
        return [...new Uint8Array(h).slice(0,8)].map(x=>x.toString(16).padStart(2,"0")).join("");
      };
      a.model_hash=await hash(a);
      const changed={...a,max_completion_tokens:1024,updated_at_ms:200};
      if(await hash(changed)!==a.model_hash)throw Error("Fixture same-hash authority invalid");
      const p=window.modelTestScopeCancelProbe={a,changed,server:structuredClone(a),phase:"initial",
        reads:[],posts:[],deletes:[],blocked:[],oldRelease:null,deleteReleases:new Map(),oldSignal:null,oldAbortObserved:false,
        oldFixture:structuredClone(f.model),oldWrites:f.writes};
      b.modelHash=a.model_hash;b.testPrefix=prefix+"/models/"+encodeURIComponent(a.model_hash)+"/test/";b.ready=true;
      const read=(response,rec)=>{
        rec.status=response.status;
        for(const kind of ["json","text"]){
          const parse=response[kind].bind(response);response[kind]=async(...args)=>{const v=await parse(...args);rec.parsed=kind;return v};
        }
        return response;
      };
      const refuse=(kind,method)=>{p.blocked.push({kind,method});return Response.json({message:"Synthetic guard refused operation"},{status:403})};
      const exactState=(state,wanted)=>state.models.length===1&&state.models[0].model_hash===a.model_hash&&
        state.models[0].created_at_ms===wanted.created_at_ms&&state.models[0].updated_at_ms===wanted.updated_at_ms&&
        state.models[0].max_completion_tokens===wanted.max_completion_tokens&&state.channels.channels.length===0&&state.channels.selection.mode==="all";
      window.fetch=async(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href),
          method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(u.origin===location.origin&&b.isExactTestPath(u)&&init?.body==null&&(method==="POST"||method==="DELETE")){
          const nonce=u.pathname.slice(b.testPrefix.length),signal=init?.signal,state=p.snapshot();
          if(!(signal instanceof AbortSignal)||signal.aborted||location.hash!=="#/harness/cursor")return refuse("invalid-signal-or-route",method);
          if(method==="POST"){
            const old=b.stage==="test-a"&&b.testClicks===1&&p.posts.length===0&&p.deletes.length===0;
            const fresh=b.stage==="test-b"&&b.testClicks===2&&p.posts.length===1&&p.deletes.length===2&&
              p.posts[0].parsed==="text"&&p.posts[0].status===409&&!p.oldRelease&&p.deleteReleases.size===0&&
              p.deletes[0].status===503&&p.deletes[1].status===204&&u.pathname!==b.oldPath;
            const expected=old?a:changed;
            if((!old&&!fresh)||!exactState(state,expected)||p.server.max_completion_tokens!==expected.max_completion_tokens)
              return refuse("unexpected-test-scope",method);
            const rec={nonce,method,phase:p.phase,old,acceptedAtRequest:structuredClone(state.models[0]),serverAtRequest:structuredClone(p.server),
              status:null,parsed:null,aborted:false,releasePhase:null,code:null};
            p.posts.push(rec);
            if(old){
              b.oldPath=u.pathname;p.oldSignal=signal;
              return new Promise((resolve,reject)=>{
                const abort=()=>{rec.aborted=true;p.oldAbortObserved=true;p.oldRelease=null;reject(new DOMException("Synthetic old observation ended","AbortError"))};
                signal.addEventListener("abort",abort,{once:true});
                if(signal.aborted){abort();return;}
                p.oldRelease=()=>{
                  if(b.stage!=="cancel-2"||p.phase!=="after-b"||p.deletes.length!==2||p.deletes[1].status!==204||
                    p.deleteReleases.size||signal.aborted)throw Error("Old terminal fixture prerequisites missing");
                  signal.removeEventListener("abort",abort);p.oldRelease=null;rec.releasePhase=p.phase;rec.code="aborted";
                  resolve(read(Response.json({message:"Synthetic old test cancelled",code:"aborted"},{status:409}),rec));
                };
              });
            }
            rec.releasePhase=p.phase;
            return read(Response.json({duration_ms:101,first_valid_response_ms:25,output_tokens:120,
              tokens_per_second:222.2,tokens_estimated:false,output:"Fictional current result B"},{status:200}),rec);
          }
          const first=b.stage==="cancel-1"&&b.cancelClicks===1&&p.deletes.length===0;
          const retry=b.stage==="cancel-2"&&b.cancelClicks===2&&p.deletes.length===1&&p.deletes[0].status===503&&p.deletes[0].parsed==="text";
          if((!first&&!retry)||!exactState(state,changed)||u.pathname!==b.oldPath||nonce!==p.posts[0]?.nonce||
            p.posts.length!==1||!p.oldRelease||p.oldSignal?.aborted||p.deleteReleases.size)
            return refuse("unexpected-cancel-identity",method);
          const index=p.deletes.length,rec={nonce,method,phase:p.phase,status:null,parsed:null,aborted:false};
          p.deletes.push(rec);
          return new Promise((resolve,reject)=>{
            const abort=()=>{rec.aborted=true;p.deleteReleases.delete(index);reject(new DOMException("Synthetic cancel observation ended","AbortError"))};
            signal.addEventListener("abort",abort,{once:true});
            if(signal.aborted){abort();return;}
            p.deleteReleases.set(index,status=>{
              if((index===0&&status!==503)||(index===1&&status!==204))throw Error("Unexpected fake cancel receipt");
              signal.removeEventListener("abort",abort);p.deleteReleases.delete(index);
              resolve(read(status===204?new Response(null,{status:204}):Response.json({message:"Synthetic status 503",code:"unavailable"},{status:503}),rec));
            });
          });
        }
        if(u.origin!==location.origin||method!=="GET")return refuse("other-operation",method);
        if(u.pathname===prefix+"/models"||u.pathname===prefix+"/channels"){
          const models=u.pathname===prefix+"/models",rec={phase:p.phase,route:location.hash,endpoint:models?"models":"channels",
            server:models?structuredClone(p.server):null,status:null,parsed:null};
          p.reads.push(rec);
          return read(Response.json(models?[p.server]:{selection:{mode:"all"},channels:[]}),rec);
        }
        return prior(input,init);
      };
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
      p.snapshot=()=>{
        const s=appStore.getSnapshot();return {models:structuredClone(s.models),channels:structuredClone(s.modelChannels),busy:s.busy,cursorBusy:s.cursorBusy};
      };
      p.publishB=async()=>{p.phase="publication-b";p.server=structuredClone(p.changed);await appStore.refresh();p.phase="after-b";return p.snapshot()};
      p.releaseDelete=(index,status)=>{const release=p.deleteReleases.get(index);if(!release)throw Error("Missing fake cancel attempt");release(status)};
      p.audit=()=>({a:p.a,changed:p.changed,server:structuredClone(p.server),snapshot:p.snapshot(),phase:p.phase,
        reads:structuredClone(p.reads),posts:structuredClone(p.posts),deletes:structuredClone(p.deletes),pendingDeletes:p.deleteReleases.size,
        blocked:p.blocked.slice(),held:typeof p.oldRelease==="function",oldSignalAborted:p.oldSignal?.aborted??false,oldAbortObserved:p.oldAbortObserved,
        oldFixtureUnchanged:JSON.stringify(f.model)===JSON.stringify(p.oldFixture)&&f.writes===p.oldWrites,
        fixtureWrites:f.writes,fixtureOriginalWrites:p.oldWrites,guard:{testClicks:b.testClicks,cancelClicks:b.cancelClicks,deny:b.deny.slice(),
          forbidden:b.forbidden.slice(),openCalls:b.openCalls,clipboardCalls:b.clipboardCalls,fileCalls:b.fileCalls,stage:b.stage}});
      await appStore.refresh();
    },{NAME,MID});
    const audit=()=>page.evaluate(()=>window.modelTestScopeCancelProbe.audit());
    const safe=q=>!q.blocked.length&&!q.guard.deny.length&&!q.guard.forbidden.length&&!q.guard.openCalls&&!q.guard.clipboardCalls&&!q.guard.fileCalls&&
      q.oldFixtureUnchanged&&q.fixtureWrites===0&&q.fixtureOriginalWrites===0&&boundarySafe();
    const accepted=(q,wanted)=>q.models.length===1&&equal(q.models[0],wanted)&&q.channels.channels.length===0&&
      q.channels.selection.mode==="all"&&!q.busy&&!q.cursorBusy;
    const readProof=(q,phase,wanted,route)=>q.reads.some(r=>r.phase===phase&&(!route||r.route===route)&&r.endpoint==="models"&&r.status===200&&r.parsed==="json"&&equal(r.server,wanted))&&
      q.reads.some(r=>r.phase===phase&&(!route||r.route===route)&&r.endpoint==="channels"&&r.status===200&&r.parsed==="json");
    const initial=await audit(),a=initial.a,B=initial.changed;
    check(safe(initial)&&accepted(initial.snapshot,a)&&readProof(initial,"initial",a)&&equal(initial.server,a)&&a.model_hash===B.model_hash&&
      a.created_at_ms===B.created_at_ms&&a.max_completion_tokens===32&&B.max_completion_tokens===1024&&!initial.posts.length&&!initial.deletes.length,
      "Actual normalized initial fixture authority missing");
    await nav.click();await page.waitForURL(u=>u.hash==="#/harness/cursor");await frames();
    const row=page.locator("[data-cursor-model-focus="+JSON.stringify(a.model_hash)+"]:visible");
    await row.waitFor();check(await row.count()===1&&await row.getByText(NAME,{exact:true}).count()===1,"Exact model row missing");
    const start=row.getByRole("button",{name:"测试",exact:true}),cancel=row.getByRole("button",{name:"取消测试",exact:true}),
      testing=row.getByText("测试中…",{exact:true}),pending=row.getByText("正在请求取消…",{exact:true}),
      unsure=row.getByText("取消未确认，可重试",{exact:true}),ack=row.getByText("已请求取消，尚未确认结束",{exact:true}),
      terminal=row.getByText("测试已取消",{exact:true}),freshBadge=row.getByText(newLabel,{exact:true});
    const observe=async()=>{await frames();return {row:await row.isVisible(),testing:await testing.isVisible(),
      pending:await pending.isVisible(),unsure:await unsure.isVisible(),ack:await ack.isVisible(),terminal:await terminal.isVisible(),
      cancelVisible:await cancel.isVisible(),cancelEnabled:await cancel.isVisible()&&await cancel.isEnabled(),
      testVisible:await start.isVisible(),testEnabled:await start.isVisible()&&await start.isEnabled(),fresh:await freshBadge.isVisible()}};
    const arm=stage=>page.evaluate(s=>{window.modelTestAuthorityBoundary.stage=s},stage);
    const waitAudit=(kind,count)=>page.waitForFunction(({kind,count})=>window.modelTestScopeCancelProbe[kind].length===count,{kind,count},{timeout:6000});
    const release=(i,status)=>page.evaluate(({i,status})=>window.modelTestScopeCancelProbe.releaseDelete(i,status),{i,status});
    const stillOld=q=>safe(q)&&q.posts.length===1&&q.held&&!q.oldSignalAborted&&!q.oldAbortObserved&&!q.posts[0].aborted&&q.posts[0].status===null;
    check((await observe()).testEnabled,"Initial clean row not Test ready");
    await arm("test-a");await start.click();await waitAudit("posts",1);await testing.waitFor({timeout:6000});
    const before=await audit(),beforeUi=await observe();
    check(stillOld(before)&&equal(before.posts[0].acceptedAtRequest,a)&&equal(before.posts[0].serverAtRequest,a)&&beforeUi.cancelEnabled&&!before.deletes.length,
      "Old actual pending A test/nonce not established");
    await page.evaluate(()=>window.modelTestScopeCancelProbe.publishB());
    await page.waitForFunction(()=>{const p=window.modelTestScopeCancelProbe;return p.reads.some(r=>r.phase==="publication-b"&&r.endpoint==="models"&&r.parsed==="json")&&
      p.reads.some(r=>r.phase==="publication-b"&&r.endpoint==="channels"&&r.parsed==="json")},null,{timeout:6000});
    await frames();await page.waitForTimeout(300);await frames();
    const published=await audit(),publishedUi=await observe();
    check(stillOld(published)&&accepted(published.snapshot,B)&&readProof(published,"publication-b",B,"#/harness/cursor")&&equal(published.server,B)&&
      published.deletes.length===0&&published.guard.cancelClicks===0&&publishedUi.cancelVisible&&publishedUi.cancelEnabled&&!publishedUi.terminal,
      "After actual accepted B, old observation/cancelability or zero-implicit-cancel control failed");
    await arm("cancel-1");await cancel.click();await waitAudit("deletes",1);await pending.waitFor({timeout:6000});
    const first=await audit(),firstUi=await observe();
    check(stillOld(first)&&first.deletes[0].nonce===first.posts[0].nonce&&first.pendingDeletes===1&&firstUi.pending&&
      firstUi.cancelVisible&&!firstUi.cancelEnabled&&!firstUi.terminal,"First same-UUID cancellation pending control failed");
    await release(0,503);await unsure.waitFor({timeout:6000});
    await page.waitForFunction(()=>window.modelTestScopeCancelProbe.deletes[0].parsed==="text",null,{timeout:6000});
    const failed=await audit(),failedUi=await observe();
    check(stillOld(failed)&&failed.deletes.length===1&&failed.deletes[0].status===503&&failed.deletes[0].parsed==="text"&&
      failed.pendingDeletes===0&&failedUi.unsure&&failedUi.cancelEnabled&&!failedUi.terminal,"503 must permit same old observation retry");
    await arm("cancel-2");await cancel.click();await waitAudit("deletes",2);await pending.waitFor({timeout:6000});
    const retry=await audit(),retryUi=await observe();
    check(stillOld(retry)&&retry.deletes.every(d=>d.nonce===retry.posts[0].nonce)&&retry.pendingDeletes===1&&retryUi.pending&&
      retryUi.cancelVisible&&!retryUi.cancelEnabled&&!retryUi.terminal,"Retry did not preserve old UUID/ack boundary");
    await release(1,204);await ack.waitFor({timeout:6000});
    const acknowledged=await audit(),ackUi=await observe();
    check(stillOld(acknowledged)&&acknowledged.deletes[1].status===204&&!acknowledged.pendingDeletes&&
      ackUi.ack&&ackUi.cancelVisible&&!ackUi.cancelEnabled&&!ackUi.terminal,"204 acknowledged, not a typed terminal old result");
    await page.evaluate(()=>window.modelTestScopeCancelProbe.oldRelease());
    await page.waitForFunction(()=>{const p=window.modelTestScopeCancelProbe;return p.posts[0].status===409&&p.posts[0].parsed==="text"&&!p.oldRelease},null,{timeout:6000});
    await start.waitFor({timeout:6000});await frames();await page.waitForTimeout(200);await frames();
    const finished=await audit(),finishedUi=await observe();
    check(safe(finished)&&accepted(finished.snapshot,B)&&finished.posts[0].status===409&&finished.posts[0].code==="aborted"&&
      finished.posts[0].parsed==="text"&&finished.posts[0].releasePhase==="after-b"&&!finished.held&&!finished.oldSignalAborted&&!finished.oldAbortObserved&&
      !finished.pendingDeletes&&finished.deletes.length===2&&finished.deletes.every(d=>d.nonce===finished.posts[0].nonce)&&
      finishedUi.row&&finishedUi.testEnabled&&!finishedUi.testing&&!finishedUi.pending&&!finishedUi.unsure&&!finishedUi.ack,
      "Actual old terminal completion and current Test readiness missing");
    // This is the sole target observation: old cancelled terminal must not be a B result.
    const staleTerminal=finishedUi.terminal;
    await arm("test-b");await start.click();await waitAudit("posts",2);await freshBadge.waitFor({timeout:6000});
    await page.waitForFunction(()=>window.modelTestScopeCancelProbe.posts[1].parsed==="json",null,{timeout:6000});
    const fresh=await audit(),freshUi=await observe();await arm("done");
    check(safe(fresh)&&accepted(fresh.snapshot,B)&&fresh.posts.length===2&&fresh.deletes.length===2&&
      fresh.guard.testClicks===2&&fresh.guard.cancelClicks===2&&fresh.posts[1].nonce!==fresh.posts[0].nonce&&
      equal(fresh.posts[1].acceptedAtRequest,B)&&equal(fresh.posts[1].serverAtRequest,B)&&fresh.posts[1].status===200&&fresh.posts[1].parsed==="json"&&
      !fresh.oldSignalAborted&&!fresh.oldAbortObserved&&freshUi.fresh&&freshUi.testEnabled&&!freshUi.terminal&&!freshUi.testing&&
      !freshUi.pending&&!freshUi.ack&&!freshUi.unsure,
      "Fresh B test or final operation budget failed");
    const phaseProof=(q,ui)=>({ui,posts:q.posts.length,deletes:q.deletes.length,held:q.held,pendingDeletes:q.pendingDeletes,
      currentCap:q.snapshot.models[0]?.max_completion_tokens??null,createdAt:q.snapshot.models[0]?.created_at_ms??null,
      sameHash:q.snapshot.models[0]?.model_hash===a.model_hash,oldSignalAborted:q.oldSignalAborted,oldAbortObserved:q.oldAbortObserved,
      sameOldNonce:q.deletes.every(d=>d.nonce===q.posts[0]?.nonce),testClicks:q.guard.testClicks,cancelClicks:q.guard.cancelClicks,
      postStatus:q.posts.map(p=>({status:p.status,parsed:p.parsed,old:p.old,code:p.code,releasePhase:p.releasePhase})),
      deleteStatus:q.deletes.map(d=>({status:d.status,parsed:d.parsed,aborted:d.aborted}))});
    const summary={passed:!staleTerminal,controlsHealthy:true,boundarySafe:true,qualifiedRed:staleTerminal?["old-cancelled-terminal-on-accepted-b"]:[],
      zeroImplicitCancel:{acceptedBDeletes:published.deletes.length,acceptedBCancelClicks:published.guard.cancelClicks,
        oldPostAborted:finished.oldSignalAborted||finished.oldAbortObserved},
      before:phaseProof(before,beforeUi),published:phaseProof(published,publishedUi),pending:phaseProof(first,firstUi),
      failed503:phaseProof(failed,failedUi),retry:phaseProof(retry,retryUi),ack204:phaseProof(acknowledged,ackUi),
      terminal409:phaseProof(finished,finishedUi),freshB:phaseProof(fresh,freshUi),
      acceptedBReadProof:readProof(published,"publication-b",B,"#/harness/cursor"),newNonce:fresh.posts[1].nonce!==fresh.posts[0].nonce,
      actualTransport,pageErrors:pageErrors.length,consoleErrors:consoleErrors.length,httpErrors,popups:popups.length,downloads:downloads.length,pickers:pickers.length,
      realModelTests:0,realProviderCalls:0,realWrites:0,realCancelRequests:0};
    console.log("SYNTHETIC MODEL SCOPE CANCEL",JSON.stringify(summary));return summary;
  }finally{
    await page.unroute("**/*",guard);page.off("popup",onPopup);page.off("download",onDownload);page.off("filechooser",onPicker);
    page.off("pageerror",onError);page.off("console",onConsole);page.off("response",onResponse);
  }
}
