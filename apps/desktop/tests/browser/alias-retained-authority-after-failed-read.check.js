async page => {
  const check=(ok,m,v)=>{if(!ok)throw Error(m+(v===undefined?"":": "+JSON.stringify(v)))};
  const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const origin=new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated synthetic loopback only");
  const ID="alias:00000000-0000-4000-8000-0000000000d1";
  const A={hash:"caff0000000000a1",id:"00000000-0000-4000-8000-0000000000a1",label:"Fictional target A"};
  const B={hash:"caff0000000000b1",id:"00000000-0000-4000-8000-0000000000b1",label:"Fictional target B"};
  const ORIGINAL="Fictional ordinary group",ORIGINAL_DESC="Fictional original description";
  const LOCAL_NAME="Fictional local title edit",LOCAL_DESC="Fictional local description edit";
  const REFUSAL="Synthetic alias review refused; no write";
  const makeTarget=(x,withId=true)=>({...withId?{id:x.id}:{},source:{type:"api",model_hash:x.hash},enabled:true});
  const projection=targets=>targets.map(t=>({id:t.id??null,source:t.source,enabled:t.enabled}));
  const scenarios=[
    {tag:"hidden-accepted-add-then-failed",base:"one",local:"description",hidden:true,change:true,stages:["accepted-add","failed-after-add"]},
    {tag:"hidden-failed-only",base:"one",local:"description",hidden:true,change:false,stages:["failed-only"]}
  ];
  const actualTransport=[],pageErrors=[],consoleErrors=[],httpErrors=[],popups=[],downloads=[],pickers=[],records=[];
  const onError=e=>pageErrors.push(String(e));
  const onConsole=m=>{if(m.type()==="error")consoleErrors.push(m.text())};
  const onResponse=r=>{if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname])};
  page.on("pageerror",onError);page.on("console",onConsole);page.on("response",onResponse);
  const onPopup=p=>{popups.push(true);void p.close().catch(()=>{})};
  const onDownload=d=>{downloads.push(true);void d.cancel().catch(()=>{})};
  const onPicker=()=>pickers.push(true);
  page.on("popup",onPopup);page.on("download",onDownload);page.on("filechooser",onPicker);
  const guard=route=>{
    const r=route.request(),u=new URL(r.url()),m=r.method().toUpperCase();
    const apiPath=u.pathname==="/api"||u.pathname.startsWith("/api/")||u.pathname==="/__byok-api__/api"||u.pathname.startsWith("/__byok-api__/api/");
    if(m!=="GET"||u.origin!==origin||apiPath){actualTransport.push([m,u.origin,u.pathname]);return route.abort("blockedbyclient")}
    return route.fallback();
  };
  await page.route("**/*",guard);
  await page.addInitScript(()=>{
    const g=window.aliasRemoteDraftBoundary={saveClicks:0,forbiddenClicks:[],clipboardAttempts:0,openAttempts:0,fileAttempts:0};
    window.open=()=>{g.openAttempts++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      async readText(){g.clipboardAttempts++;throw Error("No clipboard")},async writeText(){g.clipboardAttempts++;throw Error("No clipboard")},
      async read(){g.clipboardAttempts++;throw Error("No clipboard")},async write(){g.clipboardAttempts++;throw Error("No clipboard")}
    }});
    for(const name of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
      Object.defineProperty(window,name,{configurable:true,value:async()=>{g.fileAttempts++;throw Error("No picker")}});
    const nativeClick=HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){g.fileAttempts++;return}return nativeClick.apply(this,args)};
    const reject=(e,label)=>{g.forbiddenClicks.push(label);e.preventDefault();e.stopImmediatePropagation()};
    document.addEventListener("click",e=>{
      const el=e.target instanceof Element?e.target:null;
      if(el?.closest('input[type="file"]')){g.fileAttempts++;e.preventDefault();e.stopImmediatePropagation();return}
      const btn=el?.closest("button,a,[role=button],[role=menuitem]");
      if(!btn)return;
      const text=(btn.textContent??"").trim();
      if(/^(删除|测试|取消测试|确认|新建模型组|保存并测试|确认导入)$/.test(text)){reject(e,text);return}
      if(text==="保存"){
        const dlg=btn.closest('[role="dialog"]');
        const id=dlg?.getAttribute("aria-labelledby");
        if(!dlg||document.getElementById(id??"")?.textContent?.trim()!=="编辑模型组"||
            !dlg.getClientRects().length||g.saveClicks!==0){reject(e,"Unexpected Save");return}
        g.saveClicks++;
      }
    },true);
  });
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const nav=page.getByRole("navigation").getByRole("link",{name:"模型组",exact:true});
  const editor=page.getByRole("dialog",{name:"编辑模型组",exact:true});
  const name=editor.getByRole("textbox",{name:"模型组名称",exact:true});
  const description=editor.getByRole("textbox",{name:"说明",exact:true});
  const save=editor.getByRole("button",{name:"保存",exact:true});
  const cancel=editor.getByRole("button",{name:"取消",exact:true});
  const audit=()=>page.evaluate(()=>window.aliasRemoteDraftProbe.audit());
  function safe(s){
    check(s.blocked.length===0&&s.underlyingWrites.length===0&&s.guard.forbiddenClicks.length===0&&s.guard.openAttempts===0&&
      s.guard.fileAttempts===0&&s.guard.clipboardAttempts===0&&[actualTransport,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers].every(x=>x.length===0),
      "Fixture safety/transport boundary invalid, not a product RED",s);
  }
  async function setup(t){
    const entry=new URL("/__byok-api__/tests/browser/aliases.html",origin);
    entry.searchParams.set("locale","zh-CN");entry.searchParams.set("remoteAliasRetained",t.tag);entry.hash="/harness/cursor";
    await page.setViewportSize({width:1280,height:900});
    await page.goto(entry.href,{waitUntil:"domcontentloaded",timeout:90000});await nav.waitFor();
    await page.evaluate(async({t,ID,A,B,ORIGINAL,ORIGINAL_DESC,LOCAL_NAME,LOCAL_DESC,REFUSAL})=>{
      if(!window.aliasFixture||"__TAURI_INTERNALS__" in window)throw Error("Synthetic Web fixture only");
      const f=window.aliasFixture,old=window.fetch;
      function model(x,order,port,marker){return {
        model_hash:x.hash,sort_order:order,display_name:x.label,group_name:null,type:"openai",
        base_url:"http://127.0.0.1:"+port,api_key:"fictional-marker-"+marker,use_full_url:false,model_id:"fictional-model-"+marker,
        tooltip_data:"",reasoning_effort:null,openai_endpoint:"/v1/responses",
        openai_extra_params_enabled:false,openai_extra_params:{},custom_headers_enabled:false,custom_headers:{},strip_images:false,
        anthropic_extra_params_enabled:false,anthropic_extra_params:{},context_window_tokens:null,max_completion_tokens:null,
        anthropic_max_tokens:null,anthropic_thinking_effort:null,thinking_budget_tokens:null,system_prompt_enabled:false,
        system_prompt:"",system_prompt_position:"before",created_at_ms:1,updated_at_ms:1
      }}
      const models=[model(A,0,9,"a"),model(B,1,10,"b")];
      const target=x=>({id:x.id,source:{type:"api",model_hash:x.hash},enabled:true});
      const base={id:ID,display_name:ORIGINAL,description:ORIGINAL_DESC,enabled:true,sticky:true,return_mode:"new_sessions",
        sort_order:0,created_at_ms:100,updated_at_ms:100,targets:t.base==="two"?[target(A),target(B)]:[target(A)]};
      f.aliases=[structuredClone(base)];
      const p=window.aliasRemoteDraftProbe={reads:[],attempts:[],blocked:[],phase:"initial",failRead:false,publicationFailure:null};
      const prefix="/__byok-api__/api",endpoint=prefix+"/aliases/"+encodeURIComponent(ID);
      const project=a=>a?{id:a.id??null,display_name:a.display_name,description:a.description,enabled:a.enabled,sticky:a.sticky,return_mode:a.return_mode,
        sort_order:a.sort_order??null,created_at_ms:a.created_at_ms??null,updated_at_ms:a.updated_at_ms??null,
        targets:a.targets.map(x=>({id:x.id??null,source:x.source,enabled:x.enabled}))}:null;
      function readResponse(res,label,phase=p.phase,route=location.hash){
        const read={phase,path:label,status:res.status,consumed:null,route,
          proposed:label==="/aliases"?f.aliases.map(project):null};p.reads.push(read);
        for(const kind of ["json","text"]){
          const parse=res[kind].bind(res);res[kind]=async()=>{const result=await parse();read.consumed=kind;return result};
        }
        return res;
      }
      window.fetch=async(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href);
        const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(u.origin===location.origin&&u.pathname===endpoint&&!u.search&&method==="PUT"){
          let body;try{body=JSON.parse(String(init?.body))}catch{}
          const expectKeys=["description","display_name","enabled","return_mode","sticky","targets"].sort().join(",");
          const wantedName=t.local==="name"?LOCAL_NAME:ORIGINAL,wantedDesc=t.local==="description"?LOCAL_DESC:ORIGINAL_DESC;
          const legal=Array.isArray(body?.targets)&&body.targets.length>0&&new Set(body.targets.map(x=>x?.source?.model_hash)).size===body.targets.length&&body.targets.every(x=>{
            if(!x||x.source?.type!=="api"||typeof x.enabled!=="boolean"||
              Object.keys(x).sort().join(",")!==(x.id===undefined?"enabled,source":"enabled,id,source")||
              Object.keys(x.source).sort().join(",")!=="model_hash,type")return false;
            const member=[A,B].find(y=>y.hash===x.source.model_hash);
            return !!member&&x.id===member.id&&x.enabled===true;
          });
          if(p.attempts.length!==0||window.aliasRemoteDraftBoundary.saveClicks!==1||!p.failRead||p.phase!=="return-failed"||
            p.snapshot().aliasConfigStatus!=="unavailable"||location.hash!=="#/model-groups"||!body||Object.keys(body).sort().join(",")!==expectKeys||
            body.display_name!==wantedName||body.description!==wantedDesc||body.enabled!==true||body.sticky!==true||
            body.return_mode!=="new_sessions"||!legal){
            p.blocked.push([method,u.pathname,"invalid synthetic attempted body"]);return Response.json({message:"Fixture blocked invalid attempted alias write"},{status:403});
          }
          // Do not delegate to writable fixture. Accept neither old nor new data;
          // simply observe the exact attempted legal body then refuse it.
          const receipt={method,id:ID,body:project(body),status:409,consumed:false,phase:p.phase,route:location.hash,
            accepted:p.snapshot().aliases,acceptedStatus:p.snapshot().aliasConfigStatus,mockAliases:f.aliases.map(project)};
          p.attempts.push(receipt);
          const res=Response.json({message:REFUSAL},{status:409});
          const text=res.text.bind(res);res.text=async()=>{const v=await text();receipt.consumed=true;return v};
          return res;
        }
        const operation=/\/(?:discover|test|export|import|refresh|actions|open-external-url)(?:\/|$)/u.test(u.pathname);
        const unknownAliasGet=u.pathname.startsWith(prefix+"/aliases/")&&u.pathname!==prefix+"/aliases/settings"&&u.pathname!==prefix+"/aliases/metrics";
        if(u.origin!==location.origin||method!=="GET"||operation||unknownAliasGet){
          p.blocked.push({method,kind:"forbidden-other-operation"});return Response.json({message:"Every other operation is blocked"},{status:403});
        }
        if(u.pathname===prefix+"/models")return readResponse(Response.json(models),"/models");
        if(u.pathname===prefix+"/aliases")return readResponse(p.failRead?Response.json({message:"Synthetic alias catalog unavailable"},{status:503}):Response.json(f.aliases),"/aliases");
        if(u.pathname===prefix+"/aliases/settings"){
          const phase=p.phase,route=location.hash;
          return readResponse(await old(input,init),"/aliases/settings",phase,route);
        }
        return old(input,init);
      };
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
      p.snapshot=()=>{
        const s=appStore.getSnapshot();return {aliases:s.aliases.map(project),aliasConfigStatus:s.aliasConfigStatus,
          models:s.models.map(m=>m.model_hash),busy:s.busy};
      };
      p.publish=async stage=>{
        if(location.hash!=="#/harness/cursor"||!t.stages.includes(stage))throw Error("Unexpected stage or non-hidden route");
        p.phase="publication-"+stage;p.failRead=stage!=="accepted-add";p.publicationFailure=null;
        const remote=structuredClone(base);
        if(stage==="accepted-add"||stage==="failed-only"){remote.targets=[target(A),target(B)];remote.updated_at_ms=200}
        // The failed-after-add proposes an A-only newer directory, *never*
        // accepts it. Only prior exact successful [A,B] is authoritative.
        if(stage==="failed-after-add"){remote.targets=[target(A)];remote.updated_at_ms=300}
        f.aliases=[remote];
        try{await appStore.refreshAliases()}catch(error){p.publicationFailure=error instanceof Error?error.message:String(error)}
        finally{
          // After any deliberate failure, every subsequent alias GET must
          // remain failed through Activity return, fake Save and Cancel.
          p.phase="after-"+stage;
        }
        return p.audit();
      };
      p.prepareReturn=()=>{
        if(location.hash!=="#/harness/cursor"||!p.failRead)throw Error("Expected hidden failed-read authority before returning");
        p.phase="return-failed";
      };
      p.audit=()=>({snapshot:p.snapshot(),mockAliases:f.aliases.map(project),reads:p.reads.slice(),attempts:p.attempts.slice(),
        blocked:p.blocked.slice(),publicationFailure:p.publicationFailure,failRead:p.failRead,
        underlyingWrites:f.events.filter(e=>!e.startsWith("GET ")),
        route:location.hash,guard:{...window.aliasRemoteDraftBoundary,forbiddenClicks:window.aliasRemoteDraftBoundary.forbiddenClicks.slice()}});
      await appStore.refresh();
    },{t,ID,A,B,ORIGINAL,ORIGINAL_DESC,LOCAL_NAME,LOCAL_DESC,REFUSAL});
    const initial=await audit();safe(initial);
    const baseTargets=t.base==="two"?[makeTarget(A),makeTarget(B)]:[makeTarget(A)];
    check(initial.snapshot.aliasConfigStatus==="ready"&&initial.snapshot.aliases.length===1&&initial.snapshot.aliases[0].id===ID&&
      initial.snapshot.aliases[0].created_at_ms===100&&initial.snapshot.aliases[0].updated_at_ms===100&&initial.snapshot.aliases[0].description===ORIGINAL_DESC&&
      equal(initial.snapshot.models,[A.hash,B.hash])&&equal(initial.snapshot.aliases[0].targets,projection(baseTargets))&&
      initial.reads.some(r=>r.phase==="initial"&&r.path==="/aliases"&&r.status===200&&r.consumed==="json")&&
      initial.reads.some(r=>r.phase==="initial"&&r.path==="/aliases/settings"&&r.status===200&&r.consumed==="json")&&!initial.attempts.length,
      "Actual initial accepted alias/model snapshot not established",initial);
    await nav.click();await page.waitForURL(u=>u.hash==="#/model-groups");await frames();
    const row=page.getByText(ORIGINAL,{exact:true}).locator("xpath=..");
    const edit=row.getByRole("button",{name:"编辑",exact:true});
    await edit.waitFor({state:"visible",timeout:6000});check(await edit.count()===1,"Cannot identify exact fictional alias editor");
    await edit.click();await editor.waitFor({state:"visible",timeout:6000});
    check(await name.inputValue()===ORIGINAL&&await description.inputValue()===ORIGINAL_DESC,"Opening draft did not reflect accepted initial scalar fields");
    return {initial,baseTargets};
  }
  async function localTargetRows(){
    const rows=[];
    for(const x of [A,B]){
      // Actual AliasEditor target row name: ordered number plus existing model label.
      const label=editor.getByText(new RegExp("^[12]\\. "+x.label+"$"));
      if(await label.count()===1&&await label.isVisible())rows.push((await label.innerText()).trim());
    }
    return rows.sort((a,b)=>Number(a.split(".")[0])-Number(b.split(".")[0]));
  }
  try{
    for(const t of scenarios){
      const {initial,baseTargets}=await setup(t);
      await description.fill(LOCAL_DESC);await frames();
      const localRows=await localTargetRows();
      check(equal(localRows,["1. "+A.label])&&await name.inputValue()===ORIGINAL&&await description.inputValue()===LOCAL_DESC,
        "Exact metadata-only local edit and unmodified A member not established");
      await page.goBack({waitUntil:"commit"});await page.waitForURL(u=>u.hash==="#/harness/cursor");
      await editor.waitFor({state:"hidden",timeout:4000});
      const hiddenAt=await page.evaluate(()=>performance.now());await page.waitForTimeout(1000);await frames();
      const away={route:new URL(page.url()).hash,visible:await editor.isVisible(),hiddenMs:await page.evaluate(x=>performance.now()-x,hiddenAt)};
      check(away.route==="#/harness/cursor"&&!away.visible&&away.hiddenMs>=700,"Actual long hidden route precondition missing",away);
      const publicationProofs=[];
      for(const stage of t.stages){
        check(new URL(page.url()).hash==="#/harness/cursor"&&!await editor.isVisible(),"Editor not actually hidden before publication");
        await page.evaluate(stage=>window.aliasRemoteDraftProbe.publish(stage),stage);
        await page.waitForFunction(stage=>{
          const p=window.aliasRemoteDraftProbe,phase="publication-"+stage,failed=stage!=="accepted-add";
          return p.reads.some(r=>r.phase===phase&&r.route==="#/harness/cursor"&&r.path==="/aliases"&&r.status===(failed?503:200)&&r.consumed===(failed?"text":"json"))&&
            p.reads.some(r=>r.phase===phase&&r.route==="#/harness/cursor"&&r.path==="/aliases/settings"&&r.status===200&&r.consumed==="json");
        },stage,{timeout:6000});
        const stageAudit=await audit();safe(stageAudit);
        const actual=stageAudit.snapshot.aliases[0],mock=stageAudit.mockAliases[0],failed=stage!=="accepted-add";
        const expectedStatus=failed?"unavailable":"ready",acceptedTargets=stage==="failed-only"?[makeTarget(A)]:[makeTarget(A),makeTarget(B)];
        const proposedTargets=stage==="failed-after-add"?[makeTarget(A)]:[makeTarget(A),makeTarget(B)];
        const acceptedUpdated=stage==="failed-only"?100:200,proposedUpdated=stage==="failed-after-add"?300:200;
        const exactParsed=stageAudit.reads.some(r=>r.phase==="publication-"+stage&&r.route==="#/harness/cursor"&&r.path==="/aliases"&&
          r.status===(failed?503:200)&&r.consumed===(failed?"text":"json")&&r.proposed?.length===1&&r.proposed[0].id===ID&&
          r.proposed[0].created_at_ms===100&&r.proposed[0].updated_at_ms===proposedUpdated&&equal(r.proposed[0].targets,projection(proposedTargets)));
        check(stageAudit.snapshot.aliases.length===1&&stageAudit.mockAliases.length===1&&actual.id===ID&&mock.id===ID&&
          actual.created_at_ms===100&&mock.created_at_ms===100&&actual.updated_at_ms===acceptedUpdated&&mock.updated_at_ms===proposedUpdated&&
          actual.display_name===ORIGINAL&&actual.description===ORIGINAL_DESC&&actual.enabled&&actual.sticky&&actual.return_mode==="new_sessions"&&
          stageAudit.snapshot.aliasConfigStatus===expectedStatus&&stageAudit.failRead===failed&&Boolean(stageAudit.publicationFailure)===failed&&
          equal(actual.targets,projection(acceptedTargets))&&equal(mock.targets,projection(proposedTargets))&&exactParsed&&
          stageAudit.route==="#/harness/cursor"&&!stageAudit.attempts.length&&equal(stageAudit.snapshot.models,[A.hash,B.hash]),
          "Exact accepted snapshot, failed-read retained authority, or response consumption missing",stageAudit);
        await frames();await page.waitForTimeout(550);await frames();
        const boundaryAfter={hash:new URL(page.url()).hash,visible:await editor.isVisible()};
        check(boundaryAfter.hash==="#/harness/cursor"&&!boundaryAfter.visible,"Editor not actually hidden after publication");
        const retainedAfter=await audit();safe(retainedAfter);
        check(retainedAfter.snapshot.aliasConfigStatus===expectedStatus&&equal(retainedAfter.snapshot.aliases,stageAudit.snapshot.aliases)&&
          equal(retainedAfter.mockAliases,stageAudit.mockAliases)&&retainedAfter.failRead===failed&&!retainedAfter.attempts.length,
          "Accepted snapshot/failed read did not persist at hidden stage");
        publicationProofs.push({stage,acceptedUpdated,proposedUpdated,expectedStatus,exactParsed,boundaryAfter,stageAudit,retainedAfter});
      }
      const published=publicationProofs.at(-1).retainedAfter;
      const acceptedTargets=t.change?[makeTarget(A),makeTarget(B)]:[makeTarget(A)];
      const expectedStatus="unavailable";
      check(published.snapshot.aliasConfigStatus===expectedStatus&&published.failRead&&
        equal(published.snapshot.aliases[0].targets,projection(acceptedTargets)),"Last authoritative row not retained through failed read");
      await page.evaluate(()=>window.aliasRemoteDraftProbe.prepareReturn());
      await page.goForward({waitUntil:"commit"});await page.waitForURL(u=>u.hash==="#/model-groups");
      await editor.waitFor({state:"visible",timeout:6000});
      // A genuine active-route failure must also be consumed. The retained
      // row cannot silently be replaced by a successful route-return GET.
      await page.waitForFunction(()=>{
        const p=window.aliasRemoteDraftProbe;
        return p.reads.some(r=>r.phase==="return-failed"&&r.route==="#/model-groups"&&r.path==="/aliases"&&r.status===503&&r.consumed==="text")&&
          p.reads.some(r=>r.phase==="return-failed"&&r.route==="#/model-groups"&&r.path==="/aliases/settings"&&r.status===200&&r.consumed==="json");
      },null,{timeout:6000});
      await frames();
      const beforeSave=await audit();safe(beforeSave);
      const visibleBeforeSave=await localTargetRows();
      const acceptedRows=acceptedTargets.map((target,i)=>{
        const model=[A,B].find(m=>m.hash===target.source.model_hash);
        check(!!model,"Accepted source missing fictional model");return (i+1)+". "+model.label;
      });
      const validBeforeRows=equal(visibleBeforeSave,localRows)||(t.change&&equal(visibleBeforeSave,acceptedRows));
      check(beforeSave.snapshot.aliases.length===1&&equal(beforeSave.snapshot.aliases,published.snapshot.aliases)&&
        equal(beforeSave.snapshot.aliases[0].targets,projection(acceptedTargets))&&equal(beforeSave.mockAliases,published.mockAliases)&&
        beforeSave.snapshot.aliasConfigStatus===expectedStatus&&beforeSave.route==="#/model-groups"&&
        beforeSave.failRead===true&&beforeSave.attempts.length===0&&validBeforeRows&&
        await name.inputValue()===(t.local==="name"?LOCAL_NAME:ORIGINAL)&&
        await description.inputValue()===(t.local==="description"?LOCAL_DESC:ORIGINAL_DESC),
        "Actual editor/accepted authority/ordered rows before explicit Save missing",{beforeSave,visibleBeforeSave,localRows,acceptedRows});
      await save.click(); // only the exact fake refusal endpoint can receive this
      await page.waitForFunction(()=>window.aliasRemoteDraftProbe.attempts.length===1&&window.aliasRemoteDraftProbe.attempts[0].consumed,{},{timeout:6000});
      const settled=await audit();safe(settled);
      await editor.getByRole("alert").filter({hasText:REFUSAL}).waitFor({state:"visible",timeout:4000});
      check(await editor.isVisible()&&await save.isEnabled()&&await cancel.isEnabled(),"Rejected fake PUT did not retain accessible editor");
      const receipt=settled.attempts[0];
      check(settled.attempts.length===1&&receipt.method==="PUT"&&receipt.id===ID&&receipt.status===409&&receipt.consumed&&
        receipt.route==="#/model-groups"&&settled.guard.saveClicks===1&&
        settled.failRead===true&&settled.snapshot.aliasConfigStatus===expectedStatus&&receipt.acceptedStatus===expectedStatus&&
        equal(receipt.accepted,published.snapshot.aliases)&&equal(receipt.mockAliases,published.mockAliases)&&
        equal(settled.mockAliases,published.mockAliases)&&equal(settled.snapshot.aliases,published.snapshot.aliases),
        "Exact rejected fictional PUT/unchanged authority not established",settled);
      const expectedWire=projection(acceptedTargets),actualWire=receipt.body.targets;
      const correct=equal(actualWire,expectedWire);
      const staleBaselineWire=t.change&&equal(actualWire,projection(baseTargets))&&!equal(actualWire,projection(acceptedTargets));
      const omittedAcceptedMember=t.change&&acceptedTargets.some(x=>!actualWire.some(y=>y.id===x.id&&equal(y.source,x.source)));
      const retainedLocal={name:await name.inputValue(),description:await description.inputValue(),rows:await localTargetRows()};
      const retainedRows=equal(retainedLocal.rows,visibleBeforeSave)||(t.change&&equal(retainedLocal.rows,acceptedRows));
      check(retainedLocal.name===(t.local==="name"?LOCAL_NAME:ORIGINAL)&&retainedLocal.description===(t.local==="description"?LOCAL_DESC:ORIGINAL_DESC)&&
        retainedRows&&(!t.change?equal(retainedLocal.rows,localRows):true),
        "Rejected fake PUT discarded local metadata or ordered member intent",{retainedLocal,visibleBeforeSave,localRows,acceptedRows});
      await cancel.click();await editor.waitFor({state:"hidden",timeout:4000});await frames();
      const final=await audit();safe(final);
      check(final.attempts.length===1&&final.guard.saveClicks===1&&final.failRead===true&&
        final.snapshot.aliasConfigStatus===expectedStatus&&equal(final.mockAliases,published.mockAliases)&&
        equal(final.snapshot.aliases,published.snapshot.aliases),"Cancellation/refusal changed fixture authority or released failed-read case prematurely",final);
      const failStage=t.change?"failed-after-add":"failed-only";
      const failureIndex=final.reads.findIndex(r=>r.path==="/aliases"&&r.phase==="publication-"+failStage&&r.status===503&&r.consumed==="text");
      const laterModelReads=failureIndex>=0?final.reads.slice(failureIndex).filter(r=>r.path==="/aliases"):[];
      check(failureIndex>=0&&laterModelReads.every(r=>r.status===503)&&laterModelReads.some(r=>r.phase==="return-failed"&&r.route==="#/model-groups"&&r.consumed==="text"),
        "Failed-read boundary released or return authority not observed");
      check(equal(publicationProofs.map(x=>x.stage),t.stages),"Wrong exact hidden publication sequence");
      records.push({tag:t.tag,change:t.change,initial,localRows,away,publicationProofs,published,beforeSave,visibleBeforeSave,settled,
        expectedWire,actualWire,correct,staleBaselineWire,omittedAcceptedMember,retainedLocal,acceptedRows,validBeforeRows,retainedRows,
        failReadHeld:true,returnFailureConsumed:true,final});
    }
  }finally{
    await page.unroute("**/*",guard);page.off("pageerror",onError);page.off("console",onConsole);page.off("response",onResponse);
    page.off("popup",onPopup);page.off("download",onDownload);page.off("filechooser",onPicker);
  }
  const boundarySafe=[actualTransport,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers].every(x=>x.length===0);
  const controlsHealthy=scenarios.filter(t=>!t.change).every(t=>records.some(r=>r.tag===t.tag&&r.correct));
  const qualifiedRed=boundarySafe&&controlsHealthy&&records.length===scenarios.length?
    records.filter(r=>r.change&&r.staleBaselineWire&&r.omittedAcceptedMember&&r.failReadHeld&&r.returnFailureConsumed).map(r=>r.tag):[];
  return {passed:boundarySafe&&controlsHealthy&&records.length===scenarios.length&&records.every(r=>r.correct),
    controlsHealthy,boundarySafe,qualifiedRed,accepted:records.filter(r=>r.correct).length,tests:scenarios.length,
    records,actualTransport,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers,realWrites:0,realDeletes:0,
    scope:"Exact fake409 alias PUT after hidden accepted/failed directory reads; latest retained same-generation source with unavailable status, no actual write/delete/provider"};
}
