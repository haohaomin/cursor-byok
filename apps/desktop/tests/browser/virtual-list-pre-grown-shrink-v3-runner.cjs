const {chromium}=require("playwright"),fs=require("fs"),path=require("path"),vm=require("vm");
const [checkPath,distPath]=process.argv.slice(2);
const root=path.resolve(distPath),marker="virtual-list-pre-grown-shrink-v3",boot="/__byok-api__/__fixture_bootstrap__",origin="http://127.0.0.1:19991";
const outer={blocked:[],pageErrors:[],consoleErrors:[],httpErrors:[],requestFailures:[],popups:[],downloads:[],pickers:[],sockets:[]},requested=[];
let b;
(async()=>{
  const files=fs.readdirSync(root,{recursive:true,withFileTypes:true}).filter(f=>f.isFile()).map(f=>path.join(f.parentPath||f.path,f.name));
  const htmls=files.filter(f=>f.endsWith("/"+marker+".html"));
  if(htmls.length!==1)throw Error("Expected one isolated fixture HTML");
  const html=fs.readFileSync(htmls[0],"utf8");
  if(!html.includes('data-fixture-bootstrap="'+marker+'"')||!html.includes('type="module"')||/@vite\/client|@react-refresh|demo\/index\.html/.test(html))throw Error("Invalid generated isolated fixture HTML");
  const map=new Map([[boot,htmls[0]]]);
  for(const f of files){const rel=path.relative(root,f).split(path.sep).join("/");if(rel.startsWith("assets/")&&/\.(js|css|ttf|woff2)$/.test(rel))map.set("/__byok-api__/"+rel,f)}
  for(const m of html.matchAll(/(?:src|href)="(\/__byok-api__\/assets\/[^"]+)"/g))if(!map.has(m[1]))throw Error("Missing generated asset");
  const mime={".html":"text/html",".js":"application/javascript",".css":"text/css",".ttf":"font/ttf",".woff2":"font/woff2"};
  b=await chromium.launch({...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}),headless:true,chromiumSandbox:true});
  const ctx=await b.newContext({serviceWorkers:"block",acceptDownloads:false,viewport:{width:640,height:200}});
  await ctx.route("**/*",async r=>{
    const q=r.request(),u=new URL(q.url()),file=map.get(u.pathname);
    if(u.origin!==origin||u.search||q.method()!=="GET"||q.postData()!==null||!file){outer.blocked.push({method:q.method(),path:u.pathname,origin:u.origin});return r.abort("blockedbyclient")}
    requested.push(u.pathname);return r.fulfill({path:file,contentType:mime[path.extname(file)]||"application/octet-stream"});
  });
  await ctx.routeWebSocket("**/*",ws=>{outer.sockets.push(true);ws.close()});
  const p=await ctx.newPage();
  p.on("pageerror",e=>outer.pageErrors.push(String(e)));p.on("console",m=>{if(m.type()==="error")outer.consoleErrors.push(m.text())});
  p.on("response",r=>{if(r.status()>=400)outer.httpErrors.push({status:r.status(),path:new URL(r.url()).pathname})});
  p.on("requestfailed",r=>outer.requestFailures.push({method:r.request().method(),path:new URL(r.url()).pathname,error:r.failure()?.errorText}));
  p.on("popup",q=>{outer.popups.push(true);void q.close().catch(()=>{})});p.on("download",d=>{outer.downloads.push(true);void d.cancel().catch(()=>{})});
  p.on("filechooser",()=>outer.pickers.push(true));p.on("websocket",()=>outer.sockets.push(true));
  await p.goto(origin+boot,{waitUntil:"load"});
  const check=vm.runInThisContext("("+fs.readFileSync(checkPath,"utf8")+")",{filename:checkPath}),result=await check(p);
  const outerSafe=Object.values(outer).every(a=>a.length===0);
  console.log(JSON.stringify({result,outer,outerSafe,requested,assets:[...map.keys()],browser:b.version()}));
  process.exitCode=!outerSafe||!result.boundarySafe||!result.complete||!result.controlsHealthy||!result.decisive?2:result.passed?0:result.qualifiedAnchorLoss?.length?1:2;
})().catch(e=>{console.error(e.stack);process.exitCode=2}).finally(async()=>{if(b)await b.close()});
