async (page, {origin,base,mode}, assert) => {
  const sizes = {wide:[600,240],portrait:[240,600]};
  const visibleName = "Conversation images";
  const readCommon = (section,anchor) => {
    const stage = anchor.parentElement, cs = getComputedStyle(stage), rect = stage.getBoundingClientRect();
    const bounds = node => {
      const r = node.getBoundingClientRect();
      return [r.x,r.y,r.width,r.height];
    };
    const clip = [cs.borderTopWidth,cs.borderRightWidth,cs.borderBottomWidth,cs.borderLeftWidth].map(parseFloat);
    return {
      stage:bounds(stage), inner:[rect.left+clip[3],rect.top+clip[0],rect.width-clip[1]-clip[3],rect.height-clip[0]-clip[2]],
      clip, overflow:[cs.overflowX,cs.overflowY], radius:cs.borderRadius, stageTabIndex:stage.tabIndex, region:section.getAttribute("aria-label"),
      controls:[...section.querySelectorAll("button, a[download], span[aria-live]")].map(node=>({name:node.textContent.trim(),type:node.localName,
        disabled:node instanceof HTMLButtonElement ? node.disabled : null, bounds:bounds(node)})),
    };
  };
  function assertCommon(common,viewport,variant) {
    assert.deepEqual(common.clip,[1,1,1,1]); assert.deepEqual(common.overflow,["hidden","hidden"]);
    assert.equal(common.radius,"6px"); assert.equal(common.stageTabIndex,0); assert.equal(common.region,visibleName);
    assert(Math.abs(common.stage[3] - viewport.height * .62) < .06);
    assert.deepEqual(common.controls.map(x=>[x.type,x.disabled]),[
      ["button",true],["span",null],["button",true],...(variant === "broken" ? [["button",false]] : []),["a",null]
    ]);
    if (variant === "broken") assert.equal(common.controls[3].name,"Retry");
    assert.equal(common.controls[1].name,"1 / 1");
    assert(common.controls.every(x => x.name && x.bounds[2] > 0 && x.bounds[3] > 0));
  }
  const results = [];
  for (const viewport of [{width:420,height:640},{width:900,height:690}]) {
    await page.setViewportSize(viewport);
    for (const variant of ["wide","portrait","broken"]) {
      const url = origin + base + "/?fixture=" + variant + "-" + viewport.width + "#/calls/fixture-r53-" + variant + "-" + viewport.width;
      const response = await page.goto(url);
      if (response) assert.equal(response.status(), 200);
      await page.getByRole("heading",{name:"Synthetic R53 image"}).waitFor();
      const tab=page.getByRole("tab",{name:visibleName,exact:true});
      await tab.click(); // only a presentational tab, never gallery/operational controls
      assert.equal(await tab.getAttribute("aria-selected"),"true");
      const section = page.getByRole("region",{name:visibleName,exact:true});
      await section.waitFor();
      const anchor = variant === "broken" ? section.getByRole("alert") : section.getByRole("img",{name:visibleName,exact:true});
      await anchor.waitFor();
      if (variant !== "broken") await anchor.evaluate(img=>img.decode());
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await anchor.scrollIntoViewIfNeeded();
      const geometry = await anchor.evaluate((node,common) => {
        const read = (0,eval)("(" + common + ")");
        const out = read(node.closest("section"),node);
        const r=node.getBoundingClientRect();
        return {...out,box:[r.x,r.y,r.width,r.height],fit:getComputedStyle(node).objectFit,
          natural:node instanceof HTMLImageElement ? [node.naturalWidth,node.naturalHeight] : null,
          text:node instanceof HTMLImageElement ? node.alt : node.textContent?.trim()};
      }, readCommon.toString());
      assertCommon(geometry,viewport,variant);
      assert.equal(page.url(),url);
      if (variant === "broken") {
        assert.equal(await section.locator("img").count(),0);
        assert.equal(geometry.text,"Conversation images · Source unavailable");
        const [,innerY,,innerH] = geometry.inner;
        assert(Math.abs(geometry.box[1]+geometry.box[3]/2-innerY-innerH/2) < .03);
        results.push({variant,viewport,geometry,brokenPreserved:true});
        continue;
      }
      assert.deepEqual(geometry.natural,sizes[variant]); assert.equal(geometry.fit,"contain"); assert.equal(geometry.text,visibleName);
      const [x,y,w,h] = geometry.box, [ix,iy,iw,ih] = geometry.inner;
      const overflow = y+h-(iy+ih);
      assert(Math.abs(x-ix) < .03 && Math.abs(y-iy) < .03 && Math.abs(w-iw) < .03);
      assert(Math.abs(overflow-(mode === "baseline" ? 2 : 0)) < .03,"image height not at expected content boundary");
      assert(y > 0 && y+h+2 < viewport.height,"fixture clip test must be on screen");
      const galleryPng = (await page.screenshot({animations:"disabled",scale:"css"})).toString("base64");
      await anchor.evaluate(async img => {
        const r=img.getBoundingClientRect(), ref=document.createElement("img");
        ref.id="r53-unclipped-reference";ref.alt="";
        // Reuse decoded bytes already intercepted above without making a second request.
        const svgCanvas = document.createElement("canvas");
        svgCanvas.width=img.naturalWidth;svgCanvas.height=img.naturalHeight;
        svgCanvas.getContext("2d").drawImage(img,0,0);
        ref.src=svgCanvas.toDataURL("image/png");
        ref.style.cssText="position:fixed;z-index:9999;pointer-events:none;max-width:none;max-height:none;"
          + "left:"+r.left+"px;top:"+r.top+"px;width:"+r.width+"px;height:"+r.height+"px;object-fit:contain";
        await ref.decode();document.body.appendChild(ref);
        const same=ref.getBoundingClientRect();
        if([r.x-same.x,r.y-same.y,r.width-same.width,r.height-same.height].some(d=>Math.abs(d)>.02)) throw Error("unclipped reference box changed");
      });
      const referencePng = (await page.screenshot({animations:"disabled",scale:"css"})).toString("base64");
      await page.locator("#r53-unclipped-reference").evaluate(ref=>ref.remove());
      const pixels = await page.evaluate(async ({before,after,g}) => {
        const [x,y,w,h]=g.box, [sx,sy,sw,sh]=g.stage;
        const cx=Math.round(x+w/2),cy=Math.round(y+h/2);
        const [blue,orange,magenta]=[[32,144,213],[222,96,32],[239,63,190]];
        const match=(rgba,c)=>c.every((n,i)=>Math.abs(n-rgba[i])<=3);
        async function scan(encoded) {
          const shot=new Image();shot.src="data:image/png;base64,"+encoded;await shot.decode();
          const canvas=document.createElement("canvas");canvas.width=shot.width;canvas.height=shot.height;
          const ctx=canvas.getContext("2d");ctx.drawImage(shot,0,0);
          const { data } = ctx.getImageData(0,0,canvas.width,canvas.height);
          const rgb=(x,y)=>data.subarray((y*canvas.width+x)*4,(y*canvas.width+x)*4+3);
          const patterned=(x,y)=>[blue,orange,magenta].some(c=>match(rgb(x,y),c));
          const rows=[],cols=[],terminal=[];
          for(let x=Math.floor(sx);x<Math.ceil(sx+sw);x++) if(patterned(x,cy)) cols.push(x);
          for(let y=Math.floor(sy)-1;y<Math.ceil(sy+sh)+3;y++){
            if(patterned(cx,y)) rows.push(y);
            const [r,gg,b]=rgb(cx,y);
            if(r>130&&gg<130&&b>140&&b>r*.65) terminal.push(y);
          }
          return {painted:[cols.length,rows.length],terminal};
        }
        return {gallery:await scan(before),unclipped:await scan(after)};
      },{before:galleryPng,after:referencePng,g:geometry});
      const expected = geometry.natural.map(n=>n*Math.min(w/geometry.natural[0],h/geometry.natural[1]));
      assert(pixels.gallery.painted.every((n,i)=>Math.abs(n-expected[i])<=5),"painted aspect ratio unexpectedly differs from contain");
      assert(pixels.unclipped.terminal.length>=2,"reference must have the unmistakable terminal stripe");
      if (variant === "portrait" && mode === "baseline") assert(pixels.gallery.terminal.length < pixels.unclipped.terminal.length);
      else assert.deepEqual(pixels.gallery.terminal,pixels.unclipped.terminal,"the actual image loses painted bottom pixels");
      results.push({variant,viewport,geometry,overflow,expected,pixels});
    }
  }
  return results;
}
