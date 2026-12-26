async page => {
  const check=(value,message)=>{if(!value)throw new Error(message);};
  const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const cases=[
    ['zh-CN',false,'账号管理','取消','确认','关闭','此卡片操作可能无法撤销。'],
    ['zh-CN',true,'账号管理','取消','确认','关闭','此卡片操作可能无法撤销。'],
    ['en-US',false,'Manage accounts','Cancel','Confirm',null,'This card action may be irreversible.'],
    ['pt-BR',true,'Gerenciamento de contas','Cancelar','Confirmar',null,'Esta ação no cartão pode ser irreversível.'],
    ['ru-RU',false,'Управление аккаунтами','Отмена','Подтвердить',null,'Это действие с карточкой может быть необратимым.'],
  ];
  const results=[];
  for(const [locale,reversed,manage,cancel,confirm,close,warning] of cases){
    console.log('MULTI CARD CASE',locale,reversed);
    await page.setViewportSize({width:reversed?820:1280,height:860});
    await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html?locale='+locale+'&cardOrder='+reversed+'#/plugins',page.url()).href,{waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:manage,exact:true}).waitFor();
    await page.evaluate(async reversed=>{
      const fixture=window.managerFixture, resource=fixture.plugin.resources[0];
      resource.canRefresh=false;
      const read={id:'inspect-card',displayName:'Synthetic inspect card',description:null,target:'card',destructive:false,automation:null};
      const redeem={id:'redeem-card',displayName:'Synthetic redeem card',description:'Synthetic redeem description',target:'card',destructive:true,automation:null};
      const archive={id:'archive-card',displayName:'Synthetic archive card',description:'Synthetic archive description',target:'card',destructive:true,automation:null};
      resource.actions=[{id:'list-cards',displayName:'Synthetic list cards',description:null,target:'resource',destructive:false,automation:null},...(reversed?[archive,redeem,read]:[read,redeem,archive])];
      const audit=window.multiCardAudit={calls:[],blocked:[],retired:null,hold:null};
      const original=window.fetch;
      const card=(id,title,status)=>({id,title,status,grantedAtMs:null,expiresAtMs:null,fields:[]});
      const cards=()=>[card('card-ready','Synthetic ready card','available'),card('card-expired','Synthetic expired card','expired')];
      const response=cards=>Response.json({title:'Synthetic cards result',description:null,cards});
      window.fetch=(input,init)=>{
        const path=new URL(input instanceof Request?input.url:input,location.href).pathname;
        const method=init?.method||(input instanceof Request?input.method:'GET');
        const action=method==='POST'&&path.match(/\/api\/plugins\/fixture.manager\/resources\/account\/a\/actions\/(list-cards|inspect-card|redeem-card|archive-card)$/)?.[1];
        if(action){
          audit.calls.push({action,body:JSON.parse(init.body||'{}')});
          if(action==='list-cards'||action==='inspect-card') return Promise.resolve(response(cards()));
          if(action==='archive-card') return new Promise(resolve=>{
            audit.hold=()=>resolve(response([card('card-ready','Synthetic ready card','redeemed'),card('card-expired','Synthetic expired card','expired')]));
          });
          return Promise.resolve(Response.json({message:'Synthetic card action refused'},{status:503}));
        }
        if(method!=='GET'){
          audit.blocked.push([method,path]);
          return Promise.resolve(Response.json({message:'Synthetic fixture blocked unexpected write'},{status:403}));
        }
        return original(input,init);
      };
      const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');
      await appStore.refreshPlugins();
    },reversed);
    const calls=()=>page.evaluate(()=>window.multiCardAudit.calls);
    await page.getByRole('button',{name:manage,exact:true}).click();
    const manager=page.getByRole('dialog',{name:/Account refresh fixture/});
    await manager.waitFor();
    const list=manager.getByText('Account a',{exact:true}).locator('../..').getByRole('button',{name:'Synthetic list cards',exact:true});
    try { await list.click({timeout:20000}); } catch(cause) {
      console.log('MULTI CARD MANAGER',await manager.innerText(),JSON.stringify(await page.evaluate(()=>({actions:window.managerFixture.plugin.resources[0].actions,events:window.managerFixture.events}))));
      throw cause;
    }
    const result=page.getByRole('dialog',{name:'Synthetic cards result',exact:true});
    await result.getByText('Synthetic ready card',{exact:true}).waitFor();
    const ready=result.getByText('Synthetic ready card',{exact:true}).locator('../..');
    const expired=result.getByText('Synthetic expired card',{exact:true}).locator('../..');
    const button=(row,action)=>row.getByRole('button',{name:'Synthetic '+action+' card',exact:true});
    const inspect=button(ready,'inspect'), redeem=button(ready,'redeem'), archive=button(ready,'archive');
    for(const row of [ready,expired]){
      const geometry=await row.evaluate(el=>({width:el.clientWidth,scrollWidth:el.scrollWidth,titleWidth:el.querySelector('strong').getBoundingClientRect().width}));
      check(geometry.titleWidth>0&&geometry.scrollWidth<=geometry.width+1,'Multi-action card title collapsed or actions overflow the card: '+JSON.stringify(geometry));
    }
    for(const name of ['inspect','redeem','archive']){
      check(await button(ready,name).count()===1&&await button(ready,name).isEnabled(),locale+': Missing available card action '+name);
      check(await button(expired,name).count()===1&&await button(expired,name).isDisabled(),locale+': Expired card action was enabled or lost '+name);
    }
    const redeemPrompt=page.getByRole('alertdialog',{name:'Synthetic redeem card',exact:true});
    const archivePrompt=page.getByRole('alertdialog',{name:'Synthetic archive card',exact:true});
    await redeem.click(); await redeemPrompt.waitFor();
    await redeemPrompt.getByText(warning,{exact:true}).waitFor();
    check(await redeemPrompt.getByText('Synthetic ready card',{exact:true}).isVisible(),'Redeem confirmation lost exact card');
    check(await redeemPrompt.getByText('Synthetic redeem description',{exact:true}).isVisible(),'Redeem confirmation lost exact action description');
    check((await calls()).length===1,'Opening confirmation invoked a card action');
    await redeemPrompt.getByRole('button',{name:cancel,exact:true}).click();
    await redeemPrompt.waitFor({state:'hidden'});
    await frames();
    check((await calls()).length===1,'Cancel invoked redeem');
    check(await redeem.evaluate(el=>el===document.activeElement),'Cancel lost selected action focus');
    check(await page.evaluate(()=>window.multiCardAudit.blocked.length)===0,'Unexpected non-fixture writes');
    if(locale!=='zh-CN'){
      results.push({locale,reversed,actions:3,cancelled:1,calls:await calls()});
      continue;
    }

    // Independent non-destructive capability must remain direct and target this exact card.
    await inspect.click(); await inspect.waitFor();
    await frames();
    check(!await redeemPrompt.isVisible()&&!await archivePrompt.isVisible(),'Read incorrectly required confirmation');
    check(JSON.stringify((await calls())[1])===JSON.stringify({action:'inspect-card',body:{cardId:'card-ready'}}),'Read action used wrong endpoint or card');

    // Retire one pending destructive action when its descriptor refresh removes it.
    await redeem.click(); await redeemPrompt.waitFor();
    await page.evaluate(async()=>{
      const resource=window.managerFixture.plugin.resources[0];
      window.multiCardAudit.retired=resource.actions.find(action=>action.id==='redeem-card');
      resource.actions=resource.actions.filter(action=>action.id!=='redeem-card');
      const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');
      await appStore.refreshPlugins();
    });
    await redeemPrompt.waitFor({state:'hidden'});
    await result.getByRole('alert').filter({hasText:'来源不可用'}).waitFor();
    check(!await redeem.count()&&(await calls()).length===2,'Retired card action stayed available or was invoked');
    await page.evaluate(async()=>{
      window.managerFixture.plugin.resources[0].actions.push(window.multiCardAudit.retired);
      const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');
      await appStore.refreshPlugins();
    });
    await redeem.waitFor();
    check(!await redeemPrompt.isVisible(),'A retired confirmation revived when its action returned');

    // Cancel one operation and choose another: exact action title, description and body.
    await archive.click();await archivePrompt.waitFor();
    check(await archivePrompt.getByText('Synthetic archive description',{exact:true}).isVisible(),'Archive confirmation inherited redeem description');
    check(await archivePrompt.getByText('Synthetic ready card',{exact:true}).isVisible(),'Archive confirmation lost card identity');
    await archivePrompt.getByRole('button',{name:cancel,exact:true}).click();
    await archivePrompt.waitFor({state:'hidden'});
    check((await calls()).length===2,'Archive cancel invoked the endpoint');
    await archive.click();await archivePrompt.waitFor();
    await archivePrompt.getByRole('button',{name:confirm,exact:true}).click();
    await page.waitForFunction(()=>typeof window.multiCardAudit.hold==='function');
    await archivePrompt.waitFor({state:'hidden'});
    await frames();
    check(JSON.stringify((await calls())[2])===JSON.stringify({action:'archive-card',body:{cardId:'card-ready'}}),'Confirmation invoked wrong card action');
    check((await calls()).length===3,'Pending operation duplicated a request');
    await page.evaluate(()=>window.multiCardAudit.hold());
    for(const name of ['inspect','redeem','archive']){
      await button(ready,name).waitFor();
      check(await button(ready,name).isDisabled(),'Consumed synthetic card stayed actionable');
    }
    check((await calls()).length===3,'Unexpected post-confirmation request');
    check(await page.evaluate(()=>window.multiCardAudit.blocked.length)===0,'Unexpected non-fixture writes');
    results.push({locale,reversed,actions:3,cancelled:2,retired:1,confirmed:1,calls:await calls()});
    await result.getByRole('button',{name:close,exact:true}).click();
    await result.waitFor({state:'hidden'});
  }
  return {passed:true,cases:results,realAccounts:0};
}
