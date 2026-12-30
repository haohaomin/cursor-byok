// Isolated test-only local generic Combobox. No application entry, editor,
// discovery, provider, account, settings, store or transport imports.
import { useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Combobox } from "../../src/shared/ui/Select";
import { setRuntimeLocale } from "../../src/i18n/runtime";
import "../../src/styles/globals.scss";

const marker = "combobox-first-match-v1";
const N = 2048;
const values = (revision: number) => Array.from({length:N},(_,i)=>{
  const suffix = i===N-1?"C":i%64===0&&i>=(revision?128:0)?"A":i%64===63?"B":"X";
  return (revision?"new":"row")+"-"+String(i).padStart(4,"0")+"-"+suffix;
});
function requireNeutral() {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(location.origin) ||
      location.pathname!=="/__byok-api__/__fixture_bootstrap__" || location.search || location.hash ||
      document.documentElement.dataset.fixtureBootstrap!==marker || "__TAURI_INTERNALS__" in window ||
      document.querySelector("[data-combo-first-host]")) throw Error("Exact local generic Combobox fixture");
}
function mount() {
  requireNeutral();
  setRuntimeLocale("en-US");
  document.documentElement.lang="en-US";
  document.documentElement.dataset.theme="default-dark";
  const rosters=[values(0),values(1)];
  rosters.forEach(list=>Object.freeze(list));
  const sets=rosters.map(list=>new Set(list));
  const counts=[0,0];
  const descriptor=Object.getOwnPropertyDescriptor(String.prototype,"toLocaleLowerCase");
  if(!descriptor||typeof descriptor.value!=="function"||!descriptor.configurable) throw Error("Exact native lowercase descriptor");
  const native=descriptor.value;
  // This is a fresh isolated page; count only the precise fictional option
  // strings, preserve the native function's behavior and restore its descriptor.
  function counted(this: string,...args: unknown[]) {
    if(typeof this==="string") {
      if(sets[0].has(this)) counts[0]++;
      else if(sets[1].has(this)) counts[1]++;
    }
    return Reflect.apply(native,this,args);
  }
  Object.defineProperty(String.prototype,"toLocaleLowerCase",{...descriptor,value:counted});
  let restored=false;
  const restore=()=>{if(!restored){Object.defineProperty(String.prototype,"toLocaleLowerCase",descriptor);restored=true;}};
  const host=document.createElement("div");
  host.dataset.comboFirstHost="";
  Object.assign(host.style,{margin:"24px",width:"360px"});
  document.body.appendChild(host);
  let revision=0,current="",commits=0,changes:string[]=[],replace:(()=>void)|null=null;
  function Fixture() {
    const [value,setValue]=useState("");
    const [generation,setGeneration]=useState(0);
    useLayoutEffect(()=>{revision=generation;current=value;commits++});
    useLayoutEffect(()=>{replace=()=>flushSync(()=>setGeneration(1));return()=>{replace=null}},[]);
    return <>
      <Combobox value={value} options={rosters[generation]} placeholder="Fictional local catalogue" onChange={next=>{
        if(!["","a","b","c","z"].includes(next)) throw Error("Unexpected nonlocal choice");
        changes.push(next);setValue(next);
      }}/>
      <button type="button" data-combo-first-neighbor="" style={{marginTop:16}}>Fictional next control</button>
    </>;
  }
  const root=createRoot(host);
  try { flushSync(()=>root.render(<Fixture/>)); }
  catch(error) { restore();host.remove();throw error; }
  return {
    snapshot:()=>({revision,value:current,commits,changes:[...changes],counts:[...counts],total:counts[0]+counts[1],size:N,
      instrumented:Object.getOwnPropertyDescriptor(String.prototype,"toLocaleLowerCase")?.value===counted}),
    replace:()=>{if(!replace||revision!==0||current!==""||host.querySelector('[aria-expanded="true"]')) throw Error("Closed empty local catalogue only");replace()},
    dispose:()=>{try{root.unmount();host.remove()}finally{restore()}},
  };
}
requireNeutral();
Object.defineProperty(window,"__comboFirstMount",{value:mount,writable:false,configurable:false});
