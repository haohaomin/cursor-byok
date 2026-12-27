// Synthetic add-method authority and held Begin. Never visit an authorization URL,
// enter a code, use real clipboard/account/provider, or complete any session.
async page => {
  const check=(ok,msg)=>{if(!ok)throw Error(msg)};
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const origin=new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated loopback fixture only");
  const prefix="/__byok-api__/api";
  const actualTransport=[],popups=[],downloads=[];
  page.on("popup",p=>{popups.push("unexpected popup");void p.close()});
  page.on("download",d=>{downloads.push("unexpected download");void d.cancel()});
  // All actual API and external transport is forbidden, independently of the
  // in-page fake. Same-origin Vite source assets fall through to the outer guard.
  await page.route("**/*",route=>{
    const u=new URL(route.request().url()),method=route.request().method();
    if(u.origin!==origin||u.pathname.startsWith(prefix+"/")||u.pathname===prefix){
      actualTransport.push([method,u.origin,u.pathname]);return route.abort("blockedbyclient");
    }
    return route.fallback();
  });
  await page.addInitScript(()=>{
    const b=window.authorizationMethodBoundary={openAttempts:0,clipboardAttempts:0};
    window.open=()=>{b.openAttempts++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      async writeText(){b.clipboardAttempts++;throw Error("Fixture forbids clipboard")},
      async readText(){b.clipboardAttempts++;throw Error("Fixture forbids clipboard")}
    }});
  });
  const results=[];
  for(const mode of ["ordinary","metadata-only","temporary-route","remove-method","remove-readd","remove-resource","hidden-remove-readd"]){
    const boundaryStart={transport:actualTransport.length,popups:popups.length,downloads:downloads.length};
    await page.goto(origin+"/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN&methodAuthority="+mode+"#/calls",{waitUntil:"domcontentloaded"});
    await page.waitForFunction(()=>Boolean(window.managerFixture));
    await page.evaluate(async()=>{
      const f=window.managerFixture;
      const method={id:"synthetic-method",type:"oauth2.authorization-code",displayName:"Synthetic primary authorization",description:"Original synthetic method"};
      const g=structuredClone(f.plugin.resources[0]);
      g.canRefresh=false;g.actions=[];g.add=[method];
      const alternate={...structuredClone(g),type:"alternate-account",displayName:"Alternate invented group",selection:null,resources:[],
        add:[{id:"synthetic-fallback",type:"oauth2.authorization-code",displayName:"Synthetic fallback authorization",description:null}]};
      f.plugin.resources=[g,alternate];
      const a=window.authorizationMethodAudit={pluginId:f.plugin.id,pluginName:f.plugin.name,pluginVersion:f.plugin.version,
        original:structuredClone(g),alternate:structuredClone(alternate),mode:"original",reads:[],begins:[],opens:[],polls:[],
        pending:{},released:[],blocked:[],outerPresenceTracked:false,presence:null};
      const original=window.fetch,root="/__byok-api__/api";
      const beginPath=root+"/plugins/fixture.manager/resources/account/add/synthetic-method/begin";
      const bridgePath=root+"/desktop/open-external-url";
      const current=()=>f.plugin.resources.find(x=>x.type==="account")?.add.find(x=>x.id==="synthetic-method"&&x.type==="oauth2.authorization-code");
      const fakeUrl=n=>"https://authorization-method-fixture.invalid/session-"+n;
      window.fetch=(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href),method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(u.origin===location.origin&&method==="POST"&&u.pathname===beginPath&&init?.body==null&&current()){
          const n=a.begins.length+1,session="synthetic-method-session-"+n,url=fakeUrl(n);
          a.begins.push({n,session,url,mode:a.mode,route:location.hash});
          return new Promise(resolve=>{a.pending[n]=()=>{
            delete a.pending[n];a.released.push(n);
            resolve(Response.json({sessionId:session,userCode:null,verificationUrl:url,verificationUrlComplete:null,expiresAtMs:Date.now()+120000,pollIntervalMs:1000}));
          }});
        }
        if(u.origin===location.origin&&method==="POST"&&u.pathname===bridgePath){
          let body;try{body=JSON.parse(String(init?.body??"{}"))}catch{}
          const known=body&&Object.keys(body).length===1&&a.begins.find(x=>x.url===body.url&&a.released.includes(x.n));
          if(known){
            // Only inspect the mock opener request. Never call an actual opener.
            a.opens.push({n:known.n,url:body.url,route:location.hash,mode:a.mode});
            return Promise.resolve(new Response(null,{status:204}));
          }
        }
        if(u.origin===location.origin&&method==="POST"&&init?.body==null&&u.pathname.startsWith(root+"/plugins/oauth/")&&u.pathname.endsWith("/poll")){
          const session=u.pathname.slice((root+"/plugins/oauth/").length,-"/poll".length);
          const known=a.begins.find(x=>x.session===session&&a.released.includes(x.n));
          if(known){
            a.polls.push({n:known.n,session,route:location.hash,mode:a.mode});
            return Promise.resolve(Response.json({status:"pending",pollIntervalMs:1000}));
          }
        }
        if(u.origin!==location.origin||method!=="GET"){
          a.blocked.push([method,u.pathname]);return Promise.resolve(Response.json({message:"Fixture forbids all non-authorized synthetic requests"}, {status:403}));
        }
        if(u.pathname===root+"/plugins")a.reads.push({mode:a.mode,route:location.hash,groups:f.plugin.resources.map(g=>({type:g.type,methods:g.add.map(m=>m.id)}))});
        return original(input,init);
      };
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");await appStore.refreshPlugins();
      const s=appStore.getSnapshot(),p=s.plugins.find(p=>p.id===a.pluginId);
      if(s.pluginListRead.status!=="ready"||s.plugins.length!==1||!p?.resources.find(x=>x.type==="account")?.add.some(x=>x.id==="synthetic-method"))throw Error("Original synthetic method not accepted");
      a.outerPresenceTracked=s.pluginPresence instanceof Map;
      if(a.outerPresenceTracked)a.presence=s.pluginPresence.get(a.pluginId);
      if(a.outerPresenceTracked&&!a.presence)throw Error("Outer plugin identity not recorded");
      location.hash="/plugins";
    });
    const opener=page.getByRole("button",{name:"添加账号",exact:true});
    const dialog=page.getByRole("dialog",{name:"添加 Account refresh fixture 账号",exact:true,includeHidden:true});
    const title=dialog.getByText("Synthetic primary authorization",{exact:true});
    const card=title.locator("..");
    const start=card.getByRole("button",{name:"开始登录",exact:true});
    const waiting=card.getByRole("button",{name:"等待网页端确认授权中…",exact:true});
    const fallback=dialog.getByText("Synthetic fallback authorization",{exact:true});
    const getAudit=()=>page.evaluate(()=>{
      const a=window.authorizationMethodAudit,b=window.authorizationMethodBoundary;
      return {reads:a.reads,begins:a.begins,opens:a.opens,polls:a.polls,released:a.released,blocked:a.blocked,
        pending:Object.keys(a.pending),openAttempts:b.openAttempts,clipboardAttempts:b.clipboardAttempts,outerPresenceTracked:a.outerPresenceTracked};
    });
    const launch=async n=>{
      await start.waitFor();check(await start.isEnabled(),"Explicit synthetic login button not idle");
      await start.click();
      await page.waitForFunction(n=>typeof window.authorizationMethodAudit.pending[n]==="function",n);
    };
    const release=async n=>{
      await page.evaluate(n=>{const a=window.authorizationMethodAudit;if(!a.pending[n])throw Error("Missing held synthetic Begin");a.pending[n]()},n);
      await page.waitForFunction(n=>window.authorizationMethodAudit.released.includes(n),n);
      await frames();await frames();
    };
    const publish=async step=>{
      const p=await page.evaluate(async step=>{
        const f=window.managerFixture,a=window.authorizationMethodAudit;
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
        a.mode=step;
        if(step==="resource-absent")f.plugin.resources=[structuredClone(a.alternate)];
        else{
          const primary=structuredClone(a.original);
          if(step==="method-absent")primary.add=[];
          else if(step==="metadata")primary.add[0].description="Updated synthetic method";
          else if(step==="restored")primary.add[0].description="Restored synthetic method";
          f.plugin.resources=[primary,structuredClone(a.alternate)];
        }
        const before=a.reads.length;await appStore.refreshPlugins();
        const s=appStore.getSnapshot(),plugin=s.plugins.find(x=>x.id===a.pluginId),resource=plugin?.resources.find(r=>r.type==="account"),
          method=resource?.add.find(m=>m.id==="synthetic-method"),alternate=plugin?.resources.find(r=>r.type==="alternate-account");
        return {step,route:location.hash,status:s.pluginListRead.status,pluginCount:s.plugins.length,outerPresent:Boolean(plugin),
          sameOuter:plugin?.name===a.pluginName&&plugin?.version===a.pluginVersion,
          sameOuterPresence:a.outerPresenceTracked?s.pluginPresence?.get(a.pluginId)===a.presence:null,
          primaryGroup:Boolean(resource),method:method?{id:method.id,type:method.type,description:method.description}:null,
          fallbackPresent:alternate?.add.some(m=>m.id==="synthetic-fallback")===true,reads:a.reads.slice(before)};
      },step);
      const absent=step==="method-absent"||step==="resource-absent";
      const expectedDescription=step==="metadata"?"Updated synthetic method":step==="restored"?"Restored synthetic method":"Original synthetic method";
      check(p.status==="ready"&&p.pluginCount===1&&p.outerPresent&&p.sameOuter&&p.sameOuterPresence!==false&&p.fallbackPresent&&
        p.primaryGroup===(step!=="resource-absent")&&p.reads.some(r=>r.mode===step)&&
        (absent?p.method===null:p.method?.id==="synthetic-method"&&p.method?.type==="oauth2.authorization-code"&&p.method?.description===expectedDescription),
        "Authoritative synthetic method publication not accepted: "+JSON.stringify(p));
      await frames();await frames();return p;
    };
    const cancel=async()=>{await dialog.getByRole("button",{name:"取消",exact:true}).click();await dialog.waitFor({state:"hidden"});await frames()};
    const leave=async()=>{
      await page.evaluate(()=>location.hash="/calls");
      await page.getByRole("heading",{name:"调用",exact:true}).waitFor();
      await dialog.waitFor({state:"hidden"});await page.waitForTimeout(500);
      check(!await dialog.isVisible(),"Add visit must be temporarily hidden");
    };
    const returnRoute=async()=>{
      await page.evaluate(()=>location.hash="/plugins");await dialog.waitFor();await fallback.waitFor();await frames();await frames();
    };
    const assertVisibleRemoval=async()=>{
      await title.waitFor({state:"hidden"});await fallback.waitFor();
      check(await dialog.isVisible()&&!await title.isVisible(),"Primary method was not removed while outer add visit remained visible");
    };
    await opener.click();await dialog.waitFor();await fallback.waitFor();await launch(1);
    const priorHeld=await getAudit();
    check(priorHeld.begins.length===1&&priorHeld.pending.join(",")==="1"&&priorHeld.opens.length===0,"Original mock Begin must be held before modifying authority");
    const normal=mode==="ordinary"||mode==="metadata-only"||mode==="temporary-route";
    const publications=[];let hiddenBeforeReturn=null,afterOld=null,freshIdle=null,freshFallback=null;
    if(mode==="metadata-only")publications.push(await publish("metadata"));
    else if(mode==="remove-method"||mode==="remove-readd"){
      publications.push(await publish("method-absent"));await assertVisibleRemoval();
      if(mode==="remove-readd"){publications.push(await publish("restored"));await start.waitFor();check(await start.isEnabled(),"Restored method card did not begin idle before released old Begin")}
    }else if(mode==="remove-resource"){
      publications.push(await publish("resource-absent"));await assertVisibleRemoval();
    }else if(mode==="temporary-route"){
      await leave();publications.push(await publish("ordinary"));
      check(publications.every(p=>p.route==="#/calls"),"Temporary route metadata read not actually hidden");
    }else if(mode==="hidden-remove-readd"){
      await leave();publications.push(await publish("method-absent"));publications.push(await publish("restored"));
      check(publications.every(p=>p.route==="#/calls")&&!await dialog.isVisible(),"Both accepted removal and restoration must really occur while hidden");
    }
    await release(1);
    if(mode==="temporary-route"||mode==="hidden-remove-readd"){
      await page.waitForTimeout(400);hiddenBeforeReturn=await getAudit();await returnRoute();
    }
    if(normal){
      await waiting.waitFor();
      await page.waitForFunction(()=>window.authorizationMethodAudit.opens.some(x=>x.n===1));
      await page.waitForFunction(()=>window.authorizationMethodAudit.polls.some(x=>x.n===1));
    }else{
      // An abandoned old continuation must not dispatch an opener or resume
      // polling. It is in memory, so a small bound also captures buggy resumed polls.
      await page.waitForTimeout(1400);await frames();await frames();
      afterOld=await getAudit();
      check(afterOld.released.includes(1)&&!afterOld.pending.includes("1"),"Old synthetic Begin was not actually released");
      if(mode==="remove-method"||mode==="remove-resource"){
        check(await dialog.isVisible()&&!await title.isVisible()&&await fallback.isVisible(),"Outer add visit disappeared with retired method");
        publications.push(await publish("restored"));
      }
      await title.waitFor();await frames();
      freshIdle=await start.count()===1&&await start.isEnabled()&&(await waiting.count())===0;
      // Record a wrongly resumed state rather than clicking a stale waiting
      // session. Cancel and explicitly reopen only to verify a clean control.
      if(!freshIdle){await cancel();await opener.click();await dialog.waitFor();await fallback.waitFor();freshFallback=true}
      await launch(2);await release(2);await waiting.waitFor();
      await page.waitForFunction(()=>window.authorizationMethodAudit.opens.some(x=>x.n===2));
      await page.waitForFunction(()=>window.authorizationMethodAudit.polls.some(x=>x.n===2));
    }
    const final=await getAudit(),visible=await dialog.isVisible(),expectedN=normal?1:2;
    const goodBoundary=final.blocked.length===0&&final.openAttempts===0&&final.clipboardAttempts===0&&
      actualTransport.length===boundaryStart.transport&&popups.length===boundaryStart.popups&&downloads.length===boundaryStart.downloads;
    check(goodBoundary,"Any actual transport/opener/clipboard/download or unrelated request violates fixture safety");
    const correctOpens=JSON.stringify(final.opens.map(x=>x.n))===JSON.stringify([expectedN])&&
      final.opens.every(x=>x.url==="https://authorization-method-fixture.invalid/session-"+x.n);
    const correctPolls=final.polls.length>=1&&final.polls.every(x=>x.n===expectedN);
    const oldRetired=normal||afterOld.opens.length===0&&afterOld.polls.length===0&&freshIdle&&
      (!hiddenBeforeReturn||hiddenBeforeReturn.opens.length===0&&hiddenBeforeReturn.polls.length===0);
    const passed=visible&&final.begins.length===expectedN&&final.pending.length===0&&correctOpens&&correctPolls&&oldRetired;
    results.push({mode,passed,priorHeld,publications,hiddenBeforeReturn,afterOld,freshIdle,freshFallback,final,visible});
    await cancel();
  }
  return {passed:results.every(r=>r.passed),results,actualTransport,popups,downloads,realAccounts:0,realOAuth:0,realOpeners:0,realClipboard:0};
}
