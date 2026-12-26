// Use the actual built product demo. Only focus/wheel/route navigation; no
// takeover, account, model, gateway, or configuration action is activated.
async page => {
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const origin = new URL(page.url()).origin;
  const selector = 'button,select,input:not([type="hidden"]),a[href],[role="switch"],[tabindex="0"]';
  const results = [];
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  for (const locale of ['zh-CN','en-US']) {
    for (const route of ['/harness/cursor','/model-groups','/mcp','/plugins']) {
      await page.goto(origin+'/product-demo/demo/index.html?locale='+locale+'#'+route);
      const card = page.locator('main [class*="actionRegion"] > [class*="_actions_"]').first();
      await card.waitFor();
      await page.evaluate(() => document.fonts.ready);
      const read = () => card.evaluate((el, selector) => {
        const box = el.getBoundingClientRect(), main = el.closest('main').getBoundingClientRect();
        const left=box.left+el.clientLeft, right=left+el.clientWidth, top=box.top+el.clientTop, bottom=top+el.clientHeight;
        const controls=[...el.querySelectorAll(selector)].filter(node=>node.getClientRects().length&&node.tabIndex>=0&&!node.disabled&&node.getAttribute('aria-disabled')!=='true')
          .map((node,index)=>{
            const r=node.getBoundingClientRect();
            const l=Math.max(r.left,left,main.left), rr=Math.min(r.right,right,main.right), t=Math.max(r.top,top), b=Math.min(r.bottom,bottom);
            const visibleWidth=Math.max(0,rr-l), visibleHeight=Math.max(0,b-t), hit=visibleWidth>0&&visibleHeight>0&&document.elementFromPoint((l+rr)/2,(t+b)/2);
            return { index, name:node.getAttribute('aria-label')||node.innerText||node.title||'', width:r.width,
              height:r.height, visibleWidth, visibleHeight, hit:!!hit&&(hit===node||node.contains(hit)), focused:node===document.activeElement };
          });
        return { scroll:el.scrollLeft,max:el.scrollWidth-el.clientWidth,controls,cardLeft:box.left,cardRight:box.right,mainLeft:main.left,mainRight:main.right };
      }, selector);
      const reachable = c => c && c.hit && c.visibleWidth>=Math.min(c.width,20)-1 && c.visibleHeight>=Math.min(c.height,20)-1;
      for (const width of [820,620,390,320]) {
        await page.setViewportSize({width,height:558}); await frames(); await page.waitForTimeout(130);
        const box=await card.boundingBox();
        await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
        await page.mouse.wheel(-2000,0);await frames();await page.waitForTimeout(100);
        const first=await read();
        const seen = new Set(first.controls.filter(reachable).map(c=>c.index));
        let last=first;
        for(let i=0;i<Math.ceil(first.max/30)+2&&last.scroll<first.max-1;i++){
          await page.mouse.wheel(30,0);await frames();await page.waitForTimeout(65);
          last=await read();
          last.controls.filter(reachable).forEach(c=>seen.add(c.index));
        }
        check(last.scroll>=first.max-1 && seen.size===first.controls.length,
          'Pointer scrolling cannot reach all page actions: '+JSON.stringify({locale,route,width,first,last,seen:[...seen]}));
        const enabled=card.locator(selector).filter({visible:true});
        // Start at the preceding navigation control. Do not call focus() on
        // an already focused toolbar control after deliberately wheeling it
        // offscreen: that is a no-op rather than a keyboard focus transition.
        // The entry and subsequent stops are trusted Tab/Shift+Tab.
        await page.getByRole('navigation').getByRole('button').last().focus();
        await page.keyboard.press('Tab');
        const forward=[],reverse=[];
        for(let i=0;i<first.controls.length;i++){
          await frames();await page.waitForTimeout(80);const state=await read();
          const focused=state.controls.find(c=>c.focused);
          check(focused?.index===i&&reachable(focused),'Keyboard action hidden: '+JSON.stringify({locale,route,width,focused,scroll:state.scroll}));
          forward.push(focused.name);
          if(i+1<first.controls.length)await page.keyboard.press('Tab');
        }
        for(let i=first.controls.length-1;i>=0;i--){
          await frames();await page.waitForTimeout(80);const state=await read();
          const focused=state.controls.find(c=>c.focused);
          check(focused?.index===i&&reachable(focused),'Reverse keyboard action hidden: '+JSON.stringify({locale,route,width,focused,scroll:state.scroll}));
          reverse.push(focused.name);
          if(i>0)await page.keyboard.press('Shift+Tab');
        }
        check(await enabled.count()>=first.controls.length,'Toolbar controls disappeared');
        results.push({locale,route,width,overflow:first.max,pointerReached:seen.size,forward,reverse});
      }
      if (route==='/harness/cursor') {
        const box=await card.boundingBox();await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.wheel(2000,0);await frames();
        const away=await read();
        check(away.max>0&&away.scroll>=away.max-1,'Expected a scrolled strip before navigation');
        await page.getByRole('navigation').getByRole('link',{name:locale==='zh-CN'?'模型组':'Model groups',exact:true}).click();
        await page.waitForURL(url=>url.hash==='#/model-groups');await frames();await page.waitForTimeout(150);
        const next=await read();
        check(next.scroll===0,'Different page inherited old toolbar scroll offset: '+JSON.stringify(next));
      }
    }
  }
  return {passed:true,results,mutatingActionsActivated:0};
}
