// Run with the harness's standard production frontend and synthetic startup routes.
// The apparent language-change events and all prompt strings are fictional.
async (page, { origin, mode = "candidate", createPage } = {}) => {
  const assert = (condition, reason) => { if (!condition) throw new Error(reason); };
  assert.equal = (actual,expected) => assert(actual === expected, JSON.stringify({actual,expected}));
  assert.deepEqual = (actual,expected) => assert.equal(JSON.stringify(actual),JSON.stringify(expected));
  assert.ok = (condition) => assert(condition,"Expected condition did not hold");
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? ""), "Use only the intercepted synthetic loopback origin");
  assert(["baseline","candidate"].includes(mode),"Unknown test expectation");
  const root="/__byok-api__/";
  const endpoint=root+"api/settings/commit";
  const matches=url=>url.origin===origin && url.pathname===endpoint;
  const makePage=createPage ?? (()=>page.context().newPage());
const defaults={"zh-CN":"ZH-FICTION-DEFAULT","en-US":"EN-FICTION-DEFAULT"};
const custom="FICTION-EXPLICIT-CUSTOM";
const unexpectedWrites=[];
const results={};
 const run=async(label,test,{prompt="",pref=null}={})=>{
  const reads=[], patches=[];
  let setting={model_id:"",prompt,prompt_locale:"zh-CN"};
  const tab=await makePage(label);
  await tab.addInitScript(pref=>{
    const key="cursor-byok.locale";
    if(pref===null)localStorage.removeItem(key);else localStorage.setItem(key,pref);
    let fictionalLanguage="zh-CN";
    Object.defineProperty(navigator,"languages",{configurable:true,get:()=>[fictionalLanguage]});
    window.__setFictionLocale=language=>{
      if(language!=="zh-CN"&&language!=="en-US")throw new Error("Not a fixture locale");
      fictionalLanguage=language;
      window.dispatchEvent(new Event("languagechange"));
    };
  },pref);
  await tab.route(matches, async route => {
    const r=route.request();
    const locale=(r.headers()["accept-language"]||"").toLowerCase().startsWith("zh")?"zh-CN":"en-US";
    const response=()=>({...setting,default_prompt:defaults[locale]});
    if(r.method()==="GET"){
      reads.push({locale,default_prompt:defaults[locale]});
      return route.fulfill({json:response()});
    }
    if(r.method()==="PATCH"){
      const body=r.postDataJSON();
      if(!body || Object.keys(body).some(k=>!["prompt","prompt_locale"].includes(k))
         || body.prompt_locale!==locale
         || (Object.hasOwn(body,"prompt")&&!["",defaults["zh-CN"],defaults["en-US"],custom].includes(body.prompt))){
        unexpectedWrites.push("non-fixture patch body");
        return route.abort();
      }
      patches.push({locale,body});
      if(Object.hasOwn(body,"prompt")||!setting.prompt.trim())setting={...setting,...body};
      return route.fulfill({json:response()});
    }
    unexpectedWrites.push("non-fixture method "+r.method());
    return route.abort();
  });
  try{
   const page=tab;
   const entry = new URL(root, origin); entry.hash="#/settings";
   await page.goto(entry.href);
   await page.getByRole("button",{name:"提示词设置",exact:true}).click();
   const dialog=page.getByRole("dialog");
   const text=dialog.getByRole("textbox");
   await text.waitFor();
   const switchLanguage=async (shouldFollow=true)=>{
     const wait=shouldFollow?page.waitForResponse(res=>res.request().method()==="GET"&&
       res.url()===origin+endpoint&&res.request().headers()["accept-language"]==="en-US"):null;
     const localePatch=shouldFollow&&!setting.prompt.trim()?page.waitForResponse(res=>
       res.request().method()==="PATCH"&&res.url()===origin+endpoint&&
       !Object.hasOwn(res.request().postDataJSON(),"prompt")):null;
     await page.evaluate(()=>window.__setFictionLocale("en-US"));
     if(wait)assert.equal((await (await wait).json()).default_prompt,defaults["en-US"]);
     if(localePatch)assert.equal((await localePatch).status(),200);
     if(shouldFollow)await dialog.getByRole("button",{name:"Save",exact:true}).waitFor();
     else await dialog.getByRole("button",{name:"保存",exact:true}).waitFor();
     await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
     assert.equal(await page.locator("html").getAttribute("lang"),shouldFollow?"en-US":"zh-CN");
   };
   const save=async(locale)=>{
    const response=page.waitForResponse(r=>r.request().method()==="PATCH"&&r.url()===origin+endpoint&&
     Object.hasOwn(r.request().postDataJSON(),"prompt"));
    await dialog.getByRole("button",{name:locale==="en-US"?"Save":"保存",exact:true}).click();
    assert.equal((await response).status(),200);
    await dialog.waitFor({state:"detached"});
    return {...setting};
   };
   results[label]={...await test({text,dialog,page,switchLanguage,save,reads,patches}),reads,patches};
  } finally {await tab.close();}
 };

 await run("untouched built-in with unchanged display language",async({text,save})=>{
  assert.equal(await text.inputValue(),defaults["zh-CN"]);
  assert.equal((await save("zh-CN")).prompt,"");
  return {remainsBuiltIn:true};
 });
 await run("untouched built-in when a new default is confirmed",async({text,switchLanguage,save})=>{
  assert.equal(await text.inputValue(),defaults["zh-CN"]);
  await switchLanguage();
  const expected=mode==="baseline"?defaults["zh-CN"]:defaults["en-US"];
  assert.equal(await text.inputValue(),expected);
  const outcome=await save("en-US");
  assert.equal(outcome.prompt,mode==="baseline"?defaults["zh-CN"]:"");
  return {oldDefaultMistakenForCustom:!!outcome.prompt,displayFollowsNewDefault:expected===defaults["en-US"]};
 });
 await run("ordinary custom draft remains explicit across locale",async({text,switchLanguage,save})=>{
  await text.fill(custom);await switchLanguage();
  assert.equal(await text.inputValue(),custom);
  assert.equal((await save("en-US")).prompt,custom);
  return {keepsExplicitEdit:true};
 });
 await run("deliberate edits ending at the exact old default stay explicit",async({text,switchLanguage,save})=>{
  await text.fill(custom);
  await text.fill(defaults["zh-CN"]);
  await switchLanguage();
  assert.equal(await text.inputValue(),defaults["zh-CN"]);
  assert.equal((await save("en-US")).prompt,defaults["zh-CN"]);
  return {manualDraftMayEqualOldDefaultWithoutFollowingLocale:true};
 });
 await run("deliberate edits equal to the current default by choice",async({text,save})=>{
  await text.fill(custom);
  await text.fill(defaults["zh-CN"]);
  assert.equal((await save("zh-CN")).prompt,mode==="baseline"?"":defaults["zh-CN"]);
  return {chosenLiteralNotSilentlyChangedToBuiltIn:mode==="candidate"};
 });
 await run("explicit reset before the new default is confirmed",async({text,dialog,switchLanguage,save})=>{
  assert.equal(await text.inputValue(),custom);
  await dialog.getByRole("button",{name:"恢复默认",exact:true}).click();
  assert.equal(await text.inputValue(),defaults["zh-CN"]);
  await switchLanguage();
  assert.equal(await text.inputValue(),mode==="baseline"?defaults["zh-CN"]:defaults["en-US"]);
  assert.equal((await save("en-US")).prompt,mode==="baseline"?defaults["zh-CN"]:"");
  return {resetTracksBuiltIn:mode==="candidate"};
 },{prompt:custom});
 await run("explicit reset after changing the display language",async({text,dialog,switchLanguage,save})=>{
  assert.equal(await text.inputValue(),custom);
  await switchLanguage();
  await dialog.getByRole("button",{name:"Restore default",exact:true}).click();
  assert.equal(await text.inputValue(),defaults["en-US"]);
  assert.equal((await save("en-US")).prompt,"");
  return {resetSendsEmpty:true};
 },{prompt:custom});
 await run("opening closing and reopening do not submit the old default",async({text,dialog,page,switchLanguage,patches})=>{
  assert.equal(await text.inputValue(),defaults["zh-CN"]);await switchLanguage();
  await dialog.getByRole("button",{name:"Cancel",exact:true}).click();await dialog.waitFor({state:"detached"});
  await page.getByRole("button",{name:"Prompt settings",exact:true}).click();await text.waitFor();
  assert.equal(await text.inputValue(),defaults["en-US"]);
  await text.fill(custom);await text.press("Escape");await dialog.waitFor({state:"detached"});
  assert.deepEqual(patches,[{locale:"en-US",body:{prompt_locale:"en-US"}}]);
  await page.getByRole("button",{name:"Prompt settings",exact:true}).click();await text.waitFor();
  assert.equal(await text.inputValue(),defaults["en-US"]);
  await dialog.getByRole("button",{name:"Cancel",exact:true}).click();
  assert.equal(patches.filter(p=>Object.hasOwn(p.body,"prompt")).length,0);
  return {promptWrites:0,automaticLanguageOnlyWrites:1,discardedTextCorrectly:true};
 });
 await run("deliberate clearing still restores built-in",async({text,save})=>{
  assert.equal(await text.inputValue(),custom);
  await text.fill("  \n  ");
  assert.equal((await save("zh-CN")).prompt,"");
  return {emptyDraftClears:true};
 },{prompt:custom});
 await run("explicit display language ignores fake system change",async({text,switchLanguage,save,reads})=>{
  await switchLanguage(false);
  assert.equal(await text.inputValue(),defaults["zh-CN"]);
  assert.equal((await save("zh-CN")).prompt,"");
  assert.ok(reads.every(r=>r.locale==="zh-CN"));
  return {noUnrequestedLanguageChange:true};
 },{pref:"zh-CN"});
  assert.deepEqual(unexpectedWrites,[]);
  return {passed:true,mode,scenarios:results,boundary:"All strings fictional; no actual prompt, model, remote API, or OS language change."};
}
