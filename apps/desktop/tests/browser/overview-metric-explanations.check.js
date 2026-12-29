async page => {
  // Run on the built product demo in its default Chinese locale.
  const help = page.getByRole("button", { name: "查看说明", exact: true });
  const tip = page.getByRole("tooltip");
  const indices = [0, 1, 2, 3];
  const ids = new Set();
  const popupIds = [];
  const assert = (ok, reason) => { if (!ok) throw new Error(reason); };
  const readLink = async button => button.evaluate(element => {
    const id = element.getAttribute("aria-describedby");
    const tooltip = id && document.getElementById(id);
    return { id, text: tooltip?.textContent };
  });
  await help.first().waitFor();
  assert(await help.count() === 4, "expected the four distinct metric explanations");
  // Synthetic demo theme bootstrap only; no Settings actions. Measure the
  // computed SVG paint over two actual blank corner pixels while idle.
  const original = new URL(page.url()), idleContrast = [];
  assert(["127.0.0.1","localhost","[::1]"].includes(original.hostname) &&
    original.pathname.endsWith("/product-demo/demo/index.html"), "local product demo required");
  for (const theme of ["default-light","default-dark"]) {
    const url = new URL(original); url.searchParams.set("theme",theme);
    await page.goto(url.href);
    await page.waitForFunction(t=>document.documentElement.dataset.theme===t,theme);
    await page.mouse.move(2,2); await help.first().waitFor();
    assert(await help.count()===4&&await tip.count()===0,"four idle explanation buttons");
    for (const index of indices) {
      const button=help.nth(index); await button.scrollIntoViewIfNeeded();
      await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))});
      const g=await button.locator("svg").boundingBox();
      assert(g&&g.width>=13&&g.height>=13,"actual SVG geometry");
      const images=[];
      for(const [x,y] of [[Math.ceil(g.x),Math.ceil(g.y)],[Math.floor(g.x+g.width)-1,Math.floor(g.y+g.height)-1]])
        images.push((await page.screenshot({clip:{x,y,width:1,height:1},scale:"css"})).toString("base64"));
      const sample=await button.evaluate(async(el,{g,images})=>{
        const svg=el.querySelector("svg"),p=svg?.querySelector("path"),r=svg?.getBoundingClientRect(),b=el.getBoundingClientRect();
        if(!p||svg.querySelectorAll("path").length!==1)throw Error("one real info glyph required");
        const idle=document.activeElement!==el&&!el.matches(":hover")&&!el.disabled&&el.innerText.trim()===""&&
          el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2))&&r.x>=0&&r.y>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&
          scrollX===0&&scrollY===0&&[r.x-g.x,r.y-g.y,r.width-g.width,r.height-g.height].every(v=>Math.abs(v)<.01);
        const ctx=new OffscreenCanvas(1,1).getContext("2d");
        const rgba=v=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=v;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data]};
        const css=getComputedStyle(p),fill=rgba(css.fill);
        let opacity=Number(css.fillOpacity),bg=null,flat=true;
        for(let node=p;node;node=node.parentElement){
          const s=getComputedStyle(node),a=Number(s.opacity);opacity*=a;
          if(s.mixBlendMode!=="normal"||s.filter!=="none"||!Number.isFinite(a)||(node!==el&&a!==1))flat=false;
          if(!bg){const c=rgba(s.backgroundColor);
            if(s.backgroundImage!=="none"||c[3]>0&&c[3]<255)flat=false;
            if(c[3]===255){if(a!==1)flat=false;bg=c.slice(0,3)}}
        }
        if(!bg)throw Error("opaque idle backdrop required");
        const pixels=[];
        for(const image of images){
          const bmp=await createImageBitmap(new Blob([Uint8Array.from(atob(image),ch=>ch.charCodeAt(0))],{type:"image/png"}));
          ctx.clearRect(0,0,1,1);ctx.drawImage(bmp,0,0);bmp.close();pixels.push([...ctx.getImageData(0,0,1,1).data]);
        }
        const alpha=opacity*fill[3]/255,fg=fill.slice(0,3).map((c,i)=>c*alpha+bg[i]*(1-alpha));
        const lum=rgb=>rgb.map(c=>{c/=255;return c<=.04045?c/12.92:((c+.055)/1.055)**2.4}).reduce((s,c,i)=>s+c*[.2126,.7152,.0722][i],0);
        return {actualTheme:document.documentElement.dataset.theme,forced:matchMedia("(forced-colors: active)").matches,
          idle,flat,opacity,fill,bg,pixels,fg,ratio:(Math.max(lum(fg),lum(bg))+.05)/(Math.min(lum(fg),lum(bg))+.05)};
      },{g,images});
      idleContrast.push({theme,index,...sample});
      assert(sample.actualTheme===theme&&!sample.forced&&sample.idle&&sample.flat&&sample.opacity>0&&sample.opacity<=1&&sample.fill[3]>0&&
        sample.pixels.every(p=>p[3]===255&&sample.bg.every((c,i)=>p[i]===c))&&sample.ratio>=3,
        "idle non-text icon contrast: "+JSON.stringify(idleContrast.at(-1)));
    }
  }
  assert(idleContrast.length===8,"eight idle icon measurements");
  // Keep the preexisting focus/pointer assertions and restore its original URL.
  // Forced colors and complete painted-glyph raster are covered separately.
  await page.goto(original.href); await help.first().waitFor();
  assert(await help.count()===4,"four restored explanations");
  for (const i of indices) {
    const button = help.nth(i);
    await button.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await tip.waitFor();
    const link = await readLink(button);
    assert(link.id && link.text === await tip.textContent(), "focused metric has no linked explanation: " + i);
    const popupId = await tip.getAttribute("id");
    assert(popupId && !popupIds.includes(popupId), "the raised explanations share a popup ID");
    popupIds.push(popupId);
    assert(link.text.includes("\n"), "lost the multiline explanation");
    assert(!ids.has(link.id), "reused an ID between metrics");
    ids.add(link.id);
    await page.keyboard.press("Escape");
    await tip.waitFor({ state: "hidden" });
    assert(await button.evaluate(el => document.activeElement === el), "Escape moved focus");
  }
  await help.last().blur();
  await help.first().hover();
  await tip.waitFor();
  assert(await tip.getAttribute("id") === popupIds[0], "first pointer explanation is not current");
  await help.nth(2).hover();
  await tip.waitFor();
  const pointer = await readLink(help.nth(2));
  assert(await tip.getAttribute("id") === popupIds[2], "a previous pointer explanation stayed active");
  assert(ids.has(pointer.id) && pointer.text === await tip.textContent(), "pointer showed the wrong explanation");
  await page.keyboard.press("Escape");
  await tip.waitFor({ state: "hidden" });
  return { passed: true, idleContrast };
}
