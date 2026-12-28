async page => {
  const check=(ok,msg,d)=>{if(!ok)throw Error("Fixture precondition: "+msg+(d===undefined?"":" "+JSON.stringify(d)))};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const boot=new URL(page.url()),origin=boot.origin,N=2048,marker="combobox-first-match-v1";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&!boot.search&&!boot.hash&&
    await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m&&typeof window.__comboFirstMount==="function"&&
      !document.querySelector("[data-combo-first-host]")&&!("__TAURI_INTERNALS__" in window),marker),"Exact isolated built entry");
  await page.setViewportSize({width:900,height:680});
  const rawDenied=[],pageErrors=[],consoleErrors=[],httpErrors=[],requestFailures=[],popups=[],downloads=[],pickers=[],sockets=[];
  const guard=route=>{const r=route.request(),u=new URL(r.url());
    if(r.method()!=="GET"||r.postData()!==null||u.origin!==origin||u.search||/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)){
      rawDenied.push([r.method(),u.origin,u.pathname]);return route.abort("blockedbyclient")}
    return route.fallback()
  };
  const handlers={pageerror:e=>pageErrors.push(String(e)),console:m=>{if(m.type()==="error")consoleErrors.push(m.text())},
    response:r=>{if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname])},requestfailed:r=>requestFailures.push([r.method(),new URL(r.url()).pathname,r.failure()?.errorText??null]),
    popup:p=>{popups.push(true);void p.close().catch(()=>{})},download:d=>{downloads.push(true);void d.cancel().catch(()=>{})},filechooser:()=>pickers.push(true),websocket:()=>sockets.push(true)};
  for(const [k,v] of Object.entries(handlers))page.on(k,v);
  await page.context().route("**/*",guard);await page.route("**/*",guard);
  await page.evaluate(()=>{
    const b=window.comboFirstAudit={armed:null,events:[],blocked:[],changes:[],fetch:0,xhr:0,socket:0,open:0,clipboard:0,files:0,submits:0,
      originalLower:Object.getOwnPropertyDescriptor(String.prototype,"toLocaleLowerCase")};
    const input=()=>document.querySelector('[data-combo-first-host] [role="combobox"]');
    b.owner=()=>{
      const active=document.activeElement;
      if(active===document.body||active===document.documentElement)return "body";
      if(active===input())return "input";
      if(active===document.querySelector("[data-combo-first-neighbor]"))return "neighbor";
      return "outside";
    };
    const stop=(e,why)=>{b.blocked.push({type:e.type,why});e.preventDefault();e.stopImmediatePropagation()};
    for(const type of ["keydown","keyup"])document.addEventListener(type,e=>{
      const a=b.armed,owner=b.owner(),down=type==="keydown";
      if(!a||!e.isTrusted||e.key!==a.key||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||e.repeat||
        (down&&(owner!==a.start||a.down))||(!down&&(!a.down||owner!==a.end))) return stop(e,"Only exact armed native local key");
      if(down)a.down=true;
      a.events.push({type,key:e.key,owner,trusted:true});
    },true);
    for(const type of ["beforeinput","input"])document.addEventListener(type,e=>{
      const a=b.armed,down=type==="beforeinput",control=input();
      if(!a?.edit||!e.isTrusted||e.target!==control||b.owner()!=="input"||
        e.inputType!==a.edit.type||(e.data??null)!==a.edit.data||
        control.value!==(down?a.edit.before:a.edit.after)||a.events.some(x=>x.type===type))
        return stop(e,"Only expected literal fictional query input");
      a.events.push({type,inputType:e.inputType,data:e.data??null,value:control.value,trusted:true});
    },true);
    document.addEventListener("change",e=>{
      // Only an ordinary final blur of the empty local input can emit change.
      if(!e.isTrusted||e.target!==input()||e.target.value!==""||b.armed?.key!=="Tab")
        return stop(e,"No other field change");
      b.changes.push({trusted:true,value:""});
    },true);
    for(const type of ["pointerdown","pointerup","click","wheel","dblclick","auxclick","contextmenu","copy","cut","paste","drop"])
      document.addEventListener(type,e=>stop(e,"No activation, pointer or clipboard"),{capture:true,passive:false});
    document.addEventListener("submit",e=>{b.submits++;stop(e,"No submission")},true);
    window.fetch=()=>{b.fetch++;return Promise.reject(Error("No transport"))};
    window.XMLHttpRequest=function(){b.xhr++;throw Error("No XHR")};
    window.WebSocket=function(){b.socket++;throw Error("No socket")};
    window.EventSource=function(){b.socket++;throw Error("No event source")};
    window.open=()=>{b.open++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:Object.fromEntries(["readText","writeText","read","write"].map(k=>[k,async()=>{b.clipboard++;throw Error("No clipboard")}]))});
    for(const k of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
      Object.defineProperty(window,k,{configurable:true,value:async()=>{b.files++;throw Error("No picker")}});
    const click=HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){b.files++;return}return click.apply(this,args)};
    const picker=HTMLInputElement.prototype.showPicker;
    if(typeof picker==="function") HTMLInputElement.prototype.showPicker=function(...args){if(this.type==="file"){b.files++;return}return picker.apply(this,args)};
  });
  const frames=()=>page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r))))});
  const snap=()=>page.evaluate(()=>window.comboFirstFixture.snapshot());
  const owner=()=>page.evaluate(()=>window.comboFirstAudit.owner());
  const quiet=async()=>{
    for(let i=0;i<10;i++){await frames();await page.waitForTimeout(80);const a=await snap();await frames();await page.waitForTimeout(80);const b=await snap();
      if(eq(a,b)){check(b.instrumented,"Exact isolated measurement still installed");return b}}
    throw Error("Actual controlled input did not settle");
  };
  const key=async(stage,k,start="input",end="input",edit=null)=>{
    await page.evaluate(({stage,k,start,end,edit})=>{
      const b=window.comboFirstAudit;
      if(b.armed||b.owner()!==start)throw Error("Exact native owner required: "+b.owner());
      b.armed={stage,key:k,start,end,edit,down:false,events:[]};
    },{stage,k,start,end,edit});
    await page.keyboard.press(k);
    const events=await page.evaluate(()=>{
      const b=window.comboFirstAudit,a=b.armed;b.armed=null;b.events.push({stage:a.stage,key:a.key,start:a.start,end:a.end,edit:a.edit,events:a.events});return a.events;
    });
    const principal=events.filter(e=>e.type==="keydown"||e.type==="keyup");
    check(principal.length===2&&principal[0].type==="keydown"&&principal[1].type==="keyup"&&principal.every(e=>e.key===k&&e.trusted)&&
      principal[0].owner===start&&principal[1].owner===end,"Exact trusted key transfer",events);
    const edits=events.filter(e=>e.type==="beforeinput"||e.type==="input");
    check(edit?edits.length===2&&edits[0].type==="beforeinput"&&edits[1].type==="input"&&edits.every(e=>e.trusted):edits.length===0,
      "Exact native fake text receipt",events);
  };
  const source=(revision,i)=>{
    const suffix=i===N-1?"C":i%64===0&&i>=(revision?128:0)?"A":i%64===63?"B":"X";
    return (revision?"new":"row")+"-"+String(i).padStart(4,"0")+"-"+suffix;
  };
  const matches=(revision,q)=>Array.from({length:N},(_,i)=>({value:source(revision,i),original:i}))
    .filter(o=>q===""||o.value.toLowerCase().includes(q));
  const getActive=()=>page.evaluate(()=>{
    const input=document.querySelector('[data-combo-first-host] [role="combobox"]'),id=input?.getAttribute("aria-activedescendant"),
      list=input?.getAttribute("aria-controls")?document.getElementById(input.getAttribute("aria-controls")):null,
      row=id?document.getElementById(id):null;
    if(!input||!row||!list||!list.contains(row))return null;
    const r=row.getBoundingClientRect(),v=list.getBoundingClientRect();
    return {value:row.textContent.trim(),index:Number(row.closest("[data-index]")?.dataset.index??-1),role:row.getAttribute("role"),
      selected:row.getAttribute("aria-selected"),active:row.getAttribute("data-active"),inputValue:input.value,
      expanded:input.getAttribute("aria-expanded"),owner:document.activeElement===input,
      connected:row.isConnected,documentFocused:document.hasFocus(),mounted:list.querySelectorAll('[role="option"]').length,
      fullyVisible:r.width>0&&r.height>0&&r.top>=Math.max(0,v.top)-1&&r.bottom<=Math.min(innerHeight,v.bottom)+1&&r.left>=0&&r.right<=innerWidth+1,
      centerHit:row.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))};
  });
  const active=async (expected,index,q)=>{
    await page.waitForFunction(({value,index})=>{
      const input=document.querySelector('[data-combo-first-host] [role="combobox"]'),id=input?.getAttribute("aria-activedescendant"),row=id?document.getElementById(id):null;
      return row?.textContent.trim()===value&&Number(row.closest("[data-index]")?.dataset.index??-1)===index;
    },{value:expected.value,index},{timeout:10000});
    await quiet();
    const r=await getActive();
    check(r&&r.value===expected.value&&r.index===index&&r.role==="option"&&r.selected==="false"&&r.active==="true"&&r.inputValue===q&&
      r.expanded==="true"&&r.owner&&r.connected&&r.documentFocused&&r.fullyVisible&&r.centerHit&&r.mounted>0&&r.mounted<N,
      "Exact active descendant of the actual virtual matching list",{q,index,expected,r});
    return r;
  };
  const empty=async()=>{
    await page.waitForFunction(()=>{
      const input=document.querySelector('[data-combo-first-host] [role="combobox"]'),
        list=input?.getAttribute("aria-controls")?document.getElementById(input.getAttribute("aria-controls")):null;
      return input?.value==="z"&&input.getAttribute("aria-expanded")==="true"&&!input.hasAttribute("aria-activedescendant")&&list?.querySelectorAll('[role="option"]').length===0&&document.activeElement===input&&document.hasFocus();
    });
    await quiet();
    const r=await page.evaluate(()=>{
      const input=document.querySelector('[data-combo-first-host] [role="combobox"]'),id=input?.getAttribute("aria-controls"),list=id?document.getElementById(id):null;
      return {inputValue:input?.value,expanded:input?.getAttribute("aria-expanded")==="true",activeDescendant:input?.getAttribute("aria-activedescendant"),
        options:list?.querySelectorAll('[role="option"]').length,owner:document.activeElement===input?"input":"other",documentFocused:document.hasFocus()};
    });
    check(r.inputValue==="z"&&r.expanded&&r.activeDescendant===null&&r.options===0&&r.owner==="input"&&r.documentFocused,"Actual no-match result",r);
    return r;
  };
  const closed=async expectOwner=>{
    await page.waitForFunction(()=>{
      const input=document.querySelector('[data-combo-first-host] [role="combobox"]');
      return input?.getAttribute("aria-expanded")==="false"&&!input.hasAttribute("aria-activedescendant")&&document.querySelectorAll('[role="listbox"]').length===0;
    });
    check(await owner()===expectOwner,"Actual closed local popup owner");
  };
  const records=[];
  let initial,focusedInitial,beforeReplace,replaced,final;
  try {
    check(await owner()==="body","Fresh neutral native tab");
    await page.evaluate(()=>{window.comboFirstFixture=window.__comboFirstMount()});
    initial=await quiet();
    check(initial.revision===0&&initial.value===""&&initial.size===N&&initial.commits>=1&&initial.total===0&&initial.changes.length===0,"Actual initial closed fake catalogue",initial);
    await key("initial-tab","Tab","body","input");
    const full=matches(0,"");
    const first=await active(full[0],0,"");
    check(!(await page.getByRole("option",{name:full[N-1].value,exact:true}).count()),"Terminal option initially virtualized");
    focusedInitial=await quiet();
    check(focusedInitial.total===0&&focusedInitial.changes.length===0,"Empty query has no option lowercasing",focusedInitial);
    await key("initial-wrap-last","ArrowUp");
    const last=await active(full[N-1],N-1,"");
    await key("initial-wrap-first","ArrowDown");
    await active(full[0],0,"");
    check((await quiet()).total===0,"Empty query keyboard navigation does not perform option lowercase work",{first,last});

    const visit=async (revision,q)=>{
      const prior=await quiet(),matching=matches(revision,q),firstVisit=matching.length?matching[0].original+1:N;
      check(prior.revision===revision&&prior.value===""&&await owner()==="input","Current local query starts empty",prior);
      await key("query-"+revision+"-"+q,q,"input","input",{type:"insertText",data:q,before:"",after:q});
      const first=matching.length?await active(matching[0],0,q):await empty();
      const entered=await quiet();
      check(entered.value===q&&entered.revision===revision&&entered.changes.length===prior.changes.length+1&&entered.changes.at(-1)===q&&
        entered.counts[1-revision]===prior.counts[1-revision]&&entered.total>=prior.total,"Native controlled input accepted and whole event counted",entered);
      const navigation=[];
      if(matching.length){
        const indices=matching.length>1?[1,0,matching.length-1,0]:[0,0];
        const keys=matching.length>1?["ArrowDown","ArrowUp","ArrowUp","ArrowDown"]:["ArrowDown","ArrowUp"];
        for(let i=0;i<indices.length;i++){await key("nav-"+revision+"-"+q+"-"+i,keys[i]);navigation.push(await active(matching[indices[i]],indices[i],q))}
      }else{
        for(const k of ["ArrowDown","ArrowUp"]){await key("no-match-"+k,k);navigation.push(await empty())}
      }
      const afterNavigation=await quiet();
      check(eq(afterNavigation.counts,entered.counts)&&eq(afterNavigation.changes,entered.changes),"Navigation does not refilter or select",afterNavigation);
      await key("clear-"+revision+"-"+q,"Backspace","input","input",{type:"deleteContentBackward",data:null,before:q,after:""});
      const restoredFirst=await active(matches(revision,"")[0],0,""),reset=await quiet();
      check(reset.value===""&&reset.revision===revision&&eq(reset.counts,entered.counts)&&reset.changes.length===entered.changes.length+1&&reset.changes.at(-1)==="",
        "Clear restores complete current catalogue without option lowercasing",reset);
      return {revision,query:q,matchingCount:matching.length,firstVisit,prior,entered,afterNavigation,reset,first,navigation,restoredFirst,
        wholeInputReads:entered.total-prior.total,oldExpected:2*N,newExpected:N+firstVisit};
    };
    for(const q of ["a","b","c","z"])records.push(await visit(0,q));
    await key("before-replace-escape","Escape");
    await closed("input");
    beforeReplace=await quiet();
    await page.evaluate(()=>window.comboFirstFixture.replace());
    replaced=await quiet();
    check(replaced.revision===1&&replaced.value===""&&replaced.commits>beforeReplace.commits&&eq(replaced.counts,beforeReplace.counts)&&
      eq(replaced.changes,beforeReplace.changes)&&await owner()==="input","Accepted new fictional roster while closed",replaced);
    records.push(await visit(1,"a"));
    await key("final-escape","Escape");
    await closed("input");
    await key("final-natural-tab","Tab","input","neighbor");
    await closed("neighbor");
    final=await quiet();
    check(final.revision===1&&final.value===""&&eq(final.changes,["a","","b","","c","","z","","a",""])&&
      final.counts[0]===replaced.counts[0]&&final.total===records.reduce((sum,r)=>sum+r.wholeInputReads,0),
      "Whole scenario reconciles actual native input, no retired data, no selection",final);
  } finally {
    await page.evaluate(()=>{if(window.comboFirstFixture){window.comboFirstFixture.dispose();delete window.comboFirstFixture;}}).catch(()=>{});
    await frames();
    await page.unroute("**/*",guard);await page.context().unroute("**/*",guard);
    for(const [k,v] of Object.entries(handlers))page.off(k,v);
  }
  const boundary=await page.evaluate(()=>{
    const b=window.comboFirstAudit,d=Object.getOwnPropertyDescriptor(String.prototype,"toLocaleLowerCase"),o=b.originalLower;
    return {events:b.events,blocked:b.blocked,changes:b.changes,armed:!!b.armed,fetch:b.fetch,xhr:b.xhr,socket:b.socket,open:b.open,clipboard:b.clipboard,
      files:b.files,submits:b.submits,descriptorRestored:d?.value===o?.value&&d?.enumerable===o?.enumerable&&d?.configurable===o?.configurable&&d?.writable===o?.writable,
      disposed:!document.querySelector("[data-combo-first-host]")&&document.querySelectorAll('[role="listbox"]').length===0};
  });
  const complete=records.length===5,controlsHealthy=complete&&records.every(r=>r.matchingCount===({a:r.revision?30:32,b:31,c:1,z:0}[r.query])),
    boundarySafe=[rawDenied,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers,sockets].every(a=>a.length===0)&&
      !boundary.blocked.length&&!boundary.armed&&boundary.descriptorRestored&&boundary.disposed&&
      [boundary.fetch,boundary.xhr,boundary.socket,boundary.open,boundary.clipboard,boundary.files,boundary.submits].every(x=>x===0);
  const qualifiedFirstMatchWaste=controlsHealthy&&boundarySafe&&records.every(r=>r.wholeInputReads===r.oldExpected)&&final.total===20480;
  const correct=controlsHealthy&&boundarySafe&&records.every(r=>r.wholeInputReads===r.newExpected)&&final.total===14530;
  return {passed:correct,complete,controlsHealthy,boundarySafe,decisive:qualifiedFirstMatchWaste||correct,qualifiedFirstMatchWaste,
    initial,focusedInitial,records,beforeReplace,replaced,final,boundary,rawDenied,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers,sockets,realOperations:0,
    scope:"Actual generic standalone Combobox, native fictional text/keyboard only, 2048 immutable strings, first and full result order controls, exact active descendants and local roster replacement. Whole input event lowercasing of exact fictional option strings, including unchanged filtered render; not latency/total CPU. No discovery, provider, account, app or transport."};
}
