async page => {
  const check=(ok,message)=>{if(!ok)throw new Error(message);};
  const root=new URL('/__byok-api__/tests/browser/connection-settings.html#/harness/cursor',page.url());
  const frame=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const cases=[];
  for(const mode of ['language-trigger','language-option','proxy-draft']){
    const entry=new URL(root.href);entry.searchParams.set('selectRouteMode',mode);
    await page.goto(entry.href);await page.setViewportSize({width:980,height:720});
    await page.getByRole('link',{name:'系统设置',exact:true}).waitFor({timeout:120000});
    await page.getByRole('link',{name:'系统设置',exact:true}).click({noWaitAfter:true});await page.waitForURL(u=>u.hash==='#/settings');
    const isProxy=mode==='proxy-draft';
    const card=page.getByText('代理设置',{exact:true}).locator('xpath=ancestor::section[1]');
    const field=card.getByRole('textbox',{name:'代理地址',exact:true});
    if(isProxy){
      await card.getByRole('button',{name:'编辑',exact:true}).click();
      await field.fill('http://synthetic.invalid:7890');
    }
    const trigger=page.getByRole('button',{name:isProxy?'代理方式':'界面语言',exact:true});
    const original=await trigger.innerText();
    await trigger.click();await trigger.locator('xpath=self::button[@aria-expanded="true"]').waitFor();
    const id=await trigger.getAttribute('aria-controls');
    check(id,'Opened menu has no control ID');
    const menu=page.locator('[id="'+id+'"]');
    await menu.waitFor();
    if(mode==='language-option'){
      await menu.getByRole('option',{name:'English',exact:true}).focus();
      check(await menu.getByRole('option',{name:'English',exact:true}).evaluate(el=>document.activeElement===el),'fixture did not focus an option');
    }
    await page.goBack({waitUntil:'commit'});await page.waitForURL(u=>u.hash==='#/harness/cursor');await frame();
    const inactive=await page.evaluate(id=>{
      const node=document.getElementById(id),rect=node?.getBoundingClientRect();
      const point=rect&&rect.width>0&&rect.height>0?document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2):null;
      return {dom:!!node,visible:!!rect&&rect.width>0&&rect.height>0&&getComputedStyle(node).visibility!=='hidden',hit:!!point&&!!node&&node.contains(point),optionFocused:!!node&&node.contains(document.activeElement)};
    },id);
    // Navigate back to the same cached form via browser history without any
    // pointerdown or focusin on unrelated controls that would close the menu.
    await page.goForward({waitUntil:'commit'});await page.waitForURL(u=>u.hash==='#/settings');await frame();
    await trigger.waitFor();
    const reopened=await menu.count(),expanded=await trigger.getAttribute('aria-expanded');
    check(await trigger.innerText()===original,'unconfirmed menu changed the selected setting');
    if(isProxy){
      check(await field.inputValue()==='http://synthetic.invalid:7890','route change lost unsubmitted inline draft');
      if(reopened)await trigger.press('Escape');
      await card.getByRole('button',{name:'取消',exact:true}).click();
    }else if(reopened){await trigger.press('Escape');}
    const writes=await page.evaluate(()=>({proxy:window.connectionSettingsFixture.proxy.length,tab:window.connectionSettingsFixture.tab.length,lang:document.documentElement.lang}));
    check(writes.proxy===0&&writes.tab===0&&writes.lang==='zh-CN','unconfirmed route change wrote a setting: '+JSON.stringify(writes));
    cases.push({mode,inactive,reopened,expanded,writes});
  }
  check(cases.every(c=>!c.inactive.dom&&!c.inactive.visible&&!c.inactive.hit&&!c.inactive.optionFocused&&c.reopened===0&&c.expanded==='false'),'Unconfirmed Select portal remained attached to an inactive route: '+JSON.stringify(cases));
  return {passed:true,cases,scope:'Real Settings selects and browser history; no selected option or synthetic/real preference write'};
}
