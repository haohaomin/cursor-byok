// No real write, no credentials, no confirmation: open and abandon a fake dialog.
async page => {
  const results=[];
  for(const kind of ["delete","rotate"]){
    const fixture=new URL("/__byok-api__/tests/browser/aliases.html",page.url());
    fixture.searchParams.set("locale","zh-CN");fixture.searchParams.set("case",kind);fixture.hash="/model-groups";
    await page.setViewportSize({width:820,height:700});
    await page.goto(fixture.href,{waitUntil:"domcontentloaded",timeout:90000});
    await page.locator('html[lang="zh-CN"]').waitFor({state:"attached",timeout:60000});
    await page.evaluate(()=>{
      const prior=window.fetch;
      const audit={reads:0,configs:0,denied:0};
      window.syntheticMcpAbandon=audit;
      window.fetch=async(input,init)=>{
        const path=new URL(typeof input==="string"?input:input instanceof URL?input.href:input.url,location.href).pathname;
        const method=init?.method||(input instanceof Request?input.method:"GET");
        if(path==="/__byok-api__/api/mcp" && method==="GET"){
          audit.reads++;
          return Response.json({revision:"synthetic-abandon",enabled:true,backends:[{id:"fiction-1",name:"Inert MCP example",url:"https://fixture.invalid/mcp",enabled:false,has_token:false}]});
        }
        if(path==="/__byok-api__/api/mcp/config"&&method==="GET"){
          audit.configs++;
          return Response.json({fixtureOnly:"inert-no-key"});
        }
        if(path.startsWith("/__byok-api__/api/mcp")||method!=="GET"){
          audit.denied++;
          return Response.json({message:"Synthetic abandonment forbids all operations"}, {status:400});
        }
        return prior(input,init);
      };
      location.hash="/mcp";
    });
    const row=page.getByText("Inert MCP example",{exact:true}).locator("..");
    await row.waitFor();
    let dialog;
    if(kind==="delete"){
      await row.locator("button").filter({hasText:/^删除$/}).click();
      dialog=page.getByRole("alertdialog",{name:"删除 MCP 后端？",exact:true});
    }else{
      await page.getByRole("button",{name:"连接配置",exact:true}).click();
      const config=page.getByRole("dialog",{name:"连接 MCP 网关",exact:true});
      await config.waitFor();
      await config.getByRole("button",{name:"重置网关密钥",exact:true}).click();
      dialog=page.getByRole("alertdialog",{name:"重置网关密钥？",exact:true});
    }
    await dialog.waitFor();
    await dialog.locator(":focus").waitFor();
    const before=await page.evaluate(()=>({hash:location.hash,dialogs:document.querySelectorAll('[role=alertdialog],[role=dialog]').length,focus:document.activeElement?.closest('[role=alertdialog],[role=dialog]')?.getAttribute("role")}));
    await page.goBack();
    await page.waitForFunction(()=>location.hash==="#/model-groups",null,{timeout:90000});
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const after=await page.evaluate(()=>{
      const ds=[...document.querySelectorAll('[role=alertdialog],[role=dialog]')];
      return {hash:location.hash,dialogs:ds.length,visible:ds.filter(d=>d.getClientRects().length>0&&getComputedStyle(d).visibility!=="hidden"&&getComputedStyle(d).display!=="none").length, maskHit:ds.some(d=>d.parentElement.contains(document.elementFromPoint(20,innerHeight/2))),
       text:ds.map(d=>d.querySelector("header")?.innerText),focus:document.activeElement?.closest('[role=alertdialog],[role=dialog]')?.getAttribute("role"),
       controls:ds.map(d=>[...d.querySelectorAll("footer button")].map(b=>({text:b.textContent,disabled:b.disabled}))),audit:window.syntheticMcpAbandon};
    });
    await page.goForward();
    await page.waitForFunction(()=>location.hash==="#/mcp",null,{timeout:90000});
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const revisited=await page.evaluate(()=>({hash:location.hash,dialogs:document.querySelectorAll('[role=alertdialog],[role=dialog]').length,audit:window.syntheticMcpAbandon}));
    let freshOpened=false, freshClosed=false;
    if(revisited.dialogs===0){
      if(kind==="delete"){
        await row.locator("button").filter({hasText:/^删除$/}).click();
      }else{
        await page.getByRole("button",{name:"连接配置",exact:true}).click();
        const config=page.getByRole("dialog",{name:"连接 MCP 网关",exact:true});
        await config.waitFor();
        await config.getByRole("button",{name:"重置网关密钥",exact:true}).click();
      }
      await dialog.waitFor();
      freshOpened=await dialog.getByRole("button",{name:"确认",exact:true}).isEnabled();
      await dialog.getByRole("button",{name:"取消",exact:true}).click();
      await dialog.waitFor({state:"hidden"});
      freshClosed=await page.evaluate(()=>document.querySelectorAll('[role=alertdialog],[role=dialog]').length===0&&window.syntheticMcpAbandon.denied===0);
    }
    results.push({kind,before,after,revisited,freshOpened,freshClosed});
  }
  const invalid=results.filter(r=>r.before.dialogs!==1||r.before.focus!=="alertdialog"||r.after.dialogs!==0||r.after.visible!==0||r.after.maskHit||r.after.focus||r.revisited.dialogs!==0||r.revisited.audit.denied!==0||!r.freshOpened||!r.freshClosed);
  if(invalid.length)throw new Error("Inactive MCP destructive confirmation survives: "+JSON.stringify(invalid));
  return {passed:true,results};
}
