async page => {
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  await page.getByRole('button', {name:'新建模型组', exact:true}).waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some(b=>b.textContent==='新建模型组' && !b.disabled));
  const size=2048, count=256;
  await page.evaluate(async ({size,count}) => {
    const {appStore} = await import('/__byok-api__/src/shared/store/appStore.ts');
    const hash = i => i.toString(16).padStart(16,'0');
    const seed=appStore.getSnapshot().models[0];
    const models=Array.from({length:size},(_,i)=>({...seed, model_hash:hash(i), model_id:'ratio-model-'+i, display_name:'Model '+i, group_name:'QA API'}));
    const pluginId='plugin:qa:demo:item';
    const plugin={id:'qa', name:'QA', icon:'',version:'1',resources:[],providers:[{id:'demo',configured:true,displayName:'QA plugin',models:[
      {id:pluginId,pluginId:'qa',pluginName:'QA',modelId:'item',displayName:'Plug option',enabled:true}]}]};
    const original=window.fetch;
    window.fetch=(input,init)=>{
      const path=new URL(input instanceof Request?input.url:input,location.href).pathname;
      if((init?.method||'GET')==='GET' && path.endsWith('/api/models')) return Promise.resolve(Response.json(models));
      if((init?.method||'GET')==='GET' && path.endsWith('/api/plugins')) return Promise.resolve(Response.json([plugin]));
      return original(input,init);
    };
    const group={id:'alias:qa-source-cost',display_name:'Source cost',description:'',enabled:true,sticky:true,return_mode:'new_sessions',sort_order:0,created_at_ms:1,updated_at_ms:1,
      targets:Array.from({length:count},(_,i)=>({id:'00000000-0000-4000-8000-'+i.toString(16).padStart(12,'0'),enabled:i!==1,
        source:i===1?{type:'api',model_hash:null}:i===2?{type:'plugin',model_id:pluginId}:{type:'api',model_hash:hash(size-1-i)}}))};
    window.aliasFixture.aliases=[group];
    await appStore.refresh(); appStore.updateAliases(()=>[group]);
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    window.editorCost = { comparisons:0, indexed:0, expected:group.targets.map(t=>[t.id,t.enabled,t.source]), restore(){} };
    const some=Array.prototype.some,find=Array.prototype.find,put=Map.prototype.set,counter=window.editorCost;
    const wrap = (original, editorOnly) => function(predicate,thisArg) {
      // Parent list summaries also use find, but never carry the editor's added missing option.
      if(this.length>=size && this[0]?.value===hash(0) && (!editorOnly || this.at(-1)?.value?.startsWith('missing:'))) return original.call(this,(...args)=>{counter.comparisons++; return predicate.apply(thisArg,args);});
      return original.call(this,predicate,thisArg);
    };
    Array.prototype.some=wrap(some,false);Array.prototype.find=wrap(find,true);
    Map.prototype.set=function(key, item) {
      if(typeof key==='string' && /^([0-9a-f]{16}|plugin:qa:|missing:)/.test(key) && item?.value===key) counter.indexed++;
      return put.call(this,key,item);
    };
    counter.restore=()=>{Array.prototype.some=some;Array.prototype.find=find;Map.prototype.set=put;};
  },{size,count});
  const form=page.getByRole('dialog',{name:'编辑模型组'});
  await page.getByRole('button',{name:'编辑',exact:true}).click();
  const name=form.getByRole('textbox',{name:'模型组名称',exact:true});
  await name.waitFor();
  await form.getByText('1. Model 2047',{exact:true}).waitFor();
  await form.getByText('2. 来源已删除',{exact:true}).waitFor();
  await form.getByText('3. Plug option',{exact:true}).waitFor();
  const cold=await page.evaluate(()=>{const c=window.editorCost,n=[c.comparisons,c.indexed];c.comparisons=0;c.indexed=0;return n;});
  await name.fill('Source renamed');
  const warm=await page.evaluate(async()=>{await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));const c=window.editorCost,n=[c.comparisons,c.indexed];c.restore();return n;});
  // Descriptive only: synchronous plain-input dispatch and React flush in this synthetic Chromium run.
  const samplesMs=await name.evaluate(async input=>{
    const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set, samples=[];
    for(let i=0;i<5;i++) {
      await new Promise(r=>requestAnimationFrame(r)); const start=performance.now();
      set.call(input,'QA rename '+i); input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:String(i)}));
      await Promise.resolve(); if(i) samples.push(Math.round((performance.now()-start)*10)/10);
    }
    return samples;
  });
  await name.fill('Source renamed');
  await form.getByRole('button',{name:'保存',exact:true}).click(); await form.waitFor({state:'hidden'});
  const preserved=await page.evaluate(()=>{
    const f=window.aliasFixture;
    return f.aliases[0].display_name==='Source renamed' && f.events.filter(e=>e.startsWith('PUT /aliases/')).length===1 &&
      JSON.stringify(f.aliases[0].targets.map(t=>[t.id,t.enabled,t.source]))===JSON.stringify(window.editorCost.expected);
  });
  check(preserved,'saved group lost ordered, disabled, missing or plugin members');
  check(cold[0]+cold[1] <= size*8 && warm[0]+warm[1] <= size, 'repeated editor option scans: '+JSON.stringify({size,count,cold,warm,samplesMs}));
  return {passed:true,size,count,cold,warm,samplesMs,preserved};
}
