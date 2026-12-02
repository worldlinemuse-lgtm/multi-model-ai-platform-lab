// Agent executor: install_extension (extension orchestrator S2).
// agent-executor.js imports sandbox.js, which touches window at module
// scope, so the browser globals are stubbed before the dynamic import.
// Only the install path is exercised here; code execution stays in the
// browser suite.
globalThis.window={addEventListener:()=>{},removeEventListener:()=>{}};
globalThis.document={body:{},createElement:()=>({setAttribute:()=>{},style:{}})};
import test from 'node:test';
import assert from 'node:assert/strict';
import {freshState} from '../src/core.js';
import {getExtension} from '../src/extensions.js';
const {createAgentExecutor}=await import('../src/agent-executor.js');

const SHA1='a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0';
const SHA2='0123456789abcdef0123456789abcdef01234567';
const manifestText=JSON.stringify({id:'web-search',name:'Web Search',version:'1.0.0',provides:['E12'],entry:'index.js',description:'Searches the web.'});
const treeBody=(entries)=>({tree:entries.map(([path,size])=>({path,size,type:'blob',sha:'x'}))});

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
function installRoutes(sha=SHA1){
 return {
  'https://api.github.com/repos/acme/search-ext':{status:200,json:{default_branch:'main'}},
  'https://api.github.com/repos/acme/search-ext/commits/main':{status:200,json:{sha}},
  [`https://api.github.com/repos/acme/search-ext/git/trees/${sha}?recursive=1`]:{status:200,json:treeBody([['mm-extension.json',200],['index.js',50]])},
  [`https://raw.githubusercontent.com/acme/search-ext/${sha}/mm-extension.json`]:{status:200,text:manifestText},
 };
}
function fakeCtx(state,fetchImpl){
 const audits=[];let saves=0;
 return {ctx:{project:()=>({name:'p',files:{}}),saveNow:async()=>{saves++;},audit:(...a)=>audits.push(a),renderFiles:()=>{},route:()=>'groq',getState:()=>state,fetchImpl},audits,saves:()=>saves};
}
const call=(id)=>({id});

test('executor install: install_extension without a preview runs the full install and saves',async()=>{
 const state=freshState();
 const {ctx,audits,saves}=fakeCtx(state,stubFetch(installRoutes()));
 const ex=createAgentExecutor(ctx);
 const out=await ex.execute({call:call('c1'),tool:{name:'install_extension'},args:{repo:'https://github.com/acme/search-ext'}});
 assert.deepEqual(out,{installed:true,id:'web-search',repo:'acme/search-ext',commit:SHA1,provides:['E12']});
 assert.equal(getExtension(state,'web-search').installedBy,'agent');
 assert.equal(saves(),1);
 assert.deepEqual(audits,[['extension-install','extensions','installed',null]]);
});
test('executor install: a previewed install applies the pinned commit, and deny discards the preview',async()=>{
 const state=freshState();
 const fetchImpl=stubFetch(installRoutes());
 const {ctx}=fakeCtx(state,fetchImpl);
 const ex=createAgentExecutor(ctx);
 const preview=await ex.previewInstall('c1',{repo:'https://github.com/acme/search-ext'});
 assert.equal(preview.commit,SHA1);
 // The branch moves after the preview: a re-resolve would answer SHA2.
 fetchImpl.seen.length=0;
 const out=await ex.execute({call:call('c1'),tool:{name:'install_extension'},args:{repo:'https://github.com/acme/search-ext'}});
 assert.equal(out.commit,SHA1,'execute must install the previewed pin, not re-resolve the branch');
 assert.equal(fetchImpl.seen.length,0,'a previewed install must make no network calls at apply time');
 // Deny path: preview, discard, then execute runs the full install again.
 const state2=freshState();
 const fetch2=stubFetch(installRoutes());
 const c2=fakeCtx(state2,fetch2);
 const ex2=createAgentExecutor(c2.ctx);
 await ex2.previewInstall('c2',{repo:'https://github.com/acme/search-ext'});
 ex2.discard('c2');
 const out2=await ex2.execute({call:call('c2'),tool:{name:'install_extension'},args:{repo:'https://github.com/acme/search-ext'}});
 assert.equal(out2.commit,SHA1);
 assert.equal(getExtension(state2,'web-search').installedBy,'agent');
});
test('executor install: a bad-manifest repo fails in execute and records nothing',async()=>{
 const state=freshState();
 const bad=installRoutes();
 bad[`https://raw.githubusercontent.com/acme/search-ext/${SHA1}/mm-extension.json`]={status:200,text:JSON.stringify({id:'web-search',name:'x',version:'1',provides:['E99'],entry:'index.js',description:'x'})};
 const {ctx,audits}=fakeCtx(state,stubFetch(bad));
 const ex=createAgentExecutor(ctx);
 await assert.rejects(()=>ex.execute({call:call('c1'),tool:{name:'install_extension'},args:{repo:'https://github.com/acme/search-ext'}}),/unknown capability ID/);
 assert.equal(getExtension(state,'web-search'),null);
 assert.deepEqual(audits,[]);
});
