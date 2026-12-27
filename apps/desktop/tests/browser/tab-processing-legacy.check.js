async page => {
  const check=(ok,m)=>{if(!ok)throw Error(m)};
  const origin=new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Loopback only");
  const endpoint="/__byok-api__/api/settings/tab";
  const previousAddress="https://previous-tab.invalid";
  const card=page.getByText("TAB 设置",{exact:true}).locator("xpath=ancestor::section[1]");
  const field=card.getByRole("textbox",{name:"TAB 服务地址",exact:true});
  const edit=card.getByRole("button",{name:"编辑",exact:true});
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const results=[];
  async function setup(mode){
    const address="https://fixture-tab.invalid/"+mode;
    await page.goto(origin+"/__byok-api__/tests/browser/connection-settings.html?legacyTabProbe="+mode+"#/harness/cursor");
    await page.waitForFunction(()=>Boolean(window.connectionSettingsFixture));
    await page.getByRole("link",{name:"系统设置",exact:true}).waitFor();
    await page.evaluate(({endpoint,address})=>{
      const previous=window.fetch;
      const audit=window.legacyTabProbe={events:[],denied:[],reads:0};
      window.fetch=async(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href);
        const m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        const deny=()=>{
          audit.denied.push([m,u.pathname]);
          return Response.json({message:"Synthetic blocked operation"},{status:400});
        };
        if(u.origin!==location.origin)return deny();
        if(m==="GET"){
          if(u.pathname===endpoint) audit.reads++;
          const r=await previous(input,init);
          if(u.pathname==="/__byok-api__/api/settings/commit"&&r.ok)
            return Response.json({...await r.json(),prompt_locale:"zh-CN"});
          return r;
        }
        if(m!=="PUT"||u.pathname!==endpoint||u.search)return deny();
        let body;
        try{body=JSON.parse(String(init?.body));}catch{return deny();}
        if(Object.keys(body??{}).sort().join("|")!=="address|mode"||
          body.mode!=="custom"||body.address!==address||
          window.connectionSettingsFixture.tab.length!==0)return deny();
        // Original connection-settings fixture holds this exact inert PUT.
        return previous(input,init);
      };
    },{endpoint,address});
    await page.getByRole("link",{name:"系统设置",exact:true}).click();
    await page.waitForURL(u=>u.hash==="#/settings");
    await edit.locator("xpath=self::button[not(@disabled)]").waitFor();
    await edit.click();await field.waitFor();
    check(await field.evaluate((el,x)=>el.value===x,previousAddress),"Confirmed fake address expected");
    await field.fill(address);await field.focus();
    await field.evaluate(el=>{
      document.addEventListener("keydown",event=>{
        if(event.target!==el)return;
        const w={key:event.key,keyCode:event.keyCode,isTrusted:event.isTrusted,
          isComposing:event.isComposing,shiftKey:event.shiftKey,prevented:null};
        window.legacyTabProbe.events.push(w);
        setTimeout(()=>{w.prevented=event.defaultPrevented;},0);
      },true);
    });
    return address;
  }
  const state=()=>page.evaluate(()=>{
    const f=window.connectionSettingsFixture,p=window.legacyTabProbe;
    return {writes:f.tab.map(x=>x.body),proxyWrites:f.proxy.length,events:p.events.slice(),reads:p.reads,denied:p.denied.slice()};
  });
  async function observeWitness(){
    await frames();
    try {
      await page.waitForFunction(()=>window.legacyTabProbe.events.at(-1)?.prevented!==null &&
        window.legacyTabProbe.events.length>0,undefined,{timeout:2000});
    } catch { return null; }
    return (await state()).events.at(-1);
  }
  async function cdpLegacy(key){
    const cdp=await page.context().newCDPSession(page);
    try{
      const detail={key,code:key,windowsVirtualKeyCode:229,nativeVirtualKeyCode:229};
      await cdp.send("Input.dispatchKeyEvent",{type:"rawKeyDown",...detail});
      await cdp.send("Input.dispatchKeyEvent",{type:"keyUp",...detail});
      return await observeWitness();
    }catch(cause){return {deliveryError:String(cause)};}
    finally{await cdp.detach();}
  }
  const exactLegacy=(w,key)=>w?.key===key&&w.keyCode===229&&w.isTrusted===true&&w.isComposing===false;
  async function acknowledge(address){
    await page.waitForFunction(()=>window.connectionSettingsFixture.tab.length===1);
    const s=await state();
    check(s.writes.length===1&&s.writes[0].mode==="custom"&&s.writes[0].address===address,
      "Only the exact inert address may be accepted");
    await page.evaluate(()=>window.connectionSettingsFixture.tab[0].respond(true));
    await field.waitFor({state:"hidden"});
    await card.getByText(address,{exact:true}).waitFor();
  }
  // Literal key=Tab: capability/control only, NEVER infer Enter defect from it.
  await setup("keyboard-tab-capability");
  const tabWitness=await cdpLegacy("Tab");
  const tabState=await state();
  check(tabState.writes.length===0&&tabState.proxyWrites===0&&tabState.denied.length===0,
    "Literal Tab must not save settings");
  results.push({mode:"literal-keyboard-tab-capability",exactWitness:exactLegacy(tabWitness,"Tab"),
    witness:tabWitness,saved:false,audit:tabState});

  const legacyAddress=await setup("legacy-enter");
  const enterWitness=await cdpLegacy("Enter");
  await page.waitForTimeout(100);await frames();
  const legacyState=await state();
  check(legacyState.proxyWrites===0&&legacyState.denied.length===0,"Unexpected op");
  const enterExact=exactLegacy(enterWitness,"Enter");
  const premature=legacyState.writes.length===1;
  let confirmedPremature=false,retained=false;
  if(premature){
    await acknowledge(legacyAddress);
    confirmedPremature=true; // synthetic receipt, not real service
  }else{
    check(legacyState.writes.length===0,"Duplicate fake save");
    retained=await field.isVisible() && await field.isEnabled() &&
      await field.evaluate((el,x)=>el.value===x,legacyAddress);
  }
  results.push({mode:"legacy-enter",exactWitness:enterExact,witness:enterWitness,
    premature,confirmedPremature,retained,audit:legacyState,
    passed:enterExact&&!premature&&retained&&!enterWitness.prevented});

  const ordinaryAddress=await setup("ordinary-enter");
  await field.press("Enter");
  const ordinary=await observeWitness();
  check(ordinary?.key==="Enter"&&ordinary.keyCode===13&&ordinary.isTrusted&&!ordinary.isComposing,
    "Ordinary trusted key control not delivered");
  await acknowledge(ordinaryAddress);
  const ordinaryState=await state();
  check(ordinaryState.writes.length===1&&ordinaryState.proxyWrites===0&&ordinaryState.denied.length===0,
    "Exactly one explicit ordinary synthetic submission");
  results.push({mode:"ordinary-enter",witness:ordinary,confirmed:true,audit:ordinaryState,passed:true});
  return {passed:enterExact&&results[1].passed&&results[2].passed,
    inconclusive:!enterExact,legacyTabSupported:exactLegacy(tabWitness,"Tab"),
    results,syntheticOnly:true,actualProviderCalls:0,realSettingsWrites:0};
}
