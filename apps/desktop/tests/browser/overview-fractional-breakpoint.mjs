import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { extname, resolve } from "node:path";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const dist = resolve(process.argv[2] ?? "../docs/public/product-demo");
const mode = process.argv[3] ?? "candidate";
assert(["baseline", "candidate"].includes(mode));
const origin = "http://127.0.0.1:19991";
const mime = { ".js":"application/javascript", ".css":"text/css", ".ttf":"font/ttf",
  ".woff":"font/woff", ".woff2":"font/woff2", ".svg":"image/svg+xml", ".png":"image/png",
  ".jpg":"image/jpeg", ".webp":"image/webp", ".ico":"image/x-icon", ".json":"application/json" };
const assets = new Map([["/product-demo/demo/index.html", {
  body:await readFile(resolve(dist,"demo/index.html")),contentType:"text/html",
}]]);
for(const item of await readdir(resolve(dist,"assets"),{withFileTypes:true})){
  assert(item.isFile()&&/^[\w.-]+$/.test(item.name)&&mime[extname(item.name)],"ordinary built demo asset");
  assets.set("/product-demo/assets/"+item.name,{body:await readFile(resolve(dist,"assets",item.name)),contentType:mime[extname(item.name)]});
}
const locales = [
  ["zh-CN","简体中文","概览",["近1小时","近1自然日","近10分钟","近一周","近一个月","自定义"],"刷新"],
  ["en-US","English","Summary",["Last hour","Last calendar day","Last 10 minutes","Last week","Last month","Custom"],"Refresh"],
  ["pt-BR","Português (Brasil)","Visão geral",["Última hora","Último dia civil","Últimos 10 minutos","Última semana","Último mês","Personalizado"],"Atualizar"],
  ["ru-RU","Русский","Сводка",["Последний час","Последний календарный день","Последние 10 минут","Последняя неделя","Последний месяц","Пользовательский"],"Обновить"],
];
const sizes = [[1.1,1099,"gap"],[1.25,1099,"gap"],[1.5,1099,"gap"],[1.75,1099,"gap"],
  [1,1099,"compact"],[1.25,1100,"wide"],[1,1100,"wide"],[1,1440,"wide"]];
