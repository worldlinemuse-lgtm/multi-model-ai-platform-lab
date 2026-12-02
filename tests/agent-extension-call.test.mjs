// Agent tool exposure for installed extensions (extension orchestrator S5).
// agent-executor.js imports sandbox.js, which touches window at module
// scope, so the browser globals are stubbed before the dynamic import.
// The real Worker run is covered by the browser suite (Run 4) and the
// live demo; here the sandbox runner is substituted through the ctx
// test seam (same pattern as ctx.fetchImpl), and the tests assert the
// driver code the executor hands it. Code execution itself stays in the
// browser suite.
globalThis.window={addEventListener:()=>{},removeEventListener:()=>{}};
globalThis.document={body:{},createElement:()=>({setAttribute:()=>{},style:{}})};
import test from 'node:test';
import assert from 'node:assert/strict';
import {freshState} from '../src/core.js';
import {addExtension,getExtension,fetchExtensionEntry,MAX_EXTENSION_ENTRY_CHARS} from '../src/extensions.js';
const {createAgentExecutor,extensionDriverCode}=await import('../src/agent-executor.js');

const SHA1='a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0';
const ENTRY_CODE=`async function main(input){const t=String(input??'');const w=t.trim()?t.trim().split(/\\s+/):[];return {words:w.length,chars:t.length};}`;
const MANIFEST_TEXT=JSON.stringify({id:'text-tools',name:'Text Tools',version:'0.1.0',provides:['B15'],entry:'text-tools.js',description:'Word statistics.'});

function stubFetch(routes){
 const seen=[];
 const f=async(url)=>{
  seen.push(String(url));
  const hit=routes[String(url)];
  if(!hit)return {ok:false,status:404,headers:{get:()=>null},json:async()=>({message:'Not Found'}),text:async()=>('Not Found')};
  return {ok:hit.status<400,status:hit.status,headers:{get:()=>null},json:async()=>hit.json,text:async()=>hit.text??''};
 };
 f.seen=seen;return f;
}
function entryRoutes(code=ENTRY_CODE){
 return {
  [`https://raw.githubusercontent.com/acme/text-tools/${SHA1}/text-tools.js`]:{status:200,text:code},
  [`https://raw.githubusercontent.com/acme/text-tools/${SHA1}/mm-extension.json`]:{status:200,text:MANIFEST_TEXT},
 };
}
function stateWith(entry,overrides={}){
 const s=freshState();
 addExtension(s,{id:'text-tools',repo:'acme/text-tools',commit:SHA1,provides:['B15'],installedBy:'operator',installedAt:'2026-12-02T12:00:00.000Z',enabled:true,...(entry===undefined?{}:{entry}),...overrides});
 return s;
}
const call=(id)=>({id});

