async (_unused,{origin,mode="candidate",createPage})=>{
  const check=(ok,msg,data)=>{if(!ok)throw Error("Fixture precondition: "+msg+(data===undefined?"":" "+JSON.stringify(data)))};
  const host=new URL(origin),norm=x=>String(x??"").replace(/\s+/g," ").trim(),same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  check(host.protocol==="http:"&&host.hostname==="127.0.0.1","Isolated production loopback only");
  // Required DTO fields below are fictional inert values; only the already
  // visible display name and public model_id are examined as row identity.
  // Never connect to a provider, open a detail, or inspect any stored account.
  const modelSpecs=[
    {display:"Fictional shared label",id:"public-model-alpha",hash:"37b93dbc34a6da29"},
    {display:"Fictional shared label",id:"public-model-beta",hash:"df678588c41b9dca"},
    {display:"Fictional unique label",id:"public-model-gamma",hash:"430457b16757bcf5"}
  ];
  const models=modelSpecs.map((x,i)=>({model_hash:x.hash,sort_order:i+1,display_name:x.display,group_name:null,type:"openai",
    base_url:"https://fixture.invalid",use_full_url:false,api_key:"fictional-key-not-real",tooltip_data:"Fictional ordinary model description",
    model_id:x.id,reasoning_effort:null,openai_endpoint:"/v1/responses",openai_extra_params_enabled:false,openai_extra_params:{},
    custom_headers_enabled:false,strip_images:false,custom_headers:{},anthropic_extra_params_enabled:false,anthropic_extra_params:{},
    context_window_tokens:null,max_completion_tokens:null,anthropic_max_tokens:null,anthropic_thinking_effort:null,
    thinking_budget_tokens:null,system_prompt_enabled:false,system_prompt:"",system_prompt_position:"before",
    created_at_ms:100+i,updated_at_ms:100+i}));
  const day=86400000,today=Math.floor(Date.now()/day)*day;
  const zeroOverview={metrics:{llm_calls:0,successful_calls:0,failed_calls:0,token_usage:0,prompt_tokens:0,input_tokens:0,
    cache_read_tokens:0,cache_write_tokens:0,output_tokens:0},model_usage:[],token_usage_granularity:"day",
    token_usage_series:Array.from({length:365},(_,i)=>({bucket_start_ms:today-(364-i)*day,input_tokens:0,cache_read_tokens:0,cache_write_tokens:0,output_tokens:0}))};
  const locales=[{locale:"zh-CN",actions:["测试","编辑","复制","移动","删除"]},
    {locale:"en-US",actions:["Test","Edit","Duplicate","Move","Delete"]}],records=[];
  for(const l of locales){
    const page=await createPage({locale:l.locale});
    await page.setViewportSize({width:1280,height:960});
    const traffic={models:0,channels:0,harness:0,otherGets:0,forbidden:0,unknown:[],nonGet:0,external:0,body:0,sockets:0};
    const fake={"/models":models,"/channels":{selection:{mode:"all"},channels:[]},"/aliases":[],"/aliases/metrics":[],
      "/aliases/settings":{rate_limit_seconds:60,transient_seconds:30,authorization_seconds:600,connect_timeout_seconds:10,first_token_timeout_seconds:60},
      "/overview":zeroOverview,"/llm-calls":[],"/settings/observability":{detailed:false},
      "/settings/ports":{proxy_port:32000,service_port:32001},
      "/settings/token-pricing":{global:{input_per_million:1,output_per_million:2,cache_read_per_million:0,cache_write_per_million:0},models:[]},
      "/harness/cursor/status":{platform:"linux",ca:"ready",configured_models:3,enabled_models:3,integration:"disabled",
        settings_applied:false,proxy_url:null,ca_install_command:"Fictional CA instruction (not executable)"},
      "/plugins":[],"/plugins/runtime":{state:"uninitialized",version:"2.9.6",target:"x86_64-unknown-linux-gnu",phase:null,downloaded_bytes:0,total_bytes:null,error:null},
      "/settings/theme":"default-light","/settings/desktop":{silent_start:false,show_dock_icon:true},
      "/settings/commit":{model_id:"",prompt:"",prompt_locale:l.locale,default_prompt:"Fictional default"}};
    page.on("request",r=>{if(r.method()!=="GET")++traffic.nonGet;if(r.postData()!==null)++traffic.body;if(new URL(r.url()).origin!==host.origin)++traffic.external;});
    check(typeof page.context().routeWebSocket==="function","Production socket guard");
    await page.context().routeWebSocket("**/*",ws=>{++traffic.sockets;ws.close()});
    await page.route(u=>/^\/(?:__byok-api__\/)?api(?:\/|$)/i.test(u.pathname),async r=>{
      const req=r.request(),u=new URL(req.url()),prefix="/__byok-api__/api";
      if(u.origin!==host.origin||!u.pathname.startsWith(prefix+"/")||req.method()!=="GET"||req.postData()!==null){
        ++traffic.forbidden;return r.abort();
      }
      const path=u.pathname.slice(prefix.length);
      if(path==="/settings/theme.js"&&!u.search)return r.fulfill({contentType:"application/javascript",body:'document.documentElement.dataset.themePreference="default-light";'});
      if(!Object.hasOwn(fake,path)||(path==="/llm-calls"?u.search!=="?limit=200":!!u.search)){
        traffic.unknown.push(path);return r.fulfill({status:404,json:{message:"Unknown fictional GET"}});
      }
      if(path==="/models")++traffic.models;else if(path==="/channels")++traffic.channels;else if(path==="/harness/cursor/status")++traffic.harness;else ++traffic.otherGets;
      return r.fulfill({json:fake[path]});
    });
    await page.addInitScript(()=>{
      const a=window.modelRowIdentityAX={activations:0,submits:0,rows:[],buttons:[],nameText:[],idText:[]};
      for(const k of ["click","pointerdown","pointerup","keydown","keyup","beforeinput","input","change","submit"])
        document.addEventListener(k,e=>{++a.activations;if(k==="submit")++a.submits;e.preventDefault();e.stopImmediatePropagation()},{capture:true,passive:false});
    });
    const cdp=await page.context().newCDPSession(page);await cdp.send("Accessibility.enable");
    const backend=async expression=>{
      const r=await cdp.send("Runtime.evaluate",{expression,returnByValue:false});
      check(!r.exceptionDetails&&r.result.objectId,"Exact read-only CDP DOM identity");
      try{return (await cdp.send("DOM.describeNode",{objectId:r.result.objectId})).node.backendNodeId}
      finally{await cdp.send("Runtime.releaseObject",{objectId:r.result.objectId})}
    };
    try{
      await page.goto(new URL("/__byok-api__/#/harness/cursor",origin).href);
      await page.getByRole("heading",{name:"Cursor",exact:true}).waitFor({state:"visible"});
      for(const spec of modelSpecs){
        const id=page.locator("main").getByText(spec.id,{exact:true});
        await id.waitFor({state:"visible"});check(await id.count()===1,"Exact public model identifier");
        await id.evaluate((el,spec)=>{
          const a=window.modelRowIdentityAX,row=el.parentElement,spans=[...row.children].filter(n=>n.tagName==="SPAN");
          const name=spans.find(n=>n.textContent===spec.display),id=spans.find(n=>n.textContent===spec.id);
          const buttons=[...row.querySelectorAll("button")];
          if(!name||id!==el||name.childNodes.length!==1||id.childNodes.length!==1||
            name.firstChild.nodeType!==Node.TEXT_NODE||id.firstChild.nodeType!==Node.TEXT_NODE||
            buttons.length!==5||a.rows.includes(row))throw Error("Actual ordinary row and five action buttons, not outer reorder controls");
          a.rows.push(row);a.buttons.push(buttons);a.nameText.push(name.firstChild);a.idText.push(id.firstChild);
        },{display:spec.display,id:spec.id});
      }
      await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))});
      await page.waitForTimeout(180);
      const dom=await page.evaluate(({specs,labels})=>{
        const a=window.modelRowIdentityAX,txt=n=>String(n?.textContent??"").replace(/\s+/g," ").trim();
        const visible=n=>{
          if(!n?.isConnected)return false;
          for(let p=n;p;p=p.parentElement){const c=getComputedStyle(p);if(p.hidden||p.inert||p.getAttribute("aria-hidden")==="true"||
            c.display==="none"||c.visibility!=="visible"||Number(c.opacity)===0)return false;}
          const r=n.getBoundingClientRect();return r.width>0&&r.height>0&&r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight;
        };
        const fullText=n=>{
          const q=n.getBoundingClientRect(),range=document.createRange();range.selectNodeContents(n);
          const rs=[...range.getClientRects()];return visible(n)&&rs.length>0&&rs.every(r=>r.width>0&&r.height>0&&r.left>=q.left-1&&
            r.right<=q.right+1&&r.top>=q.top-1&&r.bottom<=q.bottom+1)&&n.scrollWidth<=n.clientWidth+1;
        };
        return {locale:document.documentElement.lang,activation:a.activations,submits:a.submits,
          dialogCount:document.querySelectorAll('[role="dialog"],[role="alertdialog"]').length,
          rows:a.rows.map((row,i)=>{
            const n=a.nameText[i].parentElement,id=a.idText[i].parentElement,s=specs[i];
            return {display:txt(n),modelId:txt(id),exact:txt(n)===s.display&&txt(id)===s.id,
              publicLabelsVisible:fullText(n)&&fullText(id),rowConnected:row.isConnected,controls:a.buttons[i].map((b,j)=>{
                const refs=(b.getAttribute("aria-describedby")||"").trim().split(/\s+/).filter(Boolean),targets=refs.map(k=>document.getElementById(k));
                const unique=refs.every(k=>[...document.querySelectorAll("[id]")].filter(x=>x.id===k).length===1);
                const rect=b.getBoundingClientRect(),hit=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
                return {visible:visible(b),hit:b.contains(hit),disabled:b.disabled,sameRow:row.contains(b),label:txt(b),exactLabel:txt(b)===labels[j],
                  refs:refs.length,ownDisplay:targets.includes(n),ownModelId:targets.includes(id),onlyOwn:targets.every(x=>x===n||x===id),unique};
              })};
          })};
      },{specs:modelSpecs.map(x=>({display:x.display,id:x.id})),labels:l.actions});
      check(dom.locale===l.locale&&dom.rows.length===3&&dom.activation===0&&dom.submits===0&&dom.dialogCount===0&&
        dom.rows.every(r=>r.exact&&r.publicLabelsVisible&&r.rowConnected&&r.controls.length===5&&r.controls.every(c=>c.visible&&c.hit&&!c.disabled&&c.sameRow&&c.exactLabel)),
        "Actual three visible ordinary rows and five enabled unactivated action controls",dom);
      const refs=[];
      for(let i=0;i<3;i++){
        const names=[await backend("window.modelRowIdentityAX.nameText["+i+"]"),await backend("window.modelRowIdentityAX.idText["+i+"]")],buttons=[];
        for(let j=0;j<5;j++)buttons.push(await backend("window.modelRowIdentityAX.buttons["+i+"]["+j+"]"));
        refs.push({names,buttons});
      }
      const full=(await cdp.send("Accessibility.getFullAXTree")).nodes,partials=[];
      for(const id of refs.flatMap(r=>[...r.names,...r.buttons])){
        const p=await cdp.send("Accessibility.getPartialAXTree",{backendNodeId:id,fetchRelatives:true});partials.push(...p.nodes);
      }
      const nodes=[...partials,...full],map=new Map(nodes.map(n=>[n.nodeId,n]));
      const exact=id=>nodes.find(n=>n.backendDOMNodeId===id&&!n.ignored)??nodes.find(n=>n.backendDOMNodeId===id);
      const role=n=>n?.role?.value??null;
      const context=(n,id)=>{
        const out=[],seen=new Set();for(let p=map.get(n.parentId);p&&!seen.has(p.nodeId);p=map.get(p.parentId)){
          seen.add(p.nodeId);const named=[p.name?.value,p.description?.value].some(v=>norm(v).includes(id));
          out.push({role:role(p),ignored:p.ignored,hasPublicIdentity:named});
        }return out;
      };
      const identities=refs.map((ref,i)=>{
        const spec=modelSpecs[i],r=dom.rows[i],display=exact(ref.names[0]),model=exact(ref.names[1]);
        const labelsExposed=display?.ignored===false&&model?.ignored===false&&norm(display.name?.value)===spec.display&&norm(model.name?.value)===spec.id;
        const controls=ref.buttons.map((id,j)=>{
          const n=exact(id);check(n,"Exact button AX backend node");
          const name=norm(n.name?.value),description=norm(n.description?.value),ancestors=context(n,spec.id);
          const hasContext=name.includes(spec.id)||description.includes(spec.id)||ancestors.some(p=>!p.ignored&&p.hasPublicIdentity);
          return {role:role(n),ignored:n.ignored,name,description,ancestors,hasContext,
            oldName:name===l.actions[j],correctDescription:description===norm(spec.display+" "+spec.id)&&
              r.controls[j].refs===2&&r.controls[j].ownDisplay&&r.controls[j].ownModelId&&r.controls[j].onlyOwn&&r.controls[j].unique};
        });
        return {display:spec.display,publicId:spec.id,labelsExposed,controls};
      });
      const controlsHealthy=identities.every(r=>r.labelsExposed&&r.controls.every(c=>c.role==="button"&&c.ignored===false&&c.oldName));
      const duplicatePair=identities.slice(0,2),qualified=controlsHealthy&&duplicatePair.every(r=>r.controls.every(c=>!c.hasContext))&&
        duplicatePair[0].controls.every((c,j)=>c.name===duplicatePair[1].controls[j].name&&c.description===duplicatePair[1].controls[j].description);
      const correct=controlsHealthy&&identities.every(r=>r.controls.every(c=>c.hasContext&&c.correctDescription));
      const end=await page.evaluate(()=>({activations:window.modelRowIdentityAX.activations,submits:window.modelRowIdentityAX.submits}));
      const boundarySafe=!traffic.nonGet&&!traffic.external&&!traffic.body&&!traffic.forbidden&&!traffic.sockets&&!traffic.unknown.length&&
        traffic.models>0&&traffic.channels>0&&traffic.harness>0&&end.activations===0&&end.submits===0;
      check(controlsHealthy&&boundarySafe,"Actual exposed row labels, short names and strictly fictional GET boundary",{identities,traffic,end});
      records.push({locale:l.locale,dom,identities,controlsHealthy,boundarySafe,qualified,correct,traffic,end,realOperations:0});
    }finally{await cdp.detach();await page.close();}
  }
  const complete=records.length===2&&records.every(r=>r.identities.length===3),controlsHealthy=complete&&records.every(r=>r.controlsHealthy),
    boundarySafe=complete&&records.every(r=>r.boundarySafe),qualified=controlsHealthy&&boundarySafe&&records.every(r=>r.qualified),
    passed=controlsHealthy&&boundarySafe&&records.every(r=>r.correct);
  return {mode,passed,complete,controlsHealthy,boundarySafe,qualified,decisive:qualified||passed,records,realOperations:0,
    scope:"Actual ordinary model list AX button name and row-local description from existing public labels; two same display names with different ordinary public model IDs plus a unique control. No provider, account, credential/URL disclosure, real history, operation activation or native screen-reader claim."};
}
