async page => {
  const check = (ok,msg) => { if(!ok) throw Error(msg); };
  const base = new URL('/__byok-api__/tests/browser/model-system-prompt.html#/harness/cursor', page.url()).href;
  const chunks = /\/(?:monaco-editor_editor_editor__api|editor\.api(?:-[\w-]+)?)\.js(?:\?.*)?$/;
  let blocked = 0;
  const errors = [];
  const record = error => errors.push(error.message);
  page.on('pageerror',record);
  await page.route(chunks, async route => { blocked++; await route.fulfill({status:503,contentType:'application/javascript',body:'// Local fixture: editor asset unavailable'}); });
  await page.goto(base); await page.reload();
  await page.getByText('Prompt fixture',{exact:true}).waitFor();
  await page.evaluate(async () => {
    const {appStore} = await import('/__byok-api__/src/shared/store/appStore.ts');
    const model = window.modelPromptFixture.models[0];
    model[model.type==='openai'?'openai_extra_params':'anthropic_extra_params']={temperature:0.75};
    await appStore.refresh();
  });
  const enter = async () => {
    await page.getByRole('button',{name:'编辑',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'编辑模型',exact:true});
    const toggle=dialog.getByRole('switch',{name:/^(OpenAI|Anthropic) 额外参数$/});
    if(await toggle.getAttribute('aria-checked')!=='true') await toggle.click();
    return {dialog,field:toggle.locator('../..')};
  };
  const {dialog,field}=await enter();
  const plain=field.getByRole('textbox',{name:/^(OpenAI|Anthropic) 额外参数$/});
  try { await plain.waitFor({timeout:3500}); }
  catch { throw Error('Editor asset refusals='+blocked+', available parameter fields='+await plain.count()+', unhandled errors='+errors.length); }
  check(blocked>0 && await plain.isEditable() && JSON.parse(await plain.inputValue()).temperature===0.75, 'Original parameter value was not editable after the asset failed');
  await plain.fill('{"temperature":');
  await dialog.getByRole('button',{name:'保存',exact:true}).click();
  check(await dialog.isVisible() && await plain.inputValue()==='{"temperature":' && await page.evaluate(()=>window.modelPromptFixture.saves.length)===0,'Invalid fallback draft was lost or saved');
  await plain.fill('{"temperature":0.25,"label":"local"}');
  await dialog.getByRole('button',{name:'保存',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  const stored=await page.evaluate(()=>{
    const {saves}=window.modelPromptFixture;
    return {count:saves.length,value:saves[0][saves[0].type==='openai'?'openai_extra_params':'anthropic_extra_params']};
  });
  check(stored.count===1 && stored.value.temperature===0.25 && stored.value.label==='local','Fallback data did not reach the model save');
  const reopened=await enter();
  const again=reopened.field.getByRole('textbox',{name:/^(OpenAI|Anthropic) 额外参数$/});
  check(JSON.parse(await again.inputValue()).label==='local','Reopened fallback lost the saved value');
  await reopened.dialog.getByRole('button',{name:'取消',exact:true}).click();
  await page.evaluate(async () => {
    const {showReadOnly}=await import('/__byok-api__/tests/browser/model-json-offline-readonly.tsx');
    const node=document.createElement('div');document.body.append(node);showReadOnly(node);
  });
  const readonly=page.getByRole('textbox',{name:'Read-only fixture JSON',exact:true});
  check((await readonly.inputValue())==='{"note":"display only"}' && !await readonly.isEditable(),'Read-only fallback allowed edits or lost text');
  page.off('pageerror',record);
  check(errors.length===0,'Unhandled editor errors: '+errors.join(', '));
  await page.unroute(chunks);
  await page.reload();
  const healthy=await enter();
  await healthy.field.locator('.monaco-editor .view-lines').waitFor();
  return {passed:true,failedRequests:blocked,invalidWrites:0,validWrites:stored.count,reopened:true,readOnly:true,healthyMonaco:true,unhandled:errors.length};
}