// --- driver code (agent-executor.js) ---
test('extensionDriverCode passes the input as JSON and awaits main()',()=>{
 const driver=extensionDriverCode(ENTRY_CODE,'he"llo\nworld');
 assert.match(driver,/const __mmExtensionInput="he\\"llo\\nworld"/);
 assert.ok(driver.includes(ENTRY_CODE),'driver must run the entry source');
 assert.match(driver,/typeof main!=='function'/);
 assert.match(driver,/await main\(__mmExtensionInput\)/);
 assert.match(driver,/console\.log\(JSON\.stringify\(await main/);
});
test('extensionDriverCode defaults a missing input to an empty string',()=>{
 assert.match(extensionDriverCode(ENTRY_CODE,undefined),/const __mmExtensionInput=""/);
});

// --- entry fetch (extensions.js) ---
test('fetchExtensionEntry uses the stored entry path with one raw fetch',async()=>{
 const fetchImpl=stubFetch(entryRoutes());
 const out=await fetchExtensionEntry(stateWith('text-tools.js'), 'text-tools',{fetchImpl});
 assert.equal(out.id,'text-tools');
 assert.equal(out.entry,'text-tools.js');
 assert.equal(out.code,ENTRY_CODE);
 assert.deepEqual(fetchImpl.seen,[`https://raw.githubusercontent.com/acme/text-tools/${SHA1}/text-tools.js`]);
});
test('fetchExtensionEntry re-fetches the manifest for a pre-S5 install without an entry',async()=>{
 const fetchImpl=stubFetch(entryRoutes());
 const out=await fetchExtensionEntry(stateWith(undefined),'text-tools',{fetchImpl});
 assert.equal(out.entry,'text-tools.js');
 assert.equal(out.code,ENTRY_CODE);
 assert.deepEqual(fetchImpl.seen,[
  `https://raw.githubusercontent.com/acme/text-tools/${SHA1}/mm-extension.json`,
  `https://raw.githubusercontent.com/acme/text-tools/${SHA1}/text-tools.js`,
 ]);
});
test('fetchExtensionEntry refuses unknown and disabled extensions before any fetch',async()=>{
 const fetchImpl=stubFetch(entryRoutes());
 await assert.rejects(()=>fetchExtensionEntry(stateWith('text-tools.js'),'nope',{fetchImpl}),/No installed extension named "nope"/);
 await assert.rejects(()=>fetchExtensionEntry(stateWith('text-tools.js',{enabled:false}),'text-tools',{fetchImpl}),/installed but disabled/);
 assert.equal(fetchImpl.seen.length,0,'a refused call must make no network calls');
});
test('fetchExtensionEntry refuses an entry over the size limit',async()=>{
 const big='//'+'x'.repeat(MAX_EXTENSION_ENTRY_CHARS);
 const fetchImpl=stubFetch(entryRoutes(big));
 await assert.rejects(()=>fetchExtensionEntry(stateWith('text-tools.js'),'text-tools',{fetchImpl}),/over the .* limit/);
});

// --- executor call_extension ---
function fakeCtx(state,fetchImpl,runSandbox){
 const audits=[];let saves=0;
 return {ctx:{project:()=>({name:'p',files:{}}),saveNow:async()=>{saves++;},audit:(...a)=>audits.push(a),renderFiles:()=>{},route:()=>'groq',getState:()=>state,fetchImpl,runSandbox,sandboxHost:()=>({})},audits,saves:()=>saves};
}
test('executor call_extension runs the entry through the sandbox and returns its output',async()=>{
 const state=stateWith('text-tools.js');
 const seen=[];
 const runSandbox=async(code,lang,opts)=>{
  seen.push({code,lang,host:!!opts.host,signal:!!opts.signal});
  return {status:'ok',language:'javascript',output:'{"words":4,"chars":21}',durationMs:3};
 };
 const {ctx}=fakeCtx(state,stubFetch(entryRoutes()),runSandbox);
 const ex=createAgentExecutor(ctx);
 const out=await ex.execute({call:call('c1'),tool:{name:'call_extension'},args:{id:'text-tools',input:'hello brave new world'}});
 assert.deepEqual(out,{extension:'text-tools',entry:'text-tools.js',status:'ok',language:'javascript',output:'{"words":4,"chars":21}',durationMs:3});
 assert.equal(seen.length,1);
 assert.equal(seen[0].lang,'javascript');
 assert.ok(seen[0].code.includes(ENTRY_CODE),'executor must run the fetched entry source');
 assert.match(seen[0].code,/await main\(__mmExtensionInput\)/);
 assert.match(seen[0].code,/"hello brave new world"/);
 assert.equal(getExtension(state,'text-tools').enabled,true,'a call must not change the registry');
});
test('executor call_extension refuses unknown and disabled extensions without running anything',async()=>{
 const runSandbox=async()=>{throw Error('sandbox must not run for a refused call');};
 const state=stateWith('text-tools.js');
 const {ctx}=fakeCtx(state,stubFetch(entryRoutes()),runSandbox);
 const ex=createAgentExecutor(ctx);
 await assert.rejects(()=>ex.execute({call:call('c1'),tool:{name:'call_extension'},args:{id:'nope'}}),/No installed extension named "nope"/);
 const disabled=stateWith('text-tools.js',{enabled:false});
 const c2=fakeCtx(disabled,stubFetch(entryRoutes()),runSandbox);
 const ex2=createAgentExecutor(c2.ctx);
 await assert.rejects(()=>ex2.execute({call:call('c1'),tool:{name:'call_extension'},args:{id:'text-tools'}}),/installed but disabled/);
});
