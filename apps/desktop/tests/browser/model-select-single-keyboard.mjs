import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile,readdir } from 'node:fs/promises';
import { extname,resolve } from 'node:path';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const dist=resolve(process.argv[2]??'dist');
const mode=process.argv[3]??'baseline';
assert(mode==='baseline'||mode==='candidate');
const root='http://127.0.0.1:39860',base='/__byok-api__';
const index=await readFile(resolve(dist,'index.html'));
const mime={'.js':'application/javascript','.css':'text/css','.ttf':'font/ttf','.woff':'font/woff','.woff2':'font/woff2','.png':'image/png','.ico':'image/x-icon','.svg':'image/svg+xml','.json':'application/json'};
const assets=new Map();
for(const path of await readdir(resolve(dist,'assets'))){
  assert(/^[\w.-]+$/.test(path));
  assert(mime[extname(path)]);
  assets.set(`${base}/assets/${path}`,{bytes:await readFile(resolve(dist,'assets',path)),mime:mime[extname(path)]});
}
const modelLabel = (n) => 'Fixture Model '+String(n).padStart(2,'0');
const models=(n,twins)=>Array.from({length:n},(_,i)=>({
  model_hash:`fixture-r60-${i+1}`,model_id:twins?'Twin fixture':modelLabel(i+1),display_name:twins?'Twin fixture':modelLabel(i+1),group_name:`Fixture group ${twins?1+i:1+Math.trunc(i/8)}`,
  created_at_ms:1,updated_at_ms:1,sort_order:i,type:'openai',base_url:'https://fixture.invalid',api_key:'',tooltip_data:'',
}));
const metrics={llm_calls:0,successful_calls:0,failed_calls:0,token_usage:0,prompt_tokens:0,input_tokens:0,output_tokens:0,cache_read_tokens:0,cache_write_tokens:0};
const overview={metrics,model_usage:[],token_usage_series:[],token_usage_granularity:'day'};
const canned={
  '/aliases':[],'/aliases/metrics':[],'/aliases/settings':{},'/llm-calls':[],'/overview':overview,
  '/channels':{channels:[],selection:{mode:'all'}},'/harness/cursor/status':{settings_applied:false,ca:'ready'},'/plugins':[],'/plugins/runtime':{state:'uninitialized'},
  '/settings/observability':{detailed:false},'/settings/ports':{proxy_port:0,service_port:0},
  '/settings/token-pricing':{global:{input_per_million:5,output_per_million:25,cache_read_per_million:0.5,cache_write_per_million:6.25},models:[]},
  '/settings/commit':{model_id:'',prompt:'',prompt_locale:'en-US',default_prompt:''},
  '/settings/external-api':{enabled:false,api_key:''},'/settings/app-api':{enabled:false,auth_required:false,auth_method:'bearer',has_api_key:false},
  '/settings/proxy':{mode:'default',address:'',auth_enabled:false,username:'',has_password:false},'/settings/tab':{mode:'direct',address:''},
  '/settings/cursor-prompts':{settings:{enabled:false,common_prefix:'',modes:{}},defaults:{},max_document_bytes:65536},
  '/settings/compaction':{auto_compaction_prompt_file:'',auto_compaction_timeout_secs:300,auto_compaction_output_tokens:8192,auto_compaction_reserve_tokens:null},
  '/settings/image-generation':{enabled:false,output_directory:'assets',keep_originals:false},'/settings/desktop':{silent_start:false,show_dock_icon:true},
  '/settings/storage/statistics':{call_count:0,trace_count:0},'/settings/cheaper-explore':false,
};
const sha=(bytes)=>createHash('sha256').update(bytes).digest('hex');
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE,args:['--disable-background-networking']});
const evidence={};
const faults=[];
async function fixture(label,modelCount,pageName,run,{twins=false,delayModels=false}={}){
  const ctx=await browser.newContext({locale:'en-US',timezoneId:'UTC',viewport:{width:1150,height:840},serviceWorkers:'block',acceptDownloads:false});
  const events={outside:[],writes:[],unknown:[],sockets:[],downloads:[],console:[],pageErrors:[]};
  const reads={};
  let releaseModels;
  const modelGate=new Promise(release=>{releaseModels=release;});
  const page=await ctx.newPage();
  page.setDefaultTimeout(6500);
  page.on('pageerror',err=>events.pageErrors.push(err.message));
  page.on('console',msg=>{if(msg.type()==='error')events.console.push(msg.text());});
  page.on('download',()=>events.downloads.push('blocked'));
  await ctx.routeWebSocket(/.*/,socket=>{events.sockets.push('blocked');socket.close();});
  await ctx.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname;
    if(url.origin!==root){events.outside.push('blocked');return route.abort();}
    if(req.method()!=='GET'){events.writes.push(req.method()+' '+path);return route.abort();}
    if(path===base+'/'||path===base)return route.fulfill({body:index,contentType:'text/html'});
    if(path===base+'/favicon.ico'||path==='/favicon.ico')return route.fulfill({status:204});
    if(path===base+'/api/settings/theme.js')return route.fulfill({contentType:'application/javascript',body:'document.documentElement.dataset.themePreference="default-light";'});
    const asset=assets.get(path);
    if(asset)return route.fulfill({body:asset.bytes,contentType:asset.mime});
    if(path.startsWith(base+'/api/')){
      const key=path.slice((base+'/api').length);
      reads[key]=(reads[key]??0)+1;
      if(key==='/models'){
        if(delayModels && !await modelGate)return;
        return route.fulfill({json:models(modelCount,twins)});
      }
      if(Object.hasOwn(canned,key))return route.fulfill({json:canned[key]});
    }
    events.unknown.push(path);
    return route.abort();
  });
  try {
    await page.goto(root+base+'/?inert-chooser-fixture#'+pageName);
    evidence[label]={...await run(page,()=>releaseModels(true)),reads,events};
    assert(Object.values(events).every(list=>list.length===0),JSON.stringify(events));
  } catch(error) {
    faults.push({label,error:String(error),events,reads});
    throw error;
  } finally {releaseModels(false);await ctx.close();}
}
function menuOf(page){return page.getByRole('listbox',{name:'Generation model',exact:true});}
function triggerOf(page){return page.getByRole('button',{name:/^Filter: Generation model, /});}
function nextFrame(page){ return page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))); }
function commitCard(page){return page.getByText('Commit Message Model Settings',{exact:true}).locator('xpath=ancestor::section[1]');}
async function preparedSettings(page){
  const card=commitCard(page);
  await card.getByRole('button',{name:'Edit',exact:true}).click();
  const trigger=triggerOf(page);
  await trigger.waitFor();
  return {card,trigger,menu:menuOf(page)};
}
async function open(page,key='ArrowDown'){
  const trigger=triggerOf(page);
  await trigger.press(key);
  const menu=menuOf(page);
  await menu.getByRole('option',{name:'Direct',exact:true}).waitFor({state:'attached'});
  await nextFrame(page);
  return {trigger,menu};
}
async function snapshot(menu){
  return menu.evaluate((el)=>{
    const focus=document.activeElement;
    const outer=el.getBoundingClientRect();
    const options=Array.from(el.querySelectorAll('[role="option"]'),node=>{
      const rect=node.getBoundingClientRect();
      return {label:node.textContent.trim(),selected:node.getAttribute('aria-selected')==='true',focused:node===focus,
        inViewport:rect.top>=Math.max(outer.top,0)-1&&rect.bottom<=Math.min(outer.bottom,innerHeight)+1&&rect.width>0&&rect.height>0};
    });
    return {count:options.length,options,active:options.find(option=>option.focused)?.label??null,focusRole:focus.getAttribute('role'),focusTag:focus.tagName};
  });
}
async function waitFocused(page,expected){
  await page.waitForFunction(label=>document.activeElement?.getAttribute('role')==='option'&&document.activeElement.textContent.trim()===label,expected);
}
async function focusSignature(page){
  return page.evaluate(()=>{const node=document.activeElement;return [node.tagName,node.getAttribute('role'),node.getAttribute('aria-label'),node.textContent.trim().slice(0,60)];});
}
try {
  if(process.env.EXPECTED_CHROMIUM)assert.equal(browser.version(),process.env.EXPECTED_CHROMIUM);
  await fixture('all three options mounted: arrows reach another identity',2,'/settings',async(page)=>{
    const {card,trigger,menu}=await preparedSettings(page);
    await open(page);
    const initial=await snapshot(menu);assert.equal(initial.count,3);assert.equal(initial.active,'Direct');
    await page.keyboard.press('ArrowDown');await nextFrame(page);
    const afterDown=await snapshot(menu);
    assert.equal(afterDown.active,mode==='baseline'?'Direct':modelLabel(1));
    assert.equal(afterDown.options.filter(o=>o.selected).map(o=>o.label).join(''),'Direct');
    await page.keyboard.press('Enter');await menu.waitFor({state:'hidden'});
    assert((await trigger.getAttribute('aria-label')).endsWith(mode==='baseline'?'Direct':modelLabel(1)));
    assert.equal(await trigger.evaluate(el=>document.activeElement===el),true);
    await card.getByRole('button',{name:'Cancel',exact:true}).click();
    assert.equal(await card.getByText('Direct',{exact:true}).isVisible(),true);
    return {initial,afterDown,draftOnly:true,mountedAllThree:true};
  });
  await fixture('virtualized 48 options across seven groups: distant option and boundary',47,'/settings',async(page)=>{
    const {card,trigger,menu}=await preparedSettings(page);
    await open(page);
    const initial=await snapshot(menu);
    assert.equal(initial.active,'Direct');
    assert(initial.count<48 && initial.options.every(o=>o.label!==modelLabel(47)));
    await page.keyboard.press('ArrowDown');await nextFrame(page);
    const firstMove=await snapshot(menu);
    assert.equal(firstMove.active,mode==='baseline'?'Direct':modelLabel(1));
    await page.keyboard.press('End');await nextFrame(page);
    if(mode==='candidate')await waitFocused(page,modelLabel(47));
    const remote=await snapshot(menu);
    if(mode==='baseline')assert.notEqual(remote.active,modelLabel(47));
    else {assert.equal(remote.active,modelLabel(47));assert(remote.options.some(o=>o.label===modelLabel(47)&&o.inViewport));}
    if(mode==='candidate'){
      await page.keyboard.press('ArrowUp');
      await waitFocused(page,modelLabel(46));
      await page.keyboard.press('Space');await menu.waitFor({state:'hidden'});
      assert((await trigger.getAttribute('aria-label')).endsWith(modelLabel(46)));
    }else await trigger.click();
    await card.getByRole('button',{name:'Cancel',exact:true}).click();
    assert(await card.getByText('Direct',{exact:true}).isVisible());
    return {optionTotal:48,groupTotal:7,initial,firstMove,remote,confirmedSettingsUnchanged:true};
  });
  if(mode==='candidate'){
    await fixture('crossing grouped boundaries and superseding a distant request uses real visible focus',47,'/settings',async(page)=>{
      const {trigger,menu}=await preparedSettings(page);
      await open(page);
      await page.keyboard.press('ArrowUp');
      await waitFocused(page,'Direct');
      const consecutive=[];
      for(let n=1;n<=17;n++){
        await page.keyboard.press('ArrowDown');await waitFocused(page,modelLabel(n));
        const x=await snapshot(menu);
        assert(x.options.some(o=>o.focused&&o.label===modelLabel(n)&&o.inViewport));
        consecutive.push(x.active);
      }
      await page.keyboard.press('ArrowUp');await waitFocused(page,modelLabel(16));
      await page.keyboard.press('End');await page.keyboard.press('Home');await waitFocused(page,'Direct');
      await nextFrame(page);
      assert.equal((await snapshot(menu)).active,'Direct');
      await page.keyboard.press('End');await waitFocused(page,modelLabel(47));
      await page.keyboard.press('ArrowDown');await waitFocused(page,modelLabel(47));
      await page.keyboard.press('Escape');await menu.waitFor({state:'hidden'});
      await nextFrame(page);
      assert(await trigger.evaluate(el=>document.activeElement===el));
      assert((await trigger.getAttribute('aria-label')).endsWith('Direct'));
      return {consecutive,clampedFirst:true,clampedLast:true,homeSupersedesEnd:true,stableEscape:true};
    });
    await fixture('after real wheel detaches the keyboard row, no hidden activation and Escape returns',47,'/settings',async(page)=>{
      const {trigger,menu}=await preparedSettings(page);
      await open(page);
      await page.keyboard.press('End');await waitFocused(page,modelLabel(47));
      const box=await menu.boundingBox();assert(box);
      await page.mouse.move(box.x+box.width/2,box.y+Math.min(box.height/2,60));
      await page.mouse.wheel(0,-4000);
      await menu.getByRole('option',{name:'Direct',exact:true}).waitFor({state:'visible'});
      await nextFrame(page);
      const snap=await snapshot(menu);
      assert(snap.options.every(o=>o.label!==modelLabel(47)));
      assert.equal(snap.focusRole,'listbox');
      await page.keyboard.press('Enter');assert(await menu.isVisible());
      await page.keyboard.press('ArrowDown');await waitFocused(page,'Direct');
      await page.keyboard.press('Escape');await menu.waitFor({state:'hidden'});
      assert(await trigger.evaluate(el=>document.activeElement===el));
      assert((await trigger.getAttribute('aria-label')).endsWith('Direct'));
      return {oldKeyboardRowActuallyDetached:true,focusStayedInMenu:true,noHiddenChoice:true};
    });
    await fixture('the second of two identical labels is the locally selected model identity',2,'/settings',async(page)=>{
      const {trigger,menu}=await preparedSettings(page);
      await trigger.press('ArrowDown');
      const twins=menu.getByRole('option',{name:'Twin fixture',exact:true});
      await twins.nth(1).waitFor({state:'visible'});
      await waitFocused(page,'Direct');
      await page.keyboard.press('ArrowDown');
      assert(await twins.nth(0).evaluate(el=>document.activeElement===el));
      await page.keyboard.press('ArrowDown');
      assert(await twins.nth(1).evaluate(el=>document.activeElement===el));
      await page.keyboard.press('Enter');await menu.waitFor({state:'hidden'});
      await open(page);
      assert.equal(await twins.nth(0).getAttribute('aria-selected'),'false');
      assert.equal(await twins.nth(1).getAttribute('aria-selected'),'true');
      assert(await trigger.getAttribute('aria-label')==='Filter: Generation model, Twin fixture');
      return {twoVisibleTwinsNavigateByIdentity:true,selectedSecondOnly:true};
    },{twins:true});
    await fixture('delayed normal synthetic catalog arrives without replacing the current focused option',47,'/settings',async(page,deliverModels)=>{
      const {trigger,menu}=await preparedSettings(page);
      await open(page);
      assert.equal((await snapshot(menu)).count,1);
      deliverModels();
      await menu.getByRole('option',{name:modelLabel(1),exact:true}).waitFor({state:'visible'});
      await waitFocused(page,'Direct');
      await page.keyboard.press('End');await waitFocused(page,modelLabel(47));
      await page.keyboard.press('Escape');await menu.waitFor({state:'hidden'});
      assert(await trigger.evaluate(el=>document.activeElement===el));
      assert((await trigger.getAttribute('aria-label')).endsWith('Direct'));
      return {sameFocusAfterAddingRealOptions:true,latestFarOptionVisible:true,readOnly:true};
    },{delayModels:true});
  }
  await fixture('single normal Escape, Tab and Shift+Tab preserve trigger and adjacent focus',2,'/settings',async(page)=>{
    const {trigger,menu}=await preparedSettings(page);
    const observations={};
    for(const key of ['Tab','Shift+Tab']) {
      await trigger.focus();await page.keyboard.press(key);
      const normal=await focusSignature(page);
      await open(page,'Enter');await page.keyboard.press(key);await menu.waitFor({state:'hidden'});
      assert.deepEqual(await focusSignature(page),normal);
      observations[key]=normal;
    }
    await open(page,'Space');await page.keyboard.press('Escape');await menu.waitFor({state:'hidden'});
    assert(await trigger.evaluate(el=>document.activeElement===el));
    return observations;
  });
  await fixture('wheel reaches a remote option; pointer choice changes the draft only',47,'/settings',async(page)=>{
    const {card,trigger,menu}=await preparedSettings(page);
    await open(page,'Enter');
    const box=await menu.boundingBox();assert(box);
    await page.mouse.move(box.x+box.width/2,box.y+Math.min(box.height/2,60));
    await page.mouse.wheel(0,4000);
    const last=menu.getByRole('option',{name:modelLabel(47),exact:true});
    await last.waitFor({state:'visible'});await nextFrame(page);
    const position=await snapshot(menu);
    assert(position.options.some(o=>o.label===modelLabel(47)&&o.inViewport));
    await last.click();await menu.waitFor({state:'hidden'});
    assert((await trigger.getAttribute('aria-label')).endsWith(modelLabel(47)));
    await card.getByRole('button',{name:'Cancel',exact:true}).click();
    assert(await card.getByText('Direct',{exact:true}).isVisible());
    return {tailMountedAndVisible:true,draftOnly:true,focusedAfterWheel:position.active};
  });
  await fixture('multi mode toggles individual and bulk rows without changing model settings',2,'/',async(page)=>{
    await page.getByRole('button',{name:'Custom',exact:true}).click();
    const multiTrigger=page.getByRole('button',{name:/^Filter: Models?, /});
    await multiTrigger.click();
    const menu=page.getByRole('listbox',{name:/^Models?$/});
    assert.equal(await menu.getAttribute('aria-multiselectable'),'true');
    const one=menu.getByRole('option',{name:modelLabel(1),exact:true});
    const two=menu.getByRole('option',{name:modelLabel(2),exact:true});
    await one.click();
    assert.equal(await one.getAttribute('aria-selected'),'true');
    assert.equal(await two.getAttribute('aria-selected'),'false');
    await page.getByRole('button',{name:'Select all',exact:true}).click();
    assert.equal(await two.getAttribute('aria-selected'),'true');
    await page.getByRole('button',{name:'Deselect all',exact:true}).click();
    assert.equal(await one.getAttribute('aria-selected'),'false');
    assert.equal(await two.getAttribute('aria-selected'),'false');
    return {multiple:true,allNoneRemainOpen:true,applied:false};
  });
  console.log(JSON.stringify({passed:true,mode,chrome:browser.version(),standardDist:true,entrySHA:sha(index),testSHA:sha(await readFile(new URL(import.meta.url))),expectedEscapes:0,evidence}));
}catch(error){console.error(JSON.stringify({faults,evidence}));throw error;}finally{await browser.close();console.log('CHROMIUM_CLOSED=true');}
