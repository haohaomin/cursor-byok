// Real Proxy card + clean return authority. Password presence boolean only.
async page => {
  const check=(ok,why)=>{if(!ok)throw Error("Fixture precondition: "+why)};
  const bootstrapURL=new URL(page.url()),origin=bootstrapURL.origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Strict isolated loopback origin");
  check(bootstrapURL.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(()=>document.documentElement.dataset.fixtureBootstrap==="proxy-clean-auth-authority-v1"&&
      !("connectionSettingsFixture" in window)&&!("__TAURI_INTERNALS__" in window)),
    "Actual neutral in-memory bootstrap required, no active app/demo");
  const apiRoot="/__byok-api__/api",endpoint=apiRoot+"/settings/proxy";
  const priorAddress="http://previous-proxy-fixture.invalid:7890",remoteAddress="http://confirmed-proxy-fixture.invalid:7891",
    localAddress="http://local-proxy-fixture.invalid:7892",oldUser="fixture-previous-user",newUser="fixture-confirmed-user";
  const previous={mode:"custom",address:priorAddress,auth_enabled:false,username:"",has_password:false};
  const remoteAuth={mode:"custom",address:priorAddress,auth_enabled:true,username:newUser,has_password:true};
  const remoteBoth={...remoteAuth,address:remoteAddress};
  const remoteAddressOnly={...previous,address:remoteAddress};
  const previousAuth={...previous,auth_enabled:true,username:oldUser,has_password:true};
  const errorText="Synthetic Proxy preference rejected",readError="Synthetic Proxy return read unavailable";
  const cases=[
    {id:"clean-confirmed-auth-created",initial:previous,remote:remoteAuth,local:"none",target:true},
    {id:"clean-confirmed-auth-and-address-created",initial:previous,remote:remoteBoth,local:"none",target:true},
    {id:"clean-confirmed-unchanged",initial:previous,remote:previous,local:"none",target:false},
    {id:"explicit-address-retained",initial:previous,remote:remoteAddressOnly,local:"address",target:false},
    {id:"explicit-auth-disable-retained",initial:previousAuth,remote:previousAuth,local:"auth-off",target:false},
    {id:"failed-return-preserves-old-authority",initial:previous,remote:remoteAuth,local:"address",target:false,failed:true,noSave:true},
    {id:"held-return-preserves-explicit-address",initial:previous,remote:remoteAddressOnly,local:"address",target:false,held:true,noSave:true},
    {id:"same-authority-witness-no-save",initial:previous,remote:remoteAuth,local:"none",target:false,noSave:true,witness:true},
  ];
  const transport=[],popups=[],downloads=[],pickers=[],pageErrors=[],consoleErrors=[],httpErrors=[];
  const onPopup=p=>{popups.push(true);void p.close().catch(()=>{})};
  const onDownload=d=>{downloads.push(true);void d.cancel().catch(()=>{})};
  const onPicker=()=>pickers.push(true);
  const onPageError=e=>pageErrors.push(String(e));
  const onConsole=m=>{if(m.type()==="error")consoleErrors.push(m.text())};
  const onResponse=r=>{if(r.status()>=400)httpErrors.push({status:r.status(),path:new URL(r.url()).pathname})};
  page.on("popup",onPopup);page.on("download",onDownload);page.on("filechooser",onPicker);
  page.on("pageerror",onPageError);page.on("console",onConsole);page.on("response",onResponse);
  const guard=async route=>{
    const req=route.request(),u=new URL(req.url());
    if(!["data:","blob:"].includes(u.protocol)&&(u.origin!==origin||req.method()!=="GET"||/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname))){
      transport.push({method:req.method(),kind:u.origin!==origin?"external":"actual-api-or-write",path:u.pathname});
      return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  await page.context().route("**/*",guard);await page.route("**/*",guard);
  const card=page.getByText("代理设置",{exact:true}).locator("xpath=ancestor::section[1]");
  const edit=card.getByRole("button",{name:"编辑",exact:true}),save=card.getByRole("button",{name:"保存",exact:true}),
    cancel=card.getByRole("button",{name:"取消",exact:true});
  const address=card.getByPlaceholder("http://127.0.0.1:7890");
  const auth=card.getByRole("checkbox",{name:"代理需要认证",exact:true});
  const user=card.getByRole("textbox",{name:"用户名",exact:true});
  // Password node is never focused, read, filled, clicked, or inspected for value.
  // Only node existence and its public placeholder attribute are observed.
  const passwordNode=card.locator('input[type="password"]');
  const mode=card.getByRole("button",{name:"代理方式",exact:true});
  const frames=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(done)))));
  const addressTag=v=>v===priorAddress?"previous":v===remoteAddress?"remote":v===localAddress?"local":"unexpected";
  const userTag=v=>v===""?"empty":v===oldUser?"previous":v===newUser?"remote":"unexpected";
  const viewTag=v=>({mode:v.mode,address:addressTag(v.address),auth:v.auth_enabled,user:userTag(v.username),hasPassword:v.has_password});
  const expectedBody=v=>({mode:v.mode,address:addressTag(v.address),auth:v.auth_enabled,user:userTag(v.username)});
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const editorState=async()=>{
    check(await mode.isVisible()&&await address.isVisible()&&await auth.isVisible(),"Actual custom Proxy editor required");
    const currentAuth=await auth.isChecked(),addr=await address.evaluate((el,vals)=>
      el.value===vals[0]?"previous":el.value===vals[1]?"remote":el.value===vals[2]?"local":"unexpected",
      [priorAddress,remoteAddress,localAddress]);
    const userCount=await user.count(),passwordCount=await passwordNode.count();
    check(userCount===(currentAuth?1:0)&&passwordCount===(currentAuth?1:0),"Authentication-dependent controls not consistent");
    const userLabel=currentAuth?await user.evaluate((el,vals)=>el.value===""?"empty":el.value===vals[0]?"previous":
      el.value===vals[1]?"remote":"unexpected",[oldUser,newUser]):null;
    // This is only UI's label for an already-confirmed presence boolean,
    // never the password value (even an empty value is not requested).
    const keepLabel=currentAuth?(await passwordNode.getAttribute("placeholder"))==="留空表示保留当前密码":false;
    return {modeCustom:(await mode.innerText()).trim()==="自定义",address:addr,auth:currentAuth,
      user:userLabel,passwordNodePresent:passwordCount===1,confirmedPresenceLabel:keepLabel};
  };
  const editorMatches=(e,v)=>e.modeCustom&&e.address===addressTag(v.address)&&e.auth===v.auth_enabled&&
    e.user===(v.auth_enabled?userTag(v.username):null)&&e.passwordNodePresent===v.auth_enabled&&
    e.confirmedPresenceLabel===(v.auth_enabled&&v.has_password);
  const summaryMatches=async v=>{
    const text=card.getByText(v.address,{exact:true});
    await text.waitFor({state:"attached",timeout:30000});
    const enabled=card.getByText(v.auth_enabled?"已启用":"未启用",{exact:true});
    await enabled.waitFor({state:"attached",timeout:30000});
    if(v.auth_enabled){
      await card.getByText(v.username||"—",{exact:true}).waitFor({state:"attached"});
      await card.getByText(v.has_password?"已设置":"未设置",{exact:true}).waitFor({state:"attached"});
    }else{
      check(await passwordNode.count()===0&&await card.getByText("已设置",{exact:true}).count()===0,
        "Inactive authentication summary unexpectedly claims a stored password");
    }
    return true;
  };
  const audit=()=>page.evaluate(()=>{
    const p=window.proxyCleanAuthAuthority,f=window.connectionSettingsFixture;
    return {phase:p.phase,reads:p.reads.map(x=>({...x})),writes:p.writes.map(x=>({...x})),denied:p.denied.slice(),
      addressEvents:p.addressEvents,authEvents:p.authEvents,otherInputEvents:p.otherInputEvents,passwordInteractions:p.passwordInteractions,
      modeClicks:p.modeClicks,editClicks:p.editClicks,cancelClicks:p.cancelClicks,saveClicks:p.saveClicks,
      trustedSaveClicks:p.trustedSaveClicks,unexpectedCardClicks:p.unexpectedCardClicks,
      pending:p.release!==null,fixtureProxyWrites:f.proxy.length,fixtureTabWrites:f.tab.length,
      current:p.tagView(p.current),remoteUnchanged:JSON.stringify(p.current)===JSON.stringify(p.remote)};
  });
  const waitRead=async(n,phase,status)=>{
    await page.waitForFunction(({n,phase,status})=>window.proxyCleanAuthAuthority.reads[n-1]?.consumed===true&&
      window.proxyCleanAuthAuthority.reads[n-1]?.phase===phase&&window.proxyCleanAuthAuthority.reads[n-1]?.status===status,
      {n,phase,status},{timeout:30000});
    await frames();check((await audit()).reads.length===n,"Exactly one consumed fake Proxy read per visit");
  };
  const depart=async()=>{
    await page.goBack({waitUntil:"commit"});await page.waitForURL(u=>u.hash==="#/");
    await card.waitFor({state:"hidden"});await page.waitForTimeout(700);await frames();
    check(!await card.isVisible()&&new URL(page.url()).hash==="#/","Actual full cached-page departure");
  };
  const returnToSettings=async()=>{
    await page.goForward({waitUntil:"commit"});await page.waitForURL(u=>u.hash==="#/settings");await card.waitFor();
  };
  const results=[];
  try{
    for(const c of cases){
      const fence=[transport.length,popups.length,downloads.length,pickers.length,pageErrors.length,consoleErrors.length,httpErrors.length];
      const entry=new URL("/__byok-api__/tests/browser/connection-settings.html",origin);
      entry.searchParams.set("proxyCleanAuthAuthority",c.id);entry.hash="/";
      await page.setViewportSize({width:1100,height:900});
      await page.goto(entry.href,{waitUntil:"domcontentloaded",timeout:90000});
      await page.getByRole("link",{name:"系统设置",exact:true}).waitFor({timeout:60000});
      await page.waitForFunction(()=>!!window.connectionSettingsFixture&&location.hash==="#/",null,{timeout:60000});
      await page.evaluate(({initial,remote,priorAddress,remoteAddress,localAddress,oldUser,newUser,errorText,readError,endpoint,apiRoot,failed,held})=>{
        const f=window.connectionSettingsFixture,prior=window.fetch;
        if(!f||"__TAURI_INTERNALS__" in window||localStorage.getItem("cursor-byok.locale")!=="zh-CN"||location.hash!=="#/")
          throw Error("Existing isolated zh-CN connection settings source fixture required");
        // Only boolean presence: no secret is generated, held or read, even
        // in the synthetic server. No password content is stored anywhere here.
        const safeView=v=>v&&Object.keys(v).sort().join(",")==="address,auth_enabled,has_password,mode,username"&&
          v.mode==="custom"&&[priorAddress,remoteAddress].includes(v.address)&&
          typeof v.auth_enabled==="boolean"&&typeof v.has_password==="boolean"&&["",oldUser,newUser].includes(v.username);
        if(!safeView(initial)||!safeView(remote))throw Error("Unexpected non-boolean Proxy fixture authority");
        const addrTag=v=>v===priorAddress?"previous":v===remoteAddress?"remote":v===localAddress?"local":"unexpected";
        const nameTag=v=>v===""?"empty":v===oldUser?"previous":v===newUser?"remote":"unexpected";
        const tagView=v=>({mode:v.mode,address:addrTag(v.address),auth:v.auth_enabled,user:nameTag(v.username),hasPassword:v.has_password});
        const p=window.proxyCleanAuthAuthority={phase:"initial",current:{...initial},remote:{...remote},tagView,
          failed:!!failed,held:!!held,release:null,reads:[],writes:[],denied:[],
          addressEvents:0,authEvents:0,otherInputEvents:0,passwordInteractions:0,modeClicks:0,
          editClicks:0,cancelClicks:0,saveClicks:0,trustedSaveClicks:0,unexpectedCardClicks:0};
        const isProxy=e=>{
          const section=e instanceof Element?e.closest("section"):null;
          return !!section&&!!section.querySelector("header")?.textContent.includes("代理设置");
        };
        const denySecret=e=>{
          if(e.target instanceof HTMLInputElement&&e.target.type==="password"&&isProxy(e.target)){
            p.passwordInteractions++;e.preventDefault();e.stopImmediatePropagation();return true;
          }
          return false;
        };
        document.addEventListener("pointerdown",denySecret,true);
        document.addEventListener("click",e=>{
          if(denySecret(e))return;
          if(!(e.target instanceof Element))return;
          const b=e.target.closest("button");
          if(!b||!isProxy(b))return;
          const label=(b.textContent??"").trim(),aria=b.getAttribute("aria-label")??"";
          if(label==="编辑")p.editClicks++;
          else if(label==="取消")p.cancelClicks++;
          else if(label==="保存"){p.saveClicks++;if(e.isTrusted)p.trustedSaveClicks++;}
          else if(aria==="代理方式")p.modeClicks++;
          else p.unexpectedCardClicks++;
        },true);
        document.addEventListener("input",e=>{
          if(denySecret(e))return;
          if(!(e.target instanceof HTMLInputElement)||!isProxy(e.target))return;
          if(e.target.placeholder==="http://127.0.0.1:7890")p.addressEvents++;
          else if(e.target.type!=="checkbox")p.otherInputEvents++;
        },true);
        document.addEventListener("change",e=>{
          if(denySecret(e))return;
          if(e.target instanceof HTMLInputElement&&isProxy(e.target)&&e.target.type==="checkbox")p.authEvents++;
        },true);
        const track=(res,rec,reader)=>{
          const fn=res[reader].bind(res);
          res[reader]=async(...args)=>{const result=await fn(...args);rec.consumed=true;return result};return res;
        };
        const block=(why,method,path)=>{p.denied.push({why,method,path});return Response.json({message:"Synthetic operation blocked"},{status:403})};
        window.fetch=async(input,init)=>{
          const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
          const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
          if(u.origin!==location.origin)return block("external",method,u.pathname);
          if(/^\/api(?:\/|$)/.test(u.pathname))return block("unexpected raw API path",method,u.pathname);
          if(u.pathname===endpoint&&!u.search){
            if(method==="GET"){
              const status=p.phase==="return"&&p.failed?503:200;
              const snapshot={...p.current},rec={phase:p.phase,status,view:tagView(snapshot),consumed:false,held:false};
              p.reads.push(rec);
              const res=status===200?track(Response.json(snapshot),rec,"json"):
                track(Response.json({message:readError},{status:503}),rec,"text");
              if(p.phase==="return"&&p.held){
                if(p.release)return block("duplicate held Proxy read",method,u.pathname);
                rec.held=true;return await new Promise(resolve=>{p.release=()=>{p.release=null;resolve(res)}});
              }
              return res;
            }
            if(method==="PUT"){
              const wire=String(init?.body);
              // No password values are part of this fixture. Reject the expected
              // JSON key token before parsing any proposed body containing it.
              if(/"password"\s*:/.test(wire))return block("password key forbidden",method,u.pathname);
              let body;try{body=JSON.parse(wire)}catch{return block("invalid body",method,u.pathname)}
              // Never read an unexpected password value; reject any password key
              // before considering the other fields, without logging its value.
              if(!body||Object.prototype.hasOwnProperty.call(body,"password")||
                Object.keys(body).sort().join(",")!=="address,auth_enabled,mode,username")
                return block("non-whitelisted fields including any password key",method,u.pathname);
              if(body.mode!=="custom"||![priorAddress,remoteAddress,localAddress].includes(body.address)||
                typeof body.auth_enabled!=="boolean"||!["",oldUser,newUser].includes(body.username)||
                p.phase!=="return"||location.hash!=="#/settings"||p.failed||p.held||
                p.saveClicks!==1||p.trustedSaveClicks!==1||p.writes.length!==0||
                p.reads.length!==2||!p.reads[1].consumed||p.reads[1].status!==200)
                return block("non-whitelisted actual user virtual Proxy put",method,u.pathname);
              const rec={status:409,mode:body.mode,address:addrTag(body.address),auth:body.auth_enabled,user:nameTag(body.username),
                noPasswordField:true,confirmedPresence:p.current.has_password,
                clearingRisk:body.auth_enabled===false&&p.current.auth_enabled===true&&p.current.has_password===true,consumed:false};
              p.writes.push(rec);
              // Always reject the virtual attempt. No configured setting or
              // password presence is changed, and no actual proxy is used.
              return track(Response.json({message:errorText},{status:409}),rec,"text");
            }
            return block("unexpected Proxy method",method,u.pathname);
          }
          if(method!=="GET")return block("non-GET outside exact virtual PUT",method,u.pathname);
          // Avoid unrelated default-locale write in the old demo.
          if(u.pathname===apiRoot+"/settings/commit"&&!u.search)
            return Response.json({model_id:"",prompt:"Synthetic fixed Commit prompt",prompt_locale:"zh-CN",default_prompt:"Synthetic default"});
          return prior(input,init);
        };
      },{initial:c.initial,remote:c.remote,priorAddress,remoteAddress,localAddress,oldUser,newUser,errorText,readError,
        endpoint,apiRoot,failed:!!c.failed,held:!!c.held});
      await page.getByRole("link",{name:"系统设置",exact:true}).click();await page.waitForURL(u=>u.hash==="#/settings");
      await waitRead(1,"initial",200);await summaryMatches(c.initial);
      await edit.click();await address.waitFor();
      const initialEditor=await editorState();
      check(editorMatches(initialEditor,c.initial),"Initial actual confirmed Proxy editor mismatch");
      if(c.local==="address")await address.fill(localAddress);
      else if(c.local==="auth-off"){
        // The native checkbox is visually represented by a sibling span/svg.
        // Use a real keyboard toggle; do not force a click through the overlay.
        check(await auth.isChecked(),"Explicit auth-off control must start checked");
        await auth.focus();
        check(await auth.evaluate(el=>document.activeElement===el),"Native auth checkbox actually owns focus");
        await page.keyboard.press("Space");await frames();
        check(!await auth.isChecked(),"Actual trusted Space did not turn authentication off");
      }
      const localExpected=c.local==="address"?{...c.initial,address:localAddress}:
        c.local==="auth-off"?{...c.initial,auth_enabled:false}:c.initial;
      const edited=await editorState();
      check(editorMatches(edited,localExpected),"Actual predeparture local editor intent mismatch");
      const beforeLeave=await audit();
      console.log("SYNTHETIC PROXY PREDEPARTURE",JSON.stringify({mode:c.id,addressEvents:beforeLeave.addressEvents,
        authEvents:beforeLeave.authEvents,modeClicks:beforeLeave.modeClicks,saveClicks:beforeLeave.saveClicks,
        passwordInteractions:beforeLeave.passwordInteractions,returned:edited}));
      check(same(beforeLeave.reads[0].view,viewTag(c.initial))&&beforeLeave.editClicks===1&&
        beforeLeave.saveClicks===0&&beforeLeave.writes.length===0&&beforeLeave.otherInputEvents===0&&
        beforeLeave.passwordInteractions===0&&beforeLeave.modeClicks===0&&
        (c.local==="none"?beforeLeave.addressEvents===0&&beforeLeave.authEvents===0:
         c.local==="address"?beforeLeave.addressEvents>0&&beforeLeave.authEvents===0:
         beforeLeave.addressEvents===0&&beforeLeave.authEvents===1),
        "Actual clean/explicit intent before departure and no password interaction");
      await depart();
      await page.evaluate(()=>{
        const p=window.proxyCleanAuthAuthority;
        if(location.hash!=="#/"||p.phase!=="initial"||p.reads.length!==1||p.writes.length!==0)
          throw Error("Incorrect hidden simulated authority publication");
        p.current={...p.remote};p.phase="return";
      });
      await returnToSettings();
      let pendingProof=false;
      if(c.held){
        await page.waitForFunction(()=>window.proxyCleanAuthAuthority.release!==null&&
          window.proxyCleanAuthAuthority.reads[1]?.held===true,null,{timeout:30000});
        await frames();
        const pending=await audit(),pendingEditor=await editorState();
        pendingProof=pending.pending&&pending.reads.length===2&&!pending.reads[1].consumed&&
          editorMatches(pendingEditor,localExpected)&&pending.writes.length===0;
        check(pendingProof,"Held raw response must not be classified as accepted or replace explicit draft");
        await page.evaluate(()=>window.proxyCleanAuthAuthority.release());
      }
      await waitRead(2,"return",c.failed?503:200);
      await address.waitFor();await page.waitForTimeout(350);await frames();
      if(c.failed)await page.getByText(readError,{exact:true}).first().waitFor({state:"visible",timeout:5000});
      const afterRead=await audit(),returned=await editorState();
      check(same(afterRead.reads[1].view,viewTag(c.remote))&&afterRead.writes.length===0&&afterRead.saveClicks===0&&
        afterRead.addressEvents===beforeLeave.addressEvents&&afterRead.authEvents===beforeLeave.authEvents&&
        afterRead.passwordInteractions===0&&afterRead.otherInputEvents===0,
        "Exact returned response and no additional edits");
      const acceptedCandidate=!c.failed;
      const expectedEditor=c.failed||c.held?localExpected:c.local==="none"?c.remote:localExpected;
      // Auth-disabled draft hides the username/presence label; accepted
      // configuration itself is verified later by Cancel and fresh Edit.
      const shouldShowExpected=editorMatches(returned,expectedEditor);
      const saveEnabled=await save.isEnabled();
      let clicked=false,noWrite=false,refusalSeen=false;
      if(!c.noSave){
        if(saveEnabled){
          await save.click();clicked=true;
          await page.waitForFunction(()=>{
            const p=window.proxyCleanAuthAuthority;
            const section=[...document.querySelectorAll("section")].find(el=>el.querySelector("header")?.textContent.includes("代理设置"));
            return p.writes[0]?.consumed===true||!section?.querySelector('input[placeholder="http://127.0.0.1:7890"]');
          },null,{timeout:12000});await frames();
          const submitted=await audit();
          if(submitted.writes.length){
            await page.getByText(errorText,{exact:true}).first().waitFor({state:"visible",timeout:5000});
            refusalSeen=true;check(await address.isVisible()&&same(await editorState(),returned),
              "Rejected fake PUT must retain the same editor values and public presence hint");
          }else{
            noWrite=!await address.isVisible();check(noWrite,"No mock dispatch and no closed editor; cannot classify as no-op");
          }
        }else noWrite=true;
      }
      const beforeCancel=await audit();
      check(beforeCancel.denied.length===0&&beforeCancel.fixtureProxyWrites===0&&beforeCancel.fixtureTabWrites===0&&
        beforeCancel.remoteUnchanged&&beforeCancel.passwordInteractions===0&&beforeCancel.otherInputEvents===0&&
        beforeCancel.modeClicks===0&&beforeCancel.unexpectedCardClicks===0&&
        beforeCancel.addressEvents===beforeLeave.addressEvents&&beforeCancel.authEvents===beforeLeave.authEvents&&
        beforeCancel.saveClicks===(clicked?1:0)&&beforeCancel.trustedSaveClicks===(clicked?1:0),
        "Only stipulated user action and zero password actions allowed");
      if(await address.isVisible()){await cancel.click();await address.waitFor({state:"hidden"});}
      // Actual accepted summary and fresh editor, not a mock record. Failed
      // return must still show previous confirmed values. Successful return
      // must show exactly new address/auth/user and real 已设置 presence label
      // when true. No intervening read/receipt can explain it.
      const expectedConfirmed=c.failed?c.initial:c.remote;
      await summaryMatches(expectedConfirmed);await edit.click();await address.waitFor();
      const reopened=await editorState(),reopenedCorrect=editorMatches(reopened,expectedConfirmed);
      check(reopenedCorrect,"Cancel/reopen did not expose the actual current confirmed values and presence boolean");
      await cancel.click();await address.waitFor({state:"hidden"});await frames();
      let failedRecovery=true;
      if(c.failed){
        // Old rejected read is not acceptance. Confirm eventual ordinary
        // active reread after a second full visit can actually adopt authority.
        await depart();
        await page.evaluate(()=>{
          const p=window.proxyCleanAuthAuthority;
          if(location.hash!=="#/"||p.reads.length!==2||p.writes.length!==0)throw Error("Failed-read recovery wrong state");
          p.phase="recovery";
        });
        await returnToSettings();await waitRead(3,"recovery",200);
        await summaryMatches(c.remote);await edit.click();await address.waitFor();
        failedRecovery=editorMatches(await editorState(),c.remote);
        await cancel.click();await address.waitFor({state:"hidden"});
      }
      const final=await audit(),afterFence=[transport.length,popups.length,downloads.length,pickers.length,pageErrors.length,consoleErrors.length,httpErrors.length];
      const safe=afterFence.every((n,i)=>n===fence[i])&&final.denied.length===0&&final.fixtureProxyWrites===0&&final.fixtureTabWrites===0&&
        final.passwordInteractions===0&&final.otherInputEvents===0&&final.modeClicks===0&&final.remoteUnchanged&&
        final.reads.length===(c.failed?3:2)&&final.reads.every(r=>r.consumed)&&
        final.writes.length===beforeCancel.writes.length&&final.writes.length<=1&&
        final.writes.every(w=>w.status===409&&w.noPasswordField&&w.consumed);
      check(safe,"Unexpected actual transport, browser error, password action or mutation invalidates the fixture");
      const accepted=acceptedCandidate&&afterRead.reads[1].status===200&&afterRead.reads[1].consumed&&reopenedCorrect&&safe;
      const expectedSubmission=expectedBody(c.local==="none"?c.remote:localExpected);
      const mock=final.writes[0]??null;
      const correctPut=!!mock&&refusalSeen&&same({mode:mock.mode,address:mock.address,auth:mock.auth,user:mock.user},expectedSubmission);
      const passed=c.failed?reopenedCorrect&&shouldShowExpected&&failedRecovery&&!mock&&final.saveClicks===0:
        c.held?accepted&&pendingProof&&shouldShowExpected&&!mock&&final.saveClicks===0:
        c.witness?accepted&&!mock&&final.saveClicks===0:
        accepted&&shouldShowExpected&&(correctPut||(c.target&&noWrite&&!mock));
      const staleQualified=c.target&&safe&&accepted&&c.local==="none"&&afterRead.addressEvents===0&&afterRead.authEvents===0&&
        returned.auth===false&&returned.address===addressTag(c.initial.address)&&!!mock&&refusalSeen&&
        mock.auth===false&&mock.noPasswordField&&mock.confirmedPresence&&mock.clearingRisk&&
        same({mode:mock.mode,address:mock.address,auth:mock.auth,user:mock.user},expectedBody(c.initial));
      const row={mode:c.id,target:c.target,failedControl:!!c.failed,heldControl:!!c.held,witness:!!c.witness,
        accepted,reopenedCorrect,pendingProof,failedRecovery,returned,expectedEditor:viewTag(expectedEditor),expectedSubmission,
        saveEnabled,clicked,noWrite,mock,refusalSeen,staleQualified,passed,safe,
        reads:final.reads,addressEvents:final.addressEvents,authEvents:final.authEvents,passwordInteractions:final.passwordInteractions,
        saveClicks:final.saveClicks,realOperations:0};
      results.push(row);console.log("SYNTHETIC PROXY CLEAN AUTHORITY",JSON.stringify(row));
    }
    check(results.length===cases.length,"All eight cases required");
    const controlsHealthy=results.filter(r=>!r.target).every(r=>r.passed&&r.safe);
    const boundarySafe=[transport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors].every(x=>x.length===0)&&results.every(r=>r.safe);
    const qualifiedStale=controlsHealthy&&boundarySafe?results.filter(r=>r.staleQualified).map(r=>r.mode):[];
    const summary={passed:boundarySafe&&controlsHealthy&&results.every(r=>r.passed),cases:results.length,
      passedCases:results.filter(r=>r.passed).length,controlsHealthy,boundarySafe,qualifiedStale,results,
      totalMockReads:results.reduce((n,r)=>n+r.reads.length,0),totalConsumed200:results.reduce((n,r)=>n+r.reads.filter(x=>x.status===200&&x.consumed).length,0),
      totalRejectedPuts:results.filter(r=>r.mock).length,passwordInteractions:results.reduce((n,r)=>n+r.passwordInteractions,0),
      actualTransport:transport.length,popups:popups.length,downloads:downloads.length,pickers:pickers.length,
      pageErrors:pageErrors.length,consoleErrors:consoleErrors.length,httpErrors,realOperations:0};
    console.log("PROXY-CLEAN-AUTHORITY-SUMMARY",JSON.stringify(summary));return summary;
  }finally{
    try{await page.evaluate(()=>window.proxyCleanAuthAuthority?.release?.())}catch{}
    await page.unroute("**/*",guard);await page.context().unroute("**/*",guard);
    page.off("popup",onPopup);page.off("download",onDownload);page.off("filechooser",onPicker);
    page.off("pageerror",onPageError);page.off("console",onConsole);page.off("response",onResponse);
  }
}
