async page => {
  const check=(ok,why)=>{ if(!ok) throw Error(why); };
  const setup=async (locale,healthy=false)=>{
    await page.goto(new URL('/__byok-api__/tests/browser/aliases.html?locale='+locale+'#/model-groups',page.url()).href);
    await page.getByRole('button',{name:locale==='en-US'?'New model group':'新建模型组',exact:true}).waitFor();
    await page.evaluate(({healthy})=>{
      const fetchOriginal=window.fetch;
      const probe=window.qaAppRead={gets:0,writes:0,done:null};
      window.fetch=(input,init)=>{
        const path=new URL(input instanceof Request?input.url:input,location.href).pathname;
        if(path!=='/__byok-api__/api/settings/app-api') return fetchOriginal(input,init);
        if((init?.method||'GET')!=='GET') { probe.writes++; throw Error('Settings writes are not part of this test'); }
        probe.gets++;
        const ok=()=>Response.json({enabled:true,auth_required:false,auth_method:'bearer',has_api_key:false});
        const unavailable=()=>Response.json({error:'Synthetic settings temporarily unavailable'},{status:503});
        if(healthy || probe.gets>=3) return Promise.resolve(ok());
        if(probe.gets===1) return Promise.resolve(unavailable());
        return new Promise(resolve=>{probe.done=()=>resolve(unavailable());});
      };
    },{healthy});
    await page.getByRole('link',{name:locale==='en-US'?'System settings':'系统设置',exact:true}).click();
    await page.waitForFunction(()=>window.qaAppRead.gets===1);
  };
  await setup('zh-CN');
  const toggle=page.getByRole('switch',{name:'开启应用 API',exact:true});
  const card=page.locator('section').filter({has:toggle}).last();
  await toggle.scrollIntoViewIfNeeded();
  await page.getByText('Synthetic settings temporarily unavailable',{exact:false}).first().waitFor();
  const refresh=card.getByRole('button',{name:'刷新',exact:true});
  check(await toggle.isDisabled(),'a failed read must not enable uninitialised controls');
  check(await refresh.count()===1,'failed initial read left no refresh action; '+JSON.stringify(await page.evaluate(()=>({gets:window.qaAppRead.gets,writes:window.qaAppRead.writes}))));
  await refresh.click();
  await page.waitForFunction(()=>typeof window.qaAppRead.done==='function');
  check(await refresh.isDisabled() && await toggle.isDisabled(),'retry should remain a read-only pending state');
  await refresh.evaluate(b=>b.click());
  check(await page.evaluate(()=>window.qaAppRead.gets)===2,'pending retry issued duplicate reads');
  await page.evaluate(()=>window.qaAppRead.done());
  await card.getByText('来源不可用',{exact:true}).waitFor();
  await refresh.click();
  await page.waitForFunction(()=>window.qaAppRead.gets===3);
  await page.waitForFunction(()=>document.querySelector('[role="switch"][aria-label="开启应用 API"]')?.getAttribute('aria-checked')==='true');
  check(await toggle.isEnabled() && await refresh.count()===0,'successful retry did not restore normal controls');
  check(await card.getByRole('button',{name:'保存',exact:true}).isDisabled(),'reading should not dirty the form');
  const failPath=await page.evaluate(()=>({gets:window.qaAppRead.gets,writes:window.qaAppRead.writes}));
  check(failPath.gets===3 && failPath.writes===0,'unexpected mutation on recovery');
  // The original no-failure path still loads directly, without an extra click or write.
  await setup('en-US',true);
  const english=page.getByRole('switch',{name:'Enable App API',exact:true});
  await english.scrollIntoViewIfNeeded();
  await page.waitForFunction(()=>document.querySelector('[role="switch"][aria-label="Enable App API"]')?.getAttribute('aria-checked')==='true');
  check(await english.isEnabled() && await page.locator('section').filter({has:english}).last().getByRole('button',{name:'Refresh',exact:true}).count()===0,'healthy load should not offer a retry');
  const healthy=await page.evaluate(()=>({gets:window.qaAppRead.gets,writes:window.qaAppRead.writes}));
  check(healthy.gets===1 && healthy.writes===0,'healthy load issued extra reads or writes');
  return {passed:true,failPath,healthy,syntheticOnly:true};
}
