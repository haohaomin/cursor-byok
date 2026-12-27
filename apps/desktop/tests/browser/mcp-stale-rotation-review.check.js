// Inert synthetic configuration revisions only. Every rotation PUT is rejected.
// A delayed settings GET must not turn an old review into authorization for a new revision.
async page => {
  const origin=new URL(page.url()).origin;
  const root=new URL('/__byok-api__/tests/browser/mcp.html?locale=zh-CN#/model-groups',origin);
  const conflict='MCP settings changed; reload settings before saving again';
  const conflictText='MCP 配置已变更，请刷新后再试。';
  const refused='Synthetic inert rotation refused';
  let network=0;
  await page.route(url=>url.pathname.startsWith('/__byok-api__/api/')||(/^https?:$/.test(url.protocol)&&url.origin!==origin),r=>{network++;return r.abort();});
  const frame=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const config=page.getByRole('dialog',{name:'连接 MCP 网关',exact:true});
  const confirmation=page.getByRole('alertdialog',{name:'重置网关密钥？',exact:true});
  const yes=confirmation.getByRole('button',{name:'确认',exact:true});
  const no=confirmation.getByRole('button',{name:'取消',exact:true});
  const alert=confirmation.getByRole('alert');
  const refresh=page.getByRole('button',{name:'刷新',exact:true});
  const openConfig=async expected=>{
    await page.getByRole('button',{name:'连接配置',exact:true}).click();
    await config.waitFor();
    const expectedText=JSON.stringify({fixtureOnly:expected},null,2);
    if(await config.getByRole('textbox',{name:'MCP 连接配置'}).inputValue()!==expectedText)
      throw Error('Wrong inert config review');
  };
  const openRotate=async()=>{
    await config.getByRole('button',{name:'重置网关密钥',exact:true}).click();
    await confirmation.waitFor();await config.waitFor({state:'hidden'});
  };
  const inspect=()=>page.evaluate(()=>{
    const p=window.mcpStaleRotationProbe;
    return {revision:p.settings.revision,reads:p.reads,configs:p.configs,attempts:p.attempts,
      releases:p.releases,consumed:p.consumed,denied:p.denied,deniedEvents:p.deniedEvents,held:!!p.release};
  });
  const release=async changed=>{
    await page.evaluate(()=>window.mcpStaleRotationProbe.release());
    await page.waitForFunction(()=>window.mcpStaleRotationProbe.releases===1);
    if(changed)await page.getByText('Inert changed backend',{exact:true}).waitFor({state:'attached'});
    await frame();
  };
  const checks={},observations={};
  for(const mode of ['changed-after-confirm','changed-before-confirm','unchanged-control']){
    const changed=mode!=='unchanged-control';
    const entry=new URL(root.href);entry.searchParams.set('staleRotateMode',mode);
    await page.goto(entry.href,{waitUntil:'domcontentloaded'});
    await page.getByRole('link',{name:'MCP 网关',exact:true}).waitFor();
    await page.evaluate(({changed,conflict,refused})=>{
      const previous=window.fetch;
      const backend={id:'inert-only',name:'Inert reviewed backend',url:'https://fixture.invalid/mcp',enabled:true,has_token:false};
      const p=window.mcpStaleRotationProbe={
        settings:{revision:'inert-before-review',enabled:true,backends:[backend]},
        reads:0,configs:0,attempts:[],consumed:0,denied:0,deniedEvents:[],releases:0,hold:false,release:null,
      };
      window.fetch=async(input,init)=>{
        const url=new URL(input instanceof Request?input.url:input,location.href);
        const method=init?.method||(input instanceof Request?input.method:'GET');
        const path=url.pathname;
        if(url.origin!==location.origin){p.denied++;p.deniedEvents.push([method,url.origin,path]);return Response.json({message:'External request blocked'},{status:405});}
        if(path==='/__byok-api__/api/mcp'&&method==='GET'){
          p.reads++;
          if(p.hold){
            p.hold=false;
            return new Promise(resolve=>{
              p.release=()=>{
                p.release=null;
                if(changed)p.settings={...p.settings,revision:'inert-after-read',backends:[{...backend,name:'Inert changed backend'}]};
                p.releases++;resolve(Response.json(p.settings));
              };
            });
          }
          return Response.json(p.settings);
        }
        if(path==='/__byok-api__/api/mcp/config'&&method==='GET'){
          p.configs++;
          return Response.json({fixtureOnly:p.settings.revision});
        }
        if(path==='/__byok-api__/api/mcp'&&method==='PUT'){
          const body=JSON.parse(String(init.body));
          const expected=body.rotate_token===true&&body.enabled===true&&typeof body.revision==='string'&&
            Array.isArray(body.backends)&&body.backends.length===1&&
            body.backends[0].id===backend.id&&!Object.hasOwn(body.backends[0],'token');
          if(!expected){p.denied++;p.deniedEvents.push([method,path,"invalid body shape"]);}
          const status=expected?(body.revision===p.settings.revision?503:409):405;
          p.attempts.push({revision:body.revision,status,expected});
          // No PUT can change fixture settings or create credentials.
          const res=Response.json({message:status===409?conflict:refused},{status});
          const read=res.text.bind(res);
          res.text=async()=>{const body=await read();p.consumed++;return body;};
          return res;
        }
        if(method!=='GET'||path.startsWith('/__byok-api__/api/mcp')){
          p.denied++;p.deniedEvents.push([method,path]);return Response.json({message:'Unexpected fixture request blocked'},{status:405});
        }
        return previous(input,init);
      };
    },{changed,conflict,refused});
    await page.getByRole('link',{name:'MCP 网关',exact:true}).click();
    await page.getByText('Inert reviewed backend',{exact:true}).waitFor();
    await page.evaluate(()=>{window.mcpStaleRotationProbe.hold=true;});
    await refresh.click();
    await page.waitForFunction(()=>!!window.mcpStaleRotationProbe.release);
    await openConfig('inert-before-review');
    if(mode==='changed-before-confirm')await release(true);
    await openRotate();
    if(mode!=='changed-before-confirm')await release(changed);
    checks[mode+'FreshReviewBeforeAttemptEmpty']=await alert.count()===0;
    await yes.click();await alert.waitFor();await frame();
    observations[mode]=await inspect();
    const message=await alert.innerText();
    observations[mode].message=message;
    if(changed){
      checks[mode+'RejectsUnreviewedRevisionLocally']=observations[mode].attempts.length===0&&message===conflictText&&await yes.isEnabled();
    }else{
      checks[mode+'AllowsReviewedRevision']=observations[mode].attempts.length===1&&
        observations[mode].attempts[0].revision==='inert-before-review'&&
        observations[mode].attempts[0].status===503&&message===refused&&await yes.isEnabled();
    }
    await no.click();await confirmation.waitFor({state:'hidden'});
    checks[mode+'CancelDoesNotWrite']=sameAttempts(observations[mode],await inspect());
    if(changed){
      const before=(await inspect()).attempts.length;
      await openConfig('inert-after-read');await openRotate();
      checks[mode+'FreshExportStartsClean']=await alert.count()===0;
      await yes.click();await alert.waitFor();await frame();
      const fresh=observations[mode+'Fresh']=await inspect();
      checks[mode+'FreshReviewAllowsOneRefusedWrite']=fresh.attempts.length===before+1&&
        fresh.attempts.at(-1).revision==='inert-after-read'&&fresh.attempts.at(-1).status===503&&await alert.innerText()===refused;
      await no.click();await confirmation.waitFor({state:'hidden'});
    }
    const end=await inspect();
    checks[mode+'OnlyRefusedSyntheticOperations']=end.denied===0&&!end.held&&end.consumed===end.attempts.length&&
      end.attempts.every(a=>a.expected&&a.status>=400)&&end.revision===(changed?'inert-after-read':'inert-before-review');
  }
  function sameAttempts(a,b){return JSON.stringify(a.attempts)===JSON.stringify(b.attempts);}
  checks.noActualTransport=network===0;
  return {passed:Object.values(checks).every(Boolean),checks,observations,network,boundary:'Pure inert revisions and export containing no key; every possible rotation PUT rejected; no actual reset or provider'};
}
