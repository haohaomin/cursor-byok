async ({ mode, open, copy, end, day, palette }, assert) => {
  const candidate = mode === "candidate";
  const newest = Math.floor((end - 1) / day) * day;
  const oldest = newest - 364 * day;
  const leap = Date.UTC(2024, 1, 29);
  const zero = leap - day;
  const iso = stamp => new Date(stamp).toISOString().slice(0, 10);
  const display = (lang, stamp, tokens) => {
    const date = new Intl.DateTimeFormat(lang, {year:"numeric",month:"short",day:"numeric",timeZone:"UTC"}).format(stamp);
    const usage = copy[lang].token.replace("{tokens}", new Intl.NumberFormat(lang).format(tokens));
    return date + " UTC · " + usage;
  };
  assert.equal(iso(oldest),"2023-03-04");
  assert.equal(iso(newest),"2024-03-02");

  const result = [];
  for (const [lang, zone] of [["en-US","America/Los_Angeles"], ["zh-CN","Asia/Kathmandu"], ["pt-BR","UTC"], ["ru-RU","UTC"]]) {
    const {page, requests, axSlider, finish} = await open({lang,zone});
    const region = page.getByRole("region",{name:copy[lang].region,exact:true});
    const chart = region.getByRole("img",{name:copy[lang].canvas,exact:true});
    const slider = region.getByRole("slider");
    await chart.waitFor({state:"visible"});
    await chart.locator("canvas").first().waitFor({state:"visible"});
    await chart.scrollIntoViewIfNeeded();
    await page.waitForFunction(name=>{
      const wrapper=[...document.querySelectorAll('[role="img"]')].find(el=>el.getAttribute("aria-label")===name);
      const surface=wrapper?.querySelector("canvas");
      return surface&&surface.width>250&&surface.height>28;
    },copy[lang].canvas);
    const colorProbe = async stamp => {
      const firstWeekday = (new Date(oldest).getUTCDay()+6)%7;
      const index = firstWeekday + Math.round((stamp-oldest)/day);
      const columns = Math.floor((firstWeekday+364)/7)+1;
      const box = await chart.boundingBox();
      assert(box && box.width>280 && box.height>28);
      const w = (Math.floor(box.width)-(columns-1)*3)/columns;
      const h = w/.9;
      const x = Math.floor(index/7)*(w+3);
      const y = index%7*(h+3);
      await page.mouse.move(1,1);
      const tooltip = page.getByRole("tooltip");
      await tooltip.waitFor({state:"hidden"});
      await page.mouse.move(box.x+x+w/2,box.y+y+h/2);
      await tooltip.getByText(iso(stamp)+" UTC",{exact:true}).waitFor({state:"visible"});
      const pixel = await chart.locator("canvas").first().evaluate((canvas,{x,y})=>{
        const r=canvas.getBoundingClientRect();
        return [...canvas.getContext("2d").getImageData(Math.floor(x*canvas.width/r.width),Math.floor(y*canvas.height/r.height),1,1).data];
      },{x:x+w/2,y:y+h/2});
      assert(pixel[3]>0,"Sampled zrender cell is unpainted");
      return {stamp:iso(stamp),pixel,box:[box.width,box.height],cell:{x,y,w,h},tooltip:await tooltip.textContent()};
    };
    const oldDate610=await colorProbe(leap), oldDate0=await colorProbe(zero);
    assert(oldDate610.tooltip.includes(copy[lang].token.replace("{tokens}",new Intl.NumberFormat(lang).format(610))));
    assert(oldDate0.tooltip.includes(copy[lang].token.replace("{tokens}",new Intl.NumberFormat(lang).format(0))));
    assert.notDeepEqual(oldDate610.pixel,oldDate0.pixel);
    assert.equal(await chart.evaluate(el=>el.tabIndex),-1);
    const stable=await requests();
    assert.deepEqual([stable.annual.length,stable.main.length,stable.global],[2,2,1]);
    assert(stable.annual.every(r=>r.end===end&&r.start===oldest&&r.bucket===day&&r.models===null));
    assert(stable.main.some(r=>r.end===end&&r.bucket===null));
    const focusable = await region.evaluate(node=>[...node.querySelectorAll("button,input,a[href],[tabindex]")].filter(el=>!el.disabled&&el.tabIndex>=0).map(el=>[el.tagName,el.getAttribute("type")]));
    const monthLabels=await region.locator('div[aria-hidden="true"] span').allTextContents();
    assert(monthLabels.length>0);
    const resize = async () => {
      // Keep the exclusive midnight fixed for the requests above, then resume wall
      // time so the real zrender Date-based resize animation can actually settle.
      await page.clock.setSystemTime(new Date(end));
      const chartBefore = await chart.boundingBox();
      await page.setViewportSize({width:850,height:900});
      await page.waitForFunction(({name,old})=>{
        const wrapper=[...document.querySelectorAll('[role="img"]')].find(el=>el.getAttribute("aria-label")===name);
        return wrapper&&Math.abs(wrapper.getBoundingClientRect().width-old)>10;
      },{name:copy[lang].canvas,old:chartBefore.width});
      // Measure the settled cells rather than the in-flight 180 ms chart animation.
      await page.waitForTimeout(200);
    };
    const evidence = {lang,zone,hover:[oldDate610,oldDate0],monthLabels,requests:stable,focusable};
    if(!candidate){
      assert.equal(await slider.count(),0);
      assert.deepEqual(focusable,[]);
      await resize();
      evidence.narrowHover=await colorProbe(leap);
      evidence.problem="Mouse intact but there is no keyboard stop exposing any daily value";
    }else{
      assert.deepEqual(focusable,[["INPUT","range"]]);
      assert.equal(await slider.count(),1);
      assert.equal(await slider.getAttribute("min"),"0");
      assert.equal(await slider.getAttribute("max"),"364");
      assert.equal(await slider.getAttribute("step"),"1");
      const focused = () => slider.evaluate(el=>el===document.activeElement);
      let backendNode;
      const read = async (stamp,tokens,index,label) => {
        const expected=display(lang,stamp,tokens);
        assert.equal(await slider.inputValue(),String(index));
        assert.equal(await slider.getAttribute("aria-valuetext"),expected);
        assert(await region.getByText(expected,{exact:true}).isVisible(),"The accessible value must have equivalent visible content");
        const role=await axSlider();
        assert.equal(role.role,"slider");assert.equal(role.name,copy[lang].slider);
        assert.equal(role.description,expected,"The actual Chromium accessibility tree must expose date and usage");
        assert(role.nativeValueText===expected || String(role.nativeValueText)===String(index));
        assert(Number.isSafeInteger(role.backendNode) && role.backendNode>0);
        backendNode??=role.backendNode;
        assert.equal(role.backendNode,backendNode,"Keyboard reading must stay on the same focused AX control");
        assert.equal(role.focused,label!=="initial confirmed final date");
        assert.equal(role.focused,await focused());
        return {label,stamp:iso(stamp),tokens,accessibleReadout:role.description,nativeValueText:role.nativeValueText,backendNode,focused:role.focused};
      };
      const days = [await read(newest,0,364,"initial confirmed final date")];
      for(let i=0;i<55&&!await focused();i++)await page.keyboard.press("Tab");
      assert(await focused(),"The range was not reachable by real Tab navigation");
      await page.keyboard.press("Home");
      days.push(await read(oldest,palette.first,0,"Home: first actual day"));
      await page.keyboard.press("End");
      days.push(await read(newest,0,364,"End: last actual day"));
      await page.keyboard.press("ArrowLeft");
      days.push(await read(newest-day,palette.previous,363,"Arrow: previous available day"));
      await page.keyboard.press("ArrowLeft");
      days.push(await read(leap,610,362,"Leap day"));
      await page.keyboard.press("ArrowLeft");
      days.push(await read(zero,0,361,"Confirmed zero, not missing"));
      await page.keyboard.press("ArrowRight");
      days.push(await read(leap,610,362,"Forward arrow"));
      await page.keyboard.press("Escape");
      assert(await focused(),"Escape should not trap or remove the native control focus");
      days.push(await read(leap,610,362,"Escape neither changes date nor navigates"));

      const marker = region.locator('span[aria-hidden="true"][style*="left:"]');
      assert.equal(await marker.count(),1);
      await resize();
      days.push(await read(leap,610,362,"Resizing keeps the selected date, same value and native focus"));
      const hoverThroughMarker=await colorProbe(leap);
      assert(hoverThroughMarker.tooltip.includes(copy[lang].token.replace("{tokens}",new Intl.NumberFormat(lang).format(610))));
      const markBox=await marker.boundingBox(), narrowChart=await chart.boundingBox();
      const want=hoverThroughMarker.cell;
      assert(markBox && narrowChart && Math.abs(markBox.x-narrowChart.x-want.x)<.06 && Math.abs(markBox.y-narrowChart.y-want.y)<.06);
      assert(Math.abs(markBox.width-want.w)<.06&&Math.abs(markBox.height-want.h)<.06,
        "Marker must match the resized UTC cell");
      assert(markBox.x>=narrowChart.x&&markBox.y>=narrowChart.y&&
        markBox.x+markBox.width<=narrowChart.x+narrowChart.width+.06&&
        markBox.y+markBox.height<=narrowChart.y+narrowChart.height+.06,
        "Marker must stay within the chart's existing clip");
      assert.equal(await marker.evaluate(el=>getComputedStyle(el).pointerEvents),"none");
      assert(await focused(),"Passive pointer reads must not steal focus");
      await page.keyboard.press("Shift+Tab");
      assert(!await focused(),"Shift+Tab must leave normally");
      await page.keyboard.press("Tab");
      assert(await focused(),"Re-entering by Tab must reach the same control");
      days.push(await read(leap,610,362,"Tab re-entry retains viewed day"));
      await page.keyboard.press("Tab"); assert(!await focused(),"Tab must leave the only chart control");
      assert.equal(await region.locator('[aria-live], [role="status"]').count(),0,"Ready view must not add a second date live announcement");
      evidence.days=days; evidence.narrowHover=hoverThroughMarker;
    }
    assert.deepEqual(await requests(),stable,"Reading calendar dates or resizing sent a new overview query");
    result.push({...evidence,unchangedQueries:true, boundary:await finish()});
  }

  const f=await open({lang:"en-US",zone:"America/Los_Angeles",incomplete:true});
  const region=f.page.getByRole("region",{name:copy["en-US"].region,exact:true});
  await region.getByRole("status").waitFor({state:"visible"});
  assert.equal(await region.getByRole("slider").count(),0);
  assert.equal(await region.getByRole("img").count(),0);
  const before=await f.requests();
  assert(before.annual.length>=1,"The test must be holding the real annual read");
  f.releaseIncomplete();
  const note=region.getByRole("alert");
  await note.waitFor({state:"visible"});
  assert.equal(await note.innerText(),copy["en-US"].incomplete);
  assert.equal(await region.getByRole("slider").count(),0);
  assert.equal(await region.getByRole("img").count(),0);
  assert.deepEqual(await f.requests(),before,"Missing UTC bucket must not turn into a new query or fake dates");
  return {passed:true,mode,result,incomplete:{loadingHasNoChartOrControl:true,missingDayRejected:true,note:await note.innerText(),
    requests:before,boundary:await f.finish()}};
}
