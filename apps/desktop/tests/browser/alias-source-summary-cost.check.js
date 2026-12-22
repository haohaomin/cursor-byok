async page => {
  const base = new URL('/__byok-api__/tests/browser/aliases.html#/model-groups', page.url()).href;
  await page.goto(base);
  await page.getByRole('button', {name:'新建模型组',exact:true}).waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.textContent==='新建模型组' && !b.disabled));
  const results = await page.evaluate(async () => {
    const { appStore } = await import('/__byok-api__/src/shared/store/appStore.ts');
    const apiRoot = '/__byok-api__/api';
    const seed = appStore.getSnapshot().models[0];
    if (!seed) throw Error('Expected the ordinary demo model fixture');
    const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    const original = window.fetch;
    const pluginId = 'plugin:qa:provider:item';
    const plugin = {id: 'qa', name:'QA plugin', icon:'', version:'1.0', resources:[], providers:[{
      id:'provider', configured:true, displayName:'QA provider', models:[
        {id:pluginId, pluginId:'qa', pluginName:'QA plugin', modelId:'item', displayName:'Plugin source', enabled:true},
      ],
    }]};
    let models = [];
    let writes = 0;
    window.fetch = (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
      const method = init?.method ?? 'GET';
      if (path.startsWith(apiRoot) && method !== 'GET') writes++;
      if (path === apiRoot+'/models' && method === 'GET') return Promise.resolve(Response.json(models));
      if (path === apiRoot+'/plugins' && method === 'GET') return Promise.resolve(Response.json([plugin]));
      return original(input, init);
    };
    const groupCount = 64, perGroup = 16;
    const run = async count => {
      const hash = i => 'qa-hash-' + i;
      models = Array.from({length:count},(_,i)=>({...seed, model_hash:hash(i), model_id:'qa-model-'+i, display_name:'Source '+i, group_name:'QA group'}));
      await appStore.refresh();
      await frame();
      const rows = Array.from({length:groupCount},(_,g)=>({
        id:'alias:qa-'+g,display_name:'QA group '+g,description:'',enabled:true,sticky:true,return_mode:'new_sessions',sort_order:g,created_at_ms:1,updated_at_ms:1,
        targets:Array.from({length:perGroup},(_,i)=>({id:'target-'+g+'-'+i,enabled:i!==1,
          source:g===0 && i===1 ? {type:'api',model_hash:null} : g===0 && i===2 ? {type:'plugin',model_id:pluginId} :
              {type:'api',model_hash:hash(count-1-i)},
        })),
      }));
      let reads = 0;
      const counted = rows.map(row=>({...row,targets:row.targets.map(target=>({...target,get source(){reads++; return target.source;}}))}));
      const find = Array.prototype.find;
      let comparisons = 0;
      Array.prototype.find = function(predicate, binding) {
        if (this.length === count + 1 && this[0]?.value === hash(0) && this.at(-1)?.value === pluginId) {
          return find.call(this, (...args) => { comparisons++; return predicate.apply(binding,args); });
        }
        return find.call(this, predicate, binding);
      };
      try { appStore.updateAliases(()=>counted); await frame(); } finally { Array.prototype.find = find; }
      const readsAtRender = reads;
      const expected = rows[0].targets.map((target,i)=>i===1?'○ 来源不可用':i===2?'Plugin source':'Source '+(count-1-i)).join(' → ');
      if (![...document.querySelectorAll('main p')].some(p=>p.textContent===expected)) throw Error('Group summary lost source order, disabled state, or missing/plugin labels');
      // Descriptive timing, with normal data only. Correctness is gated by reads, never by wall time.
      const samples = [];
      for (let i=0;i<5;i++) {
        await frame();
        const name='QA fresh '+count+' '+i;
        const updated=[{...rows[0],display_name:name},...rows.slice(1)];
        const elapsed = await new Promise((done,reject)=>{
          const main=document.querySelector('main');
          const timer=setTimeout(()=>{observer.disconnect();reject(Error('The group update did not render'));},3000);
          const observer=new MutationObserver(()=>{
            if ([...main.querySelectorAll('strong')].some(el=>el.textContent===name)) {
              observer.disconnect();clearTimeout(timer);done(performance.now()-start);
            }
          });
          observer.observe(main,{subtree:true,childList:true,characterData:true});
          const start=performance.now(); appStore.updateAliases(()=>updated);
        });
        if (i>0) samples.push(Math.round(elapsed*10)/10);
      }
      return {options:count,targets:groupCount*perGroup,reads:readsAtRender,comparisons,samplesMs:samples};
    };
    return {samples:[await run(128),await run(2048)],writes};
  });
  if (results.writes || results.samples.some(row=>row.reads+row.comparisons>row.targets*8)) throw Error('Repeated model source scans: '+JSON.stringify(results));
  return {passed:true,...results};
}
