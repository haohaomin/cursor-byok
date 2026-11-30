import type { PluginContext, NetworkResponse } from "cursor-byok:plugin";
import { codexDeviceOAuth } from "./oauth.ts";
const session = {deviceAuthId:"synthetic-device",userCode:"TEST-CODE"};
function response(status:number,body:unknown):NetworkResponse {return {status,headers:{},body:JSON.stringify(body)};}
function context(fetch:PluginContext["network"]["fetch"],signal=new AbortController().signal):PluginContext {
 return {signal,network:{fetch,stream:()=>{throw new Error("unexpected stream");}}};
}
function equal(actual:unknown,expected:unknown) {if(actual!==expected)throw new Error(`Expected ${expected}, observed ${actual}`);}
Deno.test("cancellation must not retry device token request",async()=>{
 let calls=0;const abort=new AbortController();
 try {await codexDeviceOAuth.poll(session,context(()=>{calls++;abort.abort();return Promise.reject(new DOMException("cancelled","AbortError"));},abort.signal));}catch {}
 equal(calls,1);
});
Deno.test("explicit access_denied must terminate even on HTTP 403",async()=>{
 const result=await codexDeviceOAuth.poll(session,context(()=>Promise.resolve(response(403,{error:"access_denied"}))));
 equal(result.status,"denied");
});
Deno.test("HTTP error with access_token must not complete authorization",async()=>{
 const result=await codexDeviceOAuth.poll(session,context(()=>Promise.resolve(response(401,{access_token:"synthetic-access-token",refresh_token:"synthetic-refresh-token"}))));
 equal(result.status,"failed");
});
Deno.test("authorization code exchange must reject non-success HTTP status",async()=>{
 let calls=0;
 const result=await codexDeviceOAuth.poll(session,context(()=>Promise.resolve(++calls===1?response(200,{authorization_code:"synthetic-code",code_verifier:"synthetic-verifier"}):response(401,{access_token:"synthetic-access-token",refresh_token:"synthetic-refresh-token"}))));
 equal(result.status,"failed");equal(calls,2);
});
