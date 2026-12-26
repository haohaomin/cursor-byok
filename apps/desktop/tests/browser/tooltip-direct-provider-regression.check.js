// A direct, non-TooltipTrigger rich consumer must retain the shared provider's
// hover-to-popup grace, scrolling, keyboard dismissal and persistent description.
async page => {
  const check=(ok,message)=>{if(!ok)throw new Error(message);};
  const url=new URL(page.url());
  check(["127.0.0.1","localhost","[::1]"].includes(url.hostname)&&url.pathname.endsWith("/product-demo/demo/index.html"),"Open local built demo first");
  await page.setViewportSize({width:960,height:230});
  url.search="?locale=en-US&theme=default-dark";url.hash="/";await page.goto(url.href);await page.reload();
  const region=page.getByRole("region",{name:"Call statistics",exact:true});
  const card=region.locator("article").filter({hasText:"Estimated value"});
  const info=card.getByRole("button",{name:"View instructions",exact:true});
  const tip=page.getByRole("tooltip").filter({hasText:"Estimated using global and model-level token prices."});
  await info.waitFor();await info.scrollIntoViewIfNeeded();await info.hover();await tip.waitFor();
  const dims=await tip.evaluate(el=>({height:el.clientHeight,scrollHeight:el.scrollHeight,top:el.scrollTop,visible:getComputedStyle(el).visibility}));
  check(dims.height>25&&dims.scrollHeight>dims.height+8&&dims.top===0&&dims.visible==="visible","Expected real tall, scrollable current rich tooltip: "+JSON.stringify(dims));
  const box=await tip.boundingBox();
  const inside={x:box.x+box.width/2,y:box.y+Math.min(box.height/2,40)};
  check(await page.evaluate(p=>!!document.elementFromPoint(p.x,p.y)?.closest('[role="tooltip"]'),inside),"Expected an actual hit inside rich body portal");
  await page.mouse.move(1,1);await page.mouse.move(inside.x,inside.y);await page.waitForTimeout(240);
  check(await tip.isVisible(),"Leaving direct rich trigger and entering popup lost the 150ms hover grace");
  await page.mouse.wheel(0,100);
  const tipHandle=await tip.elementHandle();await page.waitForFunction(el=>el.scrollTop>0,tipHandle);
  const scrolled=await tipHandle.evaluate(el=>el.scrollTop);
  await page.mouse.move(1,1);await tip.waitFor({state:"hidden"});
  const previous=region.locator("article").nth(2).locator("button").last();
  await previous.focus();await page.keyboard.press("Tab");
  check(await info.evaluate(el=>el===document.activeElement&&el.matches(":focus-visible")),"Trusted Tab did not reach actual cost info button");
  await tip.waitFor();
  const description=await info.getAttribute("aria-describedby");
  check(await info.evaluate((el,id)=>!!document.getElementById(id)?.textContent,description??""),"Direct consumer lost its persistent accessible description");
  await page.keyboard.press("Escape");await tip.waitFor({state:"hidden"});
  check(await info.evaluate((el,id)=>el===document.activeElement&&!!document.getElementById(id),description),"Escape changed focus or removed direct rich description");
  // A previous rich trigger can get a late pointerleave after another icon
  // already owns the visible hint via keyboard focus.
  await page.setViewportSize({width:1280,height:780});
  const first=region.locator("article").first().getByRole("button",{name:"View instructions",exact:true});
  await previous.focus();await first.hover();
  await page.getByRole("tooltip").waitFor();
  await page.keyboard.press("Tab");await tip.waitFor();
  check(await info.evaluate(el=>el===document.activeElement),"Keyboard did not transfer the rich tooltip");
  await page.mouse.move(1,1);await page.waitForTimeout(260);
  check(await tip.isVisible(),"A prior rich tooltip dismissed the newly focused owner's description");
  await page.keyboard.press("Escape");await tip.waitFor({state:"hidden"});
  return {passed:true,dims,scrolled,hoverGrace:true,keyboardEscape:true,persistentDescription:true,mixedRich:true};
}