const results=[], events={outside:[],nonGet:[],body:[],unknown:[],sockets:[],downloads:[],pageErrors:[],console:[]};
let browserVersion, error=null;
try{
  for(const [scale,width,kind] of sizes){
    const browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE,headless:true,chromiumSandbox:true,
      args:["--disable-background-networking","--force-device-scale-factor="+scale,"--window-size="+width+",900"]});
    browserVersion=browser.version();
    try{
      if(process.env.EXPECTED_CHROMIUM)assert.equal(browserVersion,process.env.EXPECTED_CHROMIUM);
      for(const [locale,language,title,presets,refreshLabel] of locales){
        // No integer viewport emulation: native scale preserves fractional media width.
        const ctx=await browser.newContext({viewport:null,locale,serviceWorkers:"block",acceptDownloads:false});
        const page=await ctx.newPage();page.setDefaultTimeout(8000);
        try{
          page.on("pageerror",e=>events.pageErrors.push(e.message));
          page.on("console",m=>{if(m.type()==="error")events.console.push(m.text())});
          page.on("download",()=>events.downloads.push("blocked"));
          assert(typeof ctx.routeWebSocket==="function","required WebSocket guard");
          await ctx.routeWebSocket(/.*/,s=>{events.sockets.push("blocked");s.close()});
          await ctx.route("**/*",async route=>{
            const req=route.request(),u=new URL(req.url());
            if(u.origin!==origin){events.outside.push("blocked");return route.abort()}
            if(req.method()!=="GET"){events.nonGet.push(req.method()+" "+u.pathname);return route.abort()}
            if(req.postData()!==null){events.body.push(u.pathname);return route.abort()}
            const asset=assets.get(u.pathname);
            if(!asset){events.unknown.push(u.pathname);return route.abort()}
            return route.fulfill(asset);
          });
          // Only a fictional built-demo locale switch, not a management operation.
          await page.goto(origin+"/product-demo/demo/index.html?locale=zh-CN#/settings");
          await page.waitForFunction(()=>document.documentElement.lang==="zh-CN");
          if(locale!=="zh-CN"){
            await page.getByRole("button",{name:"界面语言",exact:true}).click();
            await page.getByRole("option",{name:language,exact:true}).click();
          }
          await page.waitForFunction(l=>document.documentElement.lang===l,locale);
          await page.evaluate(()=>location.hash="/");
          const heading=page.getByRole("main").getByRole("heading",{name:title,exact:true,level:1});
          await heading.waitFor();assert.equal(await heading.count(),1,"actual Overview heading");
          // Heading and page-actions portal mount in separate React commits.
          // Wait for both CSS-alternative control sets to be *attached*,
          // irrespective of visibility/size/hit, before measuring layout.
          const toolbar=page.locator('main div[class*="actionRegion"]');
          await toolbar.locator('button[aria-haspopup="dialog"][aria-pressed]').waitFor({state:"attached"});
          await toolbar.locator("select").waitFor({state:"attached"});
          await toolbar.getByRole("button",{name:refreshLabel,exact:true}).waitFor({state:"attached"});
          await page.waitForFunction(({locale,title,refreshLabel})=>{
            const main=document.querySelector("main"),body=main?.querySelector("h1"),bars=main?.querySelectorAll('div[class*="actionRegion"]'),bar=bars?.[0];
            const custom=bar?.querySelector('button[aria-haspopup="dialog"][aria-pressed]');
            const refresh=[...(bar?.querySelectorAll("button")??[])].find(b=>b.getAttribute("aria-label")===refreshLabel);
            return location.hash==="#/"&&document.documentElement.lang===locale&&body?.textContent.trim()===title&&bars?.length===1&&
              bar.querySelectorAll("select").length===1&&bar.querySelectorAll("button[aria-pressed]").length===6&&
              !!custom&&custom.getAttribute("aria-expanded")==="false"&&!!refresh&&!refresh.disabled;
          },{locale,title,refreshLabel});
          await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))});
          // No range selection, refresh, provider or business control activation.
          const sample=await heading.evaluate((h,{presets,refreshLabel,width})=>{
            const main=h.closest("main"),bars=main?.querySelectorAll('div[class*="actionRegion"]'),bar=bars?.[0],card=bar?.firstElementChild;
            if(bars?.length!==1||!card||!visualViewport)throw Error("actual Overview toolbar and viewport");
            const v=visualViewport, vp={l:0,t:0,r:v.width,b:v.height};
            const rect=e=>{const r=e.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height}};
            const inside=(q,r)=>q.l>=r.l-1.5&&q.r<=r.r+1.5&&q.t>=r.t-1.5&&q.b<=r.b+1.5;
            const visible=n=>n.getClientRects().length>0&&getComputedStyle(n).visibility==="visible"&&!n.closest("[hidden],[inert],[aria-hidden=true]");
            const hit=n=>{const r=rect(n);return n.contains(document.elementFromPoint((r.l+r.r)/2,(r.t+r.b)/2))};
            const tr=rect(h),cr=rect(card),glyphs=[];
            const walker=document.createTreeWalker(h,NodeFilter.SHOW_TEXT);let node;
            while((node=walker.nextNode())){
              let offset=0;
              for(const char of node.textContent){const end=offset+char.length;
                if(!/\s/u.test(char)){const range=document.createRange();range.setStart(node,offset);range.setEnd(node,end);
                  const rs=[...range.getClientRects()],ok=rs.length>0&&rs.every(q=>q.width>0&&q.height>0&&inside({l:q.left,t:q.top,r:q.right,b:q.bottom},vp)&&
                    !bar.contains(document.elementFromPoint((q.left+q.right)/2,(q.top+q.bottom)/2)));
                  glyphs.push({char,ok});}
                offset=end;
              }
            }
            const titleClear=tr.r+4<=cr.l&&inside(tr,vp)&&glyphs.length>0&&glyphs.every(g=>g.ok);
            const controls=[...bar.querySelectorAll("button,select")].filter(visible),selects=controls.filter(n=>n.tagName==="SELECT");
            const refresh=controls.at(-1), rr=refresh&&rect(refresh);
            const refreshState=refresh?{label:refresh.getAttribute("aria-label"),enabled:!refresh.disabled,
              inside:inside(rr,vp)&&inside(rr,cr),hit:hit(refresh),width:rr.w,height:rr.h}:null;
            const refreshOK=!!refreshState&&refreshState.label===refreshLabel&&refreshState.enabled&&refreshState.inside&&refreshState.hit&&rr.w>=24.5&&rr.h>=24.5;
            const allVisibleHit=controls.every(n=>!n.disabled&&hit(n)&&inside(rect(n),vp)&&inside(rect(n),cr));
            const select=selects[0], options=select?[...select.options].map(o=>[o.value,o.textContent.trim()]):null;
            const buttons=selects.length?[]:controls.slice(0,6).map(n=>({text:n.textContent.trim(),pressed:n.getAttribute("aria-pressed"),button:n.tagName==="BUTTON",enabled:!n.disabled}));
            const expectedOptions=["hour","today","ten-minutes","week","month","custom"].map((value,i)=>[value,presets[i]+(i===5?"…":"")]);
            const compact=selects.length===1&&controls.length===2&&select.value==="month"&&JSON.stringify(options)===JSON.stringify(expectedOptions);
            const wide=selects.length===0&&controls.length===7&&buttons.length===6&&buttons.every((b,i)=>b.button&&b.enabled&&b.text===presets[i]&&b.pressed===String(i===4));
            return {locale:document.documentElement.lang,title:h.textContent.trim(),innerWidth,viewportWidth:v.width,visualScale:v.scale,offset:[v.offsetLeft,v.offsetTop],dpr:devicePixelRatio,
              max1099:matchMedia("(max-width: 1099px)").matches,min1100:matchMedia("(min-width: 1100px)").matches,
              gap:matchMedia("(width > 1099px) and (width < 1100px)").matches,complement:matchMedia("not all and (min-width: 1100px)").matches,
              exactInteger:matchMedia("(width: "+width+"px)").matches,titleRect:tr,cardRect:cr,titleClear,
              lostGlyphs:glyphs.filter(g=>!g.ok),refreshState,refreshOK,allVisibleHit,compact,wide,options,buttons,controlCount:controls.length};
          },{presets,refreshLabel,width});
          const common=sample.locale===locale&&sample.title===title&&sample.visualScale===1&&sample.offset.every(x=>x===0)&&Math.abs(sample.dpr-scale)<.001;
          const witness=kind==="gap"?!sample.max1099&&!sample.min1100&&sample.gap&&sample.complement&&sample.viewportWidth>1099&&sample.viewportWidth<1100&&!sample.exactInteger:
            sample.exactInteger&&!sample.gap&&(kind==="compact"?sample.max1099&&!sample.min1100&&sample.complement:!sample.max1099&&sample.min1100&&!sample.complement);
          // A rounded viewport is an environment/setup limitation, never a product RED.
          assert(common&&witness,"native scale/viewport witness: "+JSON.stringify({scale,width,kind,locale,...sample}));
          const healthy=sample.titleClear&&sample.refreshOK&&sample.allVisibleHit;
          const physicalLoss=!sample.titleClear&&sample.lostGlyphs.length>0&&sample.refreshState?.label===refreshLabel&&
            sample.refreshState.enabled&&!sample.refreshState.inside&&!sample.refreshState.hit;
          // On the old #617 head only the four Russian gap scenes have measured
          // physical loss. Other gap locales still expose the wrong wide mode.
          const ok=kind==="gap"&&mode==="baseline"?sample.wide&&!sample.compact&&
            (locale==="ru-RU"?physicalLoss:healthy):healthy&&
            ((kind==="wide")?sample.wide&&!sample.compact:sample.compact&&!sample.wide);
          results.push({scale,width,kind,locale,...sample,healthy,physicalLoss,ok});
        }finally{await ctx.close()}
      }
    }finally{await browser.close()}
  }
}catch(e){error=String(e)}
const complete=results.length===32, safe=Object.values(events).every(a=>a.length===0),gaps=results.filter(s=>s.kind==="gap");
const passing=complete&&safe&&!error&&results.every(s=>s.ok);
console.log(JSON.stringify({mode,browserVersion,complete,boundarySafe:safe,error,events,results,
  qualifiedBaseline:mode==="baseline"&&passing&&gaps.length===16&&gaps.filter(s=>s.physicalLoss).length===4,
  candidatePassed:mode==="candidate"&&passing&&gaps.length===16&&gaps.every(s=>s.compact&&s.healthy),
  scope:"actual static synthetic demo, native fractional CSS viewport verified by matchMedia; no real provider/service, no range or refresh activation, no native OS/WebView/assistive technology claim"},null,2));
process.exitCode=error||!safe||!complete?2:passing?0:1;
