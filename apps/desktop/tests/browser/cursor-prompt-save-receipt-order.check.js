// Real cached Settings page and synthetic Cursor prompt receipt ordering.
// No provider/model, real system prompt, or external API interaction.
async (page,{mode="candidate"}={})=>{
  const check=(ok,m)=>{if(!ok)throw Error(m)};
  check(["probe","candidate"].includes(mode),"Bad test mode");
  const start=new URL("/__byok-api__/tests/browser/cursor-prompts.html#/harness/cursor",page.url());
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(start.origin),"Loopback fixture only");
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  // Card title can also appear in the modal, so use its unique edit button
  // and its enclosing section rather than a broad title match.
  const open=page.getByRole("button",{name:"编辑提示词",exact:true});
  const summary=open.locator("xpath=ancestor::section[1]").getByRole("status");
  const dialog=page.getByRole("dialog",{name:"Cursor 模式提示词",exact:true});
  const results=[];
  for(const order of ["active","read-first","write-first"]){
    const url=new URL(start.href);url.searchParams.set("promptReceiptOrder",order);
    await page.goto(url.href);
    await page.waitForFunction(()=>Boolean(window.promptFixture));
    await page.getByRole("link",{name:"系统设置",exact:true}).waitFor();
    await page.evaluate(order=>{
      const original=window.fetch, fixture=window.promptFixture;
      const p=window.receiptRace={captured:[],parsed:[],writes:[],unexpected:[],holdRead:false,releaseRead:null,releaseWrite:null};
      const reply=(snapshot,label)=>{
        const r=Response.json({settings:snapshot,defaults:fixture.defaults,max_document_bytes:65536});
        const base=r.json.bind(r);
        r.json=async()=>{const value=await base();p.parsed.push(label);return value;};
        return r;
      };
      window.fetch=(input,init)=>{
        const url=new URL(input instanceof Request?input.url:input,location.href);
        if(url.pathname!=="/__byok-api__/api/settings/cursor-prompts")return original(input,init);
        const method=init?.method??(input instanceof Request?input.method:"GET");
        if(method==="GET"){
          const snapshot=structuredClone(fixture.settings);
          const held=p.holdRead;
          p.captured.push({held,enabled:snapshot.enabled});
          if(!held)return Promise.resolve(reply(snapshot,"ordinary-read"));
          p.holdRead=false;
          return new Promise(resolve=>{p.releaseRead=()=>{p.releaseRead=null;resolve(reply(snapshot,"resume-read"));}});
        }
        if(method!=="PUT"){p.unexpected.push(method);throw Error("Unexpected mock method");}
        const body=JSON.parse(String(init.body));
        if(body.enabled!==true || body.modes.agent!=="Invented receipt race "+order || p.writes.length){
          p.unexpected.push(body);throw Error("Unexpected synthetic write");
        }
        p.writes.push(body);
        return new Promise(resolve=>{p.releaseWrite=()=>{
          p.releaseWrite=null; fixture.settings=structuredClone(body);
          resolve(reply(fixture.settings,"save"));
        };});
      };
    },order);
    await page.getByRole("link",{name:"系统设置",exact:true}).click();
    await open.click();
    await dialog.waitFor();
    await dialog.getByRole("textbox",{name:"模式提示词内容",exact:true}).fill("Invented receipt race "+order);
    const enabled=dialog.getByRole("switch",{name:"启用提示词自定义注入",exact:true});
    check(await enabled.getAttribute("aria-checked")==="false","Fixture starts inactive");
    await enabled.click();
    await dialog.getByRole("button",{name:"保存",exact:true}).click();
    await page.waitForFunction(()=>typeof window.receiptRace.releaseWrite==="function");
    if(order!=="active"){
      await page.goBack({waitUntil:"commit"});
      await page.waitForURL(u=>u.hash==="#/harness/cursor");
      await dialog.waitFor({state:"hidden"});
      await page.waitForTimeout(700); // real Activity effect teardown, not just route animation
      await page.evaluate(()=>{window.receiptRace.holdRead=true;});
      await page.goForward({waitUntil:"commit"});
      await page.waitForURL(u=>u.hash==="#/settings");
      await page.waitForFunction(()=>typeof window.receiptRace.releaseRead==="function",{},{timeout:5000});
      check(await page.evaluate(()=>window.receiptRace.captured.at(-1)?.held&&window.receiptRace.captured.at(-1)?.enabled===false),"Return read captured old false only");
      if(order==="read-first"){
        await page.evaluate(()=>window.receiptRace.releaseRead());
        await page.waitForFunction(()=>window.receiptRace.parsed.includes("resume-read"));
        await frames();
      }
    }
    await page.evaluate(()=>window.receiptRace.releaseWrite());
    await page.waitForFunction(()=>window.receiptRace.parsed.includes("save"));
    await dialog.waitFor({state:"hidden"});
    await page.getByText("自定义注入已启用",{exact:true}).waitFor();
    if(order==="write-first"){
      if(mode==="candidate"){
        await frames();
        check(await open.isVisible()&&await open.isEnabled(),"A superseded read still locks the confirmed editor");
        await open.click();
        await dialog.waitFor();
        const text=dialog.getByRole("textbox",{name:"模式提示词内容",exact:true});
        check(await text.inputValue()==="Invented receipt race "+order,"Reopening lost the saved text");
        await text.fill("Unsaved edit after receipt");
      }
      await page.evaluate(()=>window.receiptRace.releaseRead());
      await page.waitForFunction(()=>window.receiptRace.parsed.includes("resume-read"));
      await frames();
      if(mode==="candidate"){
        const text=dialog.getByRole("textbox",{name:"模式提示词内容",exact:true});
        check(await text.inputValue()==="Unsaved edit after receipt","A late read replaced the new draft");
        await dialog.getByRole("button",{name:"取消",exact:true}).click();
        await dialog.waitFor({state:"hidden"});
      }
    }
    const displayed=(await summary.innerText()).trim();
    const state=await page.evaluate(()=>({
      stored:window.promptFixture.settings.enabled,
      writes:window.receiptRace.writes.length,
      captured:window.receiptRace.captured,
      parsed:window.receiptRace.parsed,
      unexpected:window.receiptRace.unexpected
    }));
    check(state.stored&&state.writes===1&&!state.unexpected.length,"Expected one fake acknowledged write");
    // A truly new activation after settlement must still accept a newer
    // confirmation from the fixture; the revision guard must not freeze reads.
    await page.evaluate(()=>{window.promptFixture.settings={...window.promptFixture.settings,enabled:false};});
    await page.goBack({waitUntil:"commit"});
    await page.waitForURL(u=>u.hash==="#/harness/cursor");
    await page.waitForTimeout(700);
    await page.goForward({waitUntil:"commit"});
    await page.waitForURL(u=>u.hash==="#/settings");
    await page.waitForFunction(count=>window.receiptRace.parsed.length>count&&window.receiptRace.parsed.at(-1)==="ordinary-read",state.parsed.length);
    await page.getByText("使用默认提示词",{exact:true}).waitFor();
    check(await page.evaluate(()=>window.receiptRace.writes.length===1),"Fresh read must not make a new write");
    results.push({order,displayed,state,freshReadAccepted:true,correct:displayed==="自定义注入已启用"});
  }
  const wrong=results.filter(r=>!r.correct);
  check(results.filter(r=>r.order!=="write-first").every(r=>r.correct),"Ordinary/read-first control regressed");
  if(mode==="candidate")check(wrong.length===0,"Late pre-write refresh overwrote confirmed prompt receipt: "+JSON.stringify(wrong));
  else check(wrong.length===1&&wrong[0].order==="write-first","Baseline must reproduce only the late stale read");
  return {passed:true,mode,results,wrong};
}
