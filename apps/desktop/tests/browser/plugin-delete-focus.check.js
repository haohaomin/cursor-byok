async page => {
  const check = (condition,message) => { if (!condition) throw new Error(message); };
  await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN#/plugins',page.url()).href);
  await page.reload();
  await page.getByRole('button',{name:'账号管理',exact:true}).waitFor();
  await page.evaluate(async()=>{
    const fixture=window.managerFixture;
    fixture.plugin.resources[0].canRefresh=false;
    const probe = window.deleteFocusFixture = { fail: false, attempts: [] };
    const fetchFixture = window.fetch;
    window.fetch = (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
      if (init?.method === 'DELETE' && /\/api\/plugins\/fixture.manager\/resources\/account\/[^/]+$/.test(path)) {
        probe.attempts.push(path.split('/').at(-1));
        if (probe.fail) return Promise.resolve(Response.json({ error: 'Synthetic delete failure' }, { status: 503 }));
      }
      return fetchFixture(input, init);
    };
    const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');
    await appStore.refreshPlugins();
  });
  await page.getByRole('button',{name:'账号管理',exact:true}).click();
  const manager=page.getByRole('dialog',{name:'Account refresh fixture 账号管理',exact:true});
  const group=manager.getByRole('group',{name:'测试账号',exact:true});
  const row=group.getByText('Account b',{exact:true}).locator('../..');
  const opener=row.getByRole('button',{name:'删除',exact:true});
  const confirmation=page.getByRole('alertdialog',{name:'删除账号',exact:true});
  const focusState=()=>page.evaluate(()=>{
    const active=document.activeElement;
    return {tag:active.tagName,tabIndex:active.tabIndex,role:active.getAttribute('role'),text:active.textContent?.slice(0,150),inside:!!active.closest('[role=dialog]')};
  });
  await opener.focus(); await opener.press('Enter');
  await confirmation.getByRole('button',{name:'取消',exact:true}).click();
  await confirmation.waitFor({state:'hidden'});
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  check(await opener.evaluate(el=>el===document.activeElement),'Cancellation lost focus from still-present opener: '+JSON.stringify(await focusState()));
  await page.evaluate(()=>{window.deleteFocusFixture.fail=true;});
  await opener.press('Enter');
  await confirmation.getByRole('button',{name:'删除',exact:true}).click();
  await confirmation.getByRole('alert').filter({hasText:'Synthetic delete failure'}).waitFor();
  check(await row.isVisible(), 'Failed deletion unexpectedly removed a row');
  await confirmation.getByRole('button',{name:'取消',exact:true}).click();
  await confirmation.waitFor({state:'hidden'});
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  check(await opener.evaluate(el=>el===document.activeElement),'Failed-delete cancel did not restore its surviving opener');
  await page.evaluate(()=>{window.deleteFocusFixture.fail=false;window.managerFixture.holdSnapshot=true;});
  await opener.press('Enter');
  await confirmation.getByRole('button',{name:'删除',exact:true}).click();
  await confirmation.waitFor({state:'hidden'});
  await page.waitForFunction(()=>typeof window.managerFixture.snapshotHeld==='function');
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const before=await focusState();
  console.log('FOCUS WHILE CONFIRMED SNAPSHOT PENDING',JSON.stringify(before));
  await page.evaluate(()=>window.managerFixture.snapshotHeld());

  await row.waitFor({state:'detached'});
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const after=await focusState();
  const deletions=await page.evaluate(()=>window.managerFixture.events.filter(x=>x.startsWith('delete:')));
  console.log('FOCUS AFTER CONFIRMED DELETE',JSON.stringify({after,deletions}));
  check(await manager.isVisible(),'Confirmed delete closed the containing manager');
  const expectedAnchor=focus=>focus.inside && focus.text==='测试账号' && focus.tabIndex===-1;
  check(expectedAnchor(before)&&expectedAnchor(after),'Confirmed delete lost focus from persistent resource heading: '+JSON.stringify({before,after}));
  check(JSON.stringify(deletions)==='["delete:b"]','Unexpected deletion: '+JSON.stringify(deletions));
  await page.keyboard.press('Tab');
  const next=await focusState();
  check(next.inside,'Next Tab left the open manager: '+JSON.stringify(next));
  // Last account removal leaves the same resource heading and an empty-state
  // status instead of trying to focus a nonexistent row or the background.
  await page.evaluate(async()=>{
    const fixture=window.managerFixture;
    const group=fixture.plugin.resources[0];
    group.resources=group.resources.filter(item=>item.id==='a');
    group.selection.resourceId='a';
    const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');
    await appStore.refreshPlugins();
  });
  const last=group.getByText('Account a',{exact:true}).locator('../..').getByRole('button',{name:'删除',exact:true});
  await last.focus(); await last.press('Enter');
  await confirmation.getByRole('button',{name:'删除',exact:true}).click();
  await confirmation.waitFor({state:'hidden'});
  await group.getByRole('status').filter({hasText:'还没有资源，请先添加。'}).waitFor();
  const empty=await focusState();
  check(expectedAnchor(empty),'Last-resource deletion lost persistent label focus: '+JSON.stringify(empty));
  await page.keyboard.press('Tab');
  check((await focusState()).inside,'Next Tab after last-resource deletion left the manager');
  const all=await page.evaluate(()=>({attempts:window.deleteFocusFixture.attempts,deletions:window.managerFixture.events.filter(x=>x.startsWith('delete:'))}));
  check(JSON.stringify(all)===JSON.stringify({attempts:['b','b','a'],deletions:['delete:b','delete:a']}),'Unexpected synthetic delete count: '+JSON.stringify(all));
  return {passed:true,before,after,next,empty,...all,realAccounts:0};
}
