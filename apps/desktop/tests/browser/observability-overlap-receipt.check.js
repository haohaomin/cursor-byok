async page => {
  // No real settings, service or log data. The authenticated demo fixture is
  // entirely local; an actual browser runner must also block network API transport.
  const check = (ok, why) => { if (!ok) throw new Error(why); };
  const origin = new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), "Loopback fixture required");
  const endpoint = "/__byok-api__/api/settings/observability";
  const checkbox = page.getByRole("checkbox", {name:"详细模式",exact:true});
  const toggle = checkbox.locator(".."); // real label click, not a forced native event
  const frames = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const state = () => page.evaluate(() => {
    const f = window.detailOverlapProbe;
    return { stored:f.stored, ui:f.appStore.getSnapshot().detailed, writes:f.writes.map(x=>({...x})),
      reads:f.reads, pending:Object.keys(f.pending).map(Number), responseOrder:f.responseOrder, denied:f.denied };
  });
  const waitWrites = async count => {
    await page.waitForFunction(n => window.detailOverlapProbe.writes.length >= n,count);
    check((await state()).writes.length === count, "Unexpected additional observation write");
  };
  const waitValue = async expected => {
    await page.waitForFunction(x => window.detailOverlapProbe.appStore.getSnapshot().detailed === x, expected);
    await frames();
    check(await checkbox.isChecked() === expected, "Real checkbox differs from published store state");
  };
  async function reset(tag, initial) {
    await page.goto(origin + "/__byok-api__/tests/browser/compaction.html?detailOverlap=" + tag + "#/settings");
    await checkbox.waitFor();
    await page.evaluate(async ({initial,endpoint}) => {
      const { appStore } = await import("/__byok-api__/src/shared/store/appStore.ts");
      const prior = window.fetch;
      const f = window.detailOverlapProbe = {
        appStore, stored: initial, writes: [], pending: {}, responseOrder: [],
        denied: [], reads: 0, nextStatus: 200,
      };
      window.fetch = async (input,init) => {
        const u = new URL(input instanceof Request ? input.url : input, location.href);
        const m = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
        const deny = why => {
          f.denied.push({why,method:m,path:u.pathname});
          return Response.json({message:"Synthetic blocked operation"},{status:400});
        };
        if (u.origin !== location.origin) return deny("external origin");
        if (m === "GET") {
          if (u.pathname === endpoint && !u.search) {
            f.reads++;
            return Response.json({detailed:f.stored});
          }
          return prior(input,init);
        }
        if (u.pathname !== endpoint || u.search || m !== "PUT") return deny("wrong route");
        const body = JSON.parse(String(init?.body));
        if (!body || Object.keys(body).length !== 1 || typeof body.detailed !== "boolean"
            || f.writes.length >= 3) return deny("wrong payload");
        const status = f.nextStatus; f.nextStatus = 200;
        if (status !== 200 && status !== 503) return deny("unexpected synthetic status");
        const index = f.writes.length;
        const detail = body.detailed;
        const write = {index,requested:detail,status,storedBefore:f.stored,storedAfter:null,
          released:false,consumed:false};
        // The synthetic service accepts and applies successful writes now, in
        // request arrival order. Each response is then held independently with
        // the value committed by that request, as a delayed HTTP receipt can be.
        if (status === 200) f.stored = detail;
        write.storedAfter = f.stored;
        f.writes.push(write);
        const reply = status === 200 ? {detailed:detail} : {message:"Synthetic detail save rejected"};
        return new Promise(resolve => {
          f.pending[index] = () => {
            delete f.pending[index];
            write.released=true;
            f.responseOrder.push(index);
            const result=Response.json(reply,{status});
            for (const key of ["json","text"]) {
              const consume=result[key].bind(result);
              result[key]=async()=> {
                const content=await consume();
                write.consumed=true;
                return content;
              };
            }
            resolve(result);
          };
        });
      };
      await appStore.refresh();
    },{initial,endpoint});
    await page.waitForFunction(() => !window.detailOverlapProbe.appStore.getSnapshot().busy);
    await waitValue(initial);
    check(!await checkbox.isDisabled(), "Confirmed initial setting must be editable");
    check((await state()).reads >= 1 && (await state()).writes.length === 0, "Initial read not actually exercised");
  }
  const reply = async index => {
    await page.evaluate(i => {
      const f=window.detailOverlapProbe;
      if (!f.pending[i]) throw new Error("No exact held response");
      f.pending[i]();
    },index);
    await page.waitForFunction(i => window.detailOverlapProbe.writes[i]?.consumed,index);
    await frames();
  };
  const result=[];
  for (const initial of [true,false]) {
    await reset(initial ? "close-then-open" : "open-then-close",initial);
    await toggle.click();
    await waitWrites(1);
    await frames();
    let first = await state();
    check(first.writes[0].requested === !initial && first.stored === !initial
      && first.pending.join(",")==="0", "First fake request did not commit independently of its held receipt");
    check(await checkbox.isChecked() === initial,
      "This fixture expects the existing non-optimistic checkbox until its receipt");
    const disabledDuringFirst = await checkbox.isDisabled();
    // Use the actual pointer on the visible native label. Playwright's
    // locator.click() waits for an enabled label, so it cannot exercise a
    // physical click on a disabled control. No DOM event or forced activation.
    const point=await toggle.boundingBox();
    check(point && point.width>0 && point.height>0,"Visible checkbox label required");
    await page.mouse.click(point.x+point.width/2,point.y+point.height/2);
    await frames();
    await page.waitForTimeout(100);
    const second = await state();
    const overlap = second.writes.length === 2;
    check(second.writes.length === 1 || overlap, "Unexpected write count for second click");
    if (overlap) {
      check(second.writes[1].requested === !initial && second.writes[1].storedAfter === !initial
        && second.pending.join(",") === "0,1" && !disabledDuringFirst,"Second real click did not produce the intended same-value overlap");
    }
    await reply(0);
    await waitValue(!initial);
    const nextIndex = overlap ? 2 : 1;
    check(!await checkbox.isDisabled(), "First settled write must eventually allow the next intended change");
    await toggle.click();
    await waitWrites(nextIndex+1);
    const third = await state();
    check(third.writes[nextIndex].requested === initial && third.stored === initial,
      "Explicit opposite click must apply its own later server value");
    await reply(nextIndex);
    await waitValue(initial);
    if (overlap) await reply(1); // old receipt last, changes neither fake stored value nor request chronology
    const after = await state();
    const visible = await checkbox.isChecked();
    check(after.stored === initial && after.pending.length === 0
      && after.denied.length === 0 && after.writes.every(w=>w.released && w.consumed),"Synthetic acceptance or release audit failed");
    const mismatch = after.ui !== after.stored || visible !== after.stored;
    // A second-enabled-click overlap alone is a defect even if the ordering happens
    // to remain correct; the proposed lock must avoid duplicate reads/writes.
    const passed = disabledDuringFirst && !overlap && !mismatch;
    // A later authoritative read still accepts the stored value, matching #260.
    await page.evaluate(async()=> { await window.detailOverlapProbe.appStore.refresh(); });
    await waitValue(initial);
    result.push({mode:initial?"close-then-open":"open-then-close",disabledDuringFirst,overlap,
      beforeSecondReceipt:third,after,visible,mismatch,wrongPrivacyDirection:after.stored===true&&visible===false,
      refreshed:await state(),passed});
  }

  // Failure must not optimistically alter the checkbox or silently swallow
  // an explicit later retry; it must release the local pending lock.
  await reset("failure-retry",true);
  await page.evaluate(()=>{window.detailOverlapProbe.nextStatus=503;});
  await toggle.click(); await waitWrites(1);
  const failureDisabled=await checkbox.isDisabled();
  await reply(0);
  await page.getByRole("status").filter({hasText:"Synthetic detail save rejected"}).waitFor({state:"visible"});
  await waitValue(true);
  check(!await checkbox.isDisabled() && (await state()).stored === true,
    "A rejected write must leave the old confirmed value and unlock");
  await toggle.click(); await waitWrites(2);
  await reply(1);await waitValue(false);
  const failure = await state();
  check(!await checkbox.isDisabled() && failure.stored===false && failure.denied.length===0
    && failure.writes.map(w=>w.status).join(",")==="503,200", "Explicit retry control failed");
  result.push({mode:"failure-retry",failureDisabled,final:failure,passed:failureDisabled});

  // Route-hidden in-flight control: the owner may resume before the response;
  // a pending lock is still needed even though the cached checkbox remounts.
  await reset("return-while-pending",false);
  await toggle.click(); await waitWrites(1);
  await page.getByRole("link",{name:"数据概览",exact:true}).click();
  await page.waitForURL(url=>url.hash==="#/");
  await checkbox.waitFor({state:"hidden"}); await page.waitForTimeout(650);await frames();
  await page.getByRole("link",{name:"系统设置",exact:true}).click();
  await page.waitForURL(url=>url.hash==="#/settings");
  await checkbox.waitFor();await frames();
  const pendingOnReturn=await checkbox.isDisabled();
  const hiddenBeforeReply=await state();
  check(hiddenBeforeReply.writes.length===1 && hiddenBeforeReply.pending.join(",")==="0",
    "Navigation must not save or release a pending write");
  await reply(0);await waitValue(true);
  const hiddenFinal=await state();
  check(!await checkbox.isDisabled() && hiddenFinal.stored===true && hiddenFinal.denied.length===0 && hiddenFinal.writes.length===1,
    "Cached-route completion must unlock without replay");
  result.push({mode:"return-while-pending",pendingOnReturn,hiddenBeforeReply,hiddenFinal,passed:pendingOnReturn});

  return {passed:result.every(c=>c.passed),cases:result,syntheticOnly:true,actualSettingsWrites:0};
}
