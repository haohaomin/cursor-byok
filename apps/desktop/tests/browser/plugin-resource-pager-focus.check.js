async page => {
  const check=(ok,msg)=>{if(!ok)throw Error(msg)};
  const entry=new URL("/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN#/plugins",page.url());
  check(["localhost","127.0.0.1","[::1]"].includes(entry.hostname),"Loopback fixture required");
  const frames=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  await page.goto(entry.href);
  const open=page.getByRole("button",{name:"账号管理",exact:true});
  await open.waitFor();
  await page.evaluate(async()=>{
    const fake=window.managerFixture, group=fake.plugin.resources[0], prior=window.fetch;
    const audit=window.fixturePagerAudit={writes:[],reads:[],events:[]};
    window.fetch=(input,init)=>{
      const url=new URL(input instanceof Request?input.url:input,location.href);
      const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(method!=="GET"||url.origin!==location.origin){audit.writes.push([method,url.pathname]);throw Error("Fixture rejects all nonread/external actions")}
      audit.reads.push(url.pathname);return prior(input,init);
    };
    group.canRefresh=false;group.add=[];group.actions=[];group.selection=null;
    const model=group.resources[0];
    // Retain only in-memory invented plugin resource descriptors and no credentials.
    const items=Array.from({length:25},(_,i)=>({...model,id:`pager-fixture-${i+1}`,displayName:`Fixture resource ${String(i+1).padStart(2,"0")}`,metrics:[],createdAtMs:0,automations:{}}));
    window.fixturePagerItems=items;group.resources=[...items];
    const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"); await appStore.refreshPlugins();
  });
  await open.click();
  const manager=page.getByRole("dialog",{name:"Account refresh fixture 账号管理",exact:true});
  const group=manager.getByRole("group",{name:"测试账号",exact:true});
  const prev=group.getByRole("button",{name:"上一页",exact:true});
  const next=group.getByRole("button",{name:"下一页",exact:true});
  const search=group.getByRole("textbox",{name:"搜索资源",exact:true});
  const indicator=(p,n=3)=>group.getByText(`第 ${p} / ${n} 页`,{exact:true});
  const snapshot=()=>page.evaluate(()=>{
    const el=document.activeElement;
    return {tag:el?.tagName??null,text:el?.textContent?.trim().slice(0,100)??null,aria:el?.getAttribute("aria-label")??null,
      role:el?.getAttribute("role")??null,inside:!!el?.closest("[role=dialog]"),footer:!!el?.closest("footer")};
  });
  const seen=[];
  const assertPage=async(p,n=3,count=25)=>{
    await indicator(p,n).waitFor();
    const actual=await group.getByText(/^Fixture resource \d\d$/).allTextContents();
    const exp=Array.from({length:Math.min(10,count-(p-1)*10)},(_,i)=>`Fixture resource ${String((p-1)*10+i+1).padStart(2,"0")}`);
    check(JSON.stringify(actual)===JSON.stringify(exp),"Incorrect visible page rows: "+JSON.stringify({p,n,actual,exp}));
  };
  const focused=el=>el.evaluate(node=>node===document.activeElement);
  async function key(button,key,p,tag,boundary){
    await button.focus();check(await focused(button),"Keyboard starts on a real pager button");
    await page.keyboard.press(key);await assertPage(p);await frames();
    const marker=indicator(p), disabled=await button.isDisabled(), focus=await snapshot();
    const at=await focused(boundary?marker:button);
    let continued=true, follow=null;
    if(boundary){
      await page.keyboard.press("Tab");await frames();follow=await snapshot();
      continued=p===1?await focused(next):follow.inside&&follow.footer;
    }
    seen.push({tag,p,disabled,focus,follow,passed:disabled===boundary&&at&&continued});
  }
  await assertPage(1);
  await key(next,"Enter",2,"next-interior",false);
  await key(next,"Space",3,"next-last",true);
  await key(prev,"Enter",2,"prev-interior",false);
  await key(prev,"Space",1,"prev-first",true);
  // Pointer activation must not explicitly place focus on the page indicator.
  await next.click();await assertPage(2);
  await next.click();await assertPage(3);await frames();
  const awayFromLast=!(await focused(indicator(3)));
  await prev.click();await assertPage(2);
  await prev.click();await assertPage(1);await frames();
  seen.push({tag:"pointer-boundaries",passed:awayFromLast&&!(await focused(indicator(1)))});
  // Shrink then grow via an invented GET snapshot; #152 controls remain intact.
  await next.click();await assertPage(2);await next.click();await assertPage(3);
  const resize=async count=>page.evaluate(async n=>{
    window.managerFixture.plugin.resources[0].resources=window.fixturePagerItems.slice(0,n);
    const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");await appStore.refreshPlugins();
  },count);
  await resize(15);await assertPage(2,2,15);
  await prev.click();await assertPage(1,2,15);
  await resize(25);await assertPage(1);
  seen.push({tag:"shrink-and-grow",passed:true});
  await search.fill("Fixture resource 11");
  await group.getByText("Fixture resource 11",{exact:true}).waitFor();
  check(await group.getByText(/^Fixture resource \d\d$/).count()===1&&await next.count()===0,"Filter should reduce the list and pager");
  await search.fill("");await assertPage(1);
  seen.push({tag:"filter-clear",passed:await focused(search)});
  const audit=await page.evaluate(()=>({writes:window.fixturePagerAudit.writes,refreshes:window.managerFixture.events.filter(e=>e.startsWith("refresh:")),reads:window.fixturePagerAudit.reads.length}));
  return {passed:seen.every(r=>r.passed)&&audit.writes.length===0&&audit.refreshes.length===0,seen,audit};
}
