// Extension orchestrator S1+S2 (2026-12-02): manifest validation, registry
// CRUD over the entity store, commit-pinned install, permission toggle.
import test from 'node:test';
import assert from 'node:assert/strict';
import {freshState,validateState} from '../src/core.js';
import {EXTENSION_MANIFEST_FILE,MAX_EXTENSIONS,validateManifest,parseManifest,validateExtensionEntry,extensionsOf,listExtensions,getExtension,addExtension,removeExtension,setExtensionEnabled,resolveCapability,previewExtensionInstall,applyExtensionInstall,installExtension} from '../src/extensions.js';
import {toolByName,needsApproval} from '../src/agent-tools.js';

const SHA1='a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0';
const SHA2='0123456789abcdef0123456789abcdef01234567';
const goodManifest={id:'web-search',name:'Web Search',version:'1.0.0',provides:['E12'],entry:'index.js',description:'Searches the web.'};
const goodEntry={id:'web-search',repo:'acme/search-ext',commit:SHA1,provides:['E12'],installedBy:'agent',installedAt:'2026-12-02T12:00:00.000Z',enabled:true};
const stateWith=()=>({extensions:[]});

// --- Manifest validation (S1) ---
test('extensions manifest: a well-formed manifest passes, and parseManifest returns a normalized copy',()=>{
 assert.deepEqual(validateManifest(goodManifest),[]);
 assert.deepEqual(parseManifest(JSON.stringify({...goodManifest,extra:'dropped'})),goodManifest);
});
test('extensions manifest: bad ids, names, versions and descriptions are named',()=>{
 for(const [mut,label] of [
  [{...goodManifest,id:undefined},/id/],[{...goodManifest,id:'Web Search'},/id/],[{...goodManifest,id:'1abc'},/id/],
  [{...goodManifest,name:''},/name/],[{...goodManifest,name:'x'.repeat(101)},/name/],
  [{...goodManifest,version:''},/version/],[{...goodManifest,description:undefined},/description/],
  [{...goodManifest,description:'x'.repeat(501)},/description/]]){
  assert.match(validateManifest(mut).join('; '),label,JSON.stringify(mut));
 }
 assert.deepEqual(validateManifest(null),['manifest must be a JSON object']);
 assert.throws(()=>parseManifest('{bad'),/not valid JSON/);
 assert.throws(()=>parseManifest(JSON.stringify({...goodManifest,id:'Bad'})),/invalid/);
});
test('extensions manifest: provides must name real capability IDs, once each',()=>{
 assert.match(validateManifest({...goodManifest,provides:[]}).join(),/provides/);
 assert.match(validateManifest({...goodManifest,provides:['E99']}).join(),/unknown capability ID: "E99"/);
 assert.match(validateManifest({...goodManifest,provides:['E12','E12']}).join(),/lists E12 twice/);
 assert.match(validateManifest({...goodManifest,provides:'E12'}).join(),/provides/);
 assert.deepEqual(validateManifest({...goodManifest,provides:['E12','B15']}),[]);
});
test('extensions manifest: entry must be a safe repo-relative path',()=>{
 for(const bad of ['../evil.js','.hidden/x.js','/abs.js','a//b.js','']){
  assert.match(validateManifest({...goodManifest,entry:bad}).join(),/entry/,bad);
 }
 assert.deepEqual(validateManifest({...goodManifest,entry:'src/index.js'}),[]);
});

// --- Registry CRUD (S1) ---
test('extensions registry: add/get/list/remove/enable round-trip, and list returns copies',()=>{
 const s=stateWith();
 addExtension(s,goodEntry);
 assert.deepEqual(getExtension(s,'web-search'),goodEntry);
 assert.equal(listExtensions(s).length,1);
 listExtensions(s)[0].enabled=false;
 assert.equal(getExtension(s,'web-search').enabled,true,'mutating a listed copy must not touch the registry');
 setExtensionEnabled(s,'web-search',false);
 assert.equal(getExtension(s,'web-search').enabled,false);
 setExtensionEnabled(s,'web-search',true);
 removeExtension(s,'web-search');
 assert.equal(getExtension(s,'web-search'),null);
 assert.deepEqual(listExtensions(s),[]);
});
test('extensions registry: duplicate ids, unknown ids and invalid entries are refused',()=>{
 const s=stateWith();
 addExtension(s,goodEntry);
 assert.throws(()=>addExtension(s,goodEntry),/already installed/);
 assert.throws(()=>removeExtension(s,'nope'),/No installed extension/);
 assert.throws(()=>setExtensionEnabled(s,'nope',false),/No installed extension/);
 assert.throws(()=>addExtension(stateWith(),{...goodEntry,commit:'xyz'}),/commit must be a 40-character hex SHA/);
 assert.throws(()=>addExtension(stateWith(),{...goodEntry,installedBy:'someone'}),/installedBy/);
 assert.throws(()=>addExtension(stateWith(),{...goodEntry,repo:'not-a-repo'}),/repo must be/);
 assert.throws(()=>addExtension(stateWith(),{...goodEntry,entry:'../evil.js'}),/entry must be a safe/);
 assert.deepEqual(validateExtensionEntry(goodEntry),[]);
 assert.deepEqual(validateExtensionEntry({...goodEntry,entry:'src/index.js'}),[]);
});
test('extensions registry: at most MAX_EXTENSIONS entries',()=>{
 const s=stateWith();
 for(let i=0;i<MAX_EXTENSIONS;i++)addExtension(s,{...goodEntry,id:`ext-${i}`});
 assert.throws(()=>addExtension(s,{...goodEntry,id:'one-more'}),/Too many extensions/);
});
test('extensions registry: legacy states without the list behave as empty',()=>{
 assert.deepEqual(extensionsOf({}),[]);
 assert.deepEqual(listExtensions({}),[]);
 assert.equal(getExtension({},'x'),null);
});

// --- Routing (S3) ---
test('extensions routing: resolveCapability returns the enabled provider, else null',()=>{
 const s=stateWith();
 assert.equal(resolveCapability(s,'E12'),null,'uncovered capability routes nowhere');
 assert.equal(resolveCapability({},'E12'),null,'a state without a registry routes nowhere');
 assert.equal(resolveCapability(s,'E99'),null,'unknown capability id routes nowhere');
 assert.equal(resolveCapability(s,42),null,'non-string capability id routes nowhere');
 addExtension(s,goodEntry);
 const found=resolveCapability(s,'E12');
 assert.equal(found?.id,'web-search');
 assert.equal(found?.repo,'acme/search-ext');
 assert.deepEqual(found?.provides,['E12']);
 assert.equal(resolveCapability(s,'E13'),null,'an installed extension does not cover capabilities it does not provide');
 found.enabled=false;found.provides.push('E13');
 assert.equal(getExtension(s,'web-search').enabled,true,'mutating the resolved copy must not touch the registry');
 assert.equal(getExtension(s,'web-search').provides.length,1);
 setExtensionEnabled(s,'web-search',false);
 assert.equal(resolveCapability(s,'E12'),null,'a disabled extension unroutes at once');
 setExtensionEnabled(s,'web-search',true);
 assert.equal(resolveCapability(s,'E12')?.id,'web-search','re-enabling re-routes');
 removeExtension(s,'web-search');
 assert.equal(resolveCapability(s,'E12'),null,'a removed extension unroutes at once');
});
test('extensions routing: the first enabled provider wins when several cover a capability',()=>{
 const s=stateWith();
 const first={...goodEntry,id:'first-search',repo:'acme/first'};
 const second={...goodEntry,id:'second-search',repo:'acme/second',commit:SHA2};
 addExtension(s,first);addExtension(s,second);
 assert.equal(resolveCapability(s,'E12')?.id,'first-search');
 setExtensionEnabled(s,'first-search',false);
 assert.equal(resolveCapability(s,'E12')?.id,'second-search','a disabled first provider falls through to the next enabled one');
});

// --- State integration (S1) ---
test('extensions state: fresh state carries an empty registry and the install toggle off',()=>{
 const s=freshState();
 assert.deepEqual(s.extensions,[]);
 assert.equal(s.preferences.agentMayInstallExtensions,false);
 assert.equal(validateState(s),true);
});
test('extensions state: validation accepts a missing list (legacy) and the toggle being unset, rejects bad entries',()=>{
 const legacy=freshState();delete legacy.extensions;delete legacy.preferences.agentMayInstallExtensions;
 assert.equal(validateState(legacy),true);
 const bad=freshState();bad.extensions=[{...goodEntry,commit:'short'}];
 assert.equal(validateState(bad),false);
 const dup=freshState();dup.extensions=[goodEntry,goodEntry];
 assert.equal(validateState(dup),false);
 const tog=freshState();tog.preferences.agentMayInstallExtensions='yes';
 assert.equal(validateState(tog),false);
});

// --- Stub fetch for the install path (S2) ---
function stubFetch(routes){
 const seen=[];
 const f=async(url)=>{
  seen.push(String(url));
  const hit=routes[String(url)];
  if(hit instanceof Error)throw hit;
  if(!hit)return {ok:false,status:404,headers:{get:()=>null},json:async()=>({message:'Not Found'}),text:async()=>('Not Found')};
  return {ok:hit.status<400,status:hit.status,headers:{get:(n)=>hit.headers?.[n.toLowerCase()]??null},
   json:async()=>hit.json,text:async()=>hit.text??''};
 };
 f.seen=seen;return f;
}
const treeBody=(entries)=>({tree:entries.map(([path,size])=>({path,size,type:'blob',sha:'x'}))});
const manifestText=JSON.stringify(goodManifest);
function installRoutes({sha=SHA1,manifest=manifestText,files=[['mm-extension.json',200],['index.js',50]]}={}){
 return {
  'https://api.github.com/repos/acme/search-ext':{status:200,json:{default_branch:'main'}},
  'https://api.github.com/repos/acme/search-ext/commits/main':{status:200,json:{sha}},
  [`https://api.github.com/repos/acme/search-ext/git/trees/${sha}?recursive=1`]:{status:200,json:treeBody(files)},
  [`https://raw.githubusercontent.com/acme/search-ext/${sha}/mm-extension.json`]:{status:200,text:manifest},
 };
}

// --- Install preview + apply (S2) ---
test('extensions install: preview resolves the branch to a pinned commit and validates the manifest',async()=>{
 const fetchImpl=stubFetch(installRoutes());
 const preview=await previewExtensionInstall('https://github.com/acme/search-ext',{fetchImpl});
 assert.equal(preview.repo,'acme/search-ext');
 assert.equal(preview.commit,SHA1);
 assert.deepEqual(preview.manifest,goodManifest);
 assert.ok(!fetchImpl.seen.some(u=>u.includes('/raw.githubusercontent.com/acme/search-ext/main/')),'raw files must be fetched at the SHA, never the branch');
});
test('extensions install: a tree link resolves its own branch to the pin',async()=>{
 const fetchImpl=stubFetch({
  'https://api.github.com/repos/acme/search-ext/commits/dev':{status:200,json:{sha:SHA2}},
  [`https://api.github.com/repos/acme/search-ext/git/trees/${SHA2}?recursive=1`]:{status:200,json:treeBody([['mm-extension.json',200],['index.js',50]])},
  [`https://raw.githubusercontent.com/acme/search-ext/${SHA2}/mm-extension.json`]:{status:200,text:manifestText},
 });
 const preview=await previewExtensionInstall('https://github.com/acme/search-ext/tree/dev',{fetchImpl});
 assert.equal(preview.commit,SHA2);
});
test('extensions install: repos without a manifest, with a bad manifest, or with a missing entry are refused before anything is recorded',async()=>{
 const s=stateWith();
 await assert.rejects(()=>installExtension(s,{repoUrl:'https://github.com/acme/search-ext',installedBy:'agent',fetchImpl:stubFetch(installRoutes({files:[['index.js',50]]}))}),/no mm-extension.json/);
 await assert.rejects(()=>installExtension(s,{repoUrl:'https://github.com/acme/search-ext',installedBy:'agent',fetchImpl:stubFetch(installRoutes({manifest:JSON.stringify({...goodManifest,provides:['E99']})}))}),/unknown capability ID/);
 await assert.rejects(()=>installExtension(s,{repoUrl:'https://github.com/acme/search-ext',installedBy:'agent',fetchImpl:stubFetch(installRoutes({files:[['mm-extension.json',200]]}))}),/not in the repo/);
 await assert.rejects(()=>installExtension(s,{repoUrl:'https://github.com/acme/search-ext/tree/main/sub',installedBy:'agent',fetchImpl:stubFetch(installRoutes())}),/repo root/);
 assert.deepEqual(listExtensions(s),[],'a failed install must not half-write the registry');
});
test('extensions install: a successful install records the registry entry and the audit entry',async()=>{
 const s=stateWith(),audits=[];
 const entry=await installExtension(s,{repoUrl:'https://github.com/acme/search-ext',installedBy:'agent',fetchImpl:stubFetch(installRoutes()),audit:(...a)=>audits.push(a)});
 assert.equal(entry.id,'web-search');
 assert.equal(entry.repo,'acme/search-ext');
 assert.equal(entry.commit,SHA1);
 assert.deepEqual(entry.provides,['E12']);
 assert.equal(entry.installedBy,'agent');
 assert.equal(entry.enabled,true);
 assert.equal(entry.entry,'index.js','an install records the manifest entry path, so the agent can call it without re-fetching the manifest');
 assert.ok(Number.isFinite(Date.parse(entry.installedAt)),'installedAt must be an ISO timestamp');
 assert.deepEqual(getExtension(s,'web-search'),entry);
 {const full=freshState();full.extensions=listExtensions(s);assert.equal(validateState(full),true,'a state carrying the new entry field must still validate');}
 assert.deepEqual(audits,[['extension-install','extensions','installed',null]]);
 const op=await installExtension(stateWith(),{repoUrl:'https://github.com/acme/search-ext',installedBy:'operator',fetchImpl:stubFetch(installRoutes())});
 assert.equal(op.installedBy,'operator');
});
test('extensions install: installing the same id twice is refused, and the first install stands',async()=>{
 const s=stateWith(),fetchImpl=stubFetch(installRoutes());
 await installExtension(s,{repoUrl:'https://github.com/acme/search-ext',installedBy:'agent',fetchImpl});
 await assert.rejects(()=>installExtension(s,{repoUrl:'https://github.com/acme/search-ext',installedBy:'agent',fetchImpl}),/already installed/);
 assert.equal(listExtensions(s).length,1);
});
test('extensions install: apply installs exactly the previewed commit, even if the branch has moved since',async()=>{
 const fetchImpl=stubFetch(installRoutes());
 const preview=await previewExtensionInstall('https://github.com/acme/search-ext',{fetchImpl});
 // The branch moves on: the commits endpoint would now answer a new SHA.
 const moved=stubFetch({'https://api.github.com/repos/acme/search-ext/commits/main':{status:200,json:{sha:SHA2}}});
 assert.equal((await moved('https://api.github.com/repos/acme/search-ext/commits/main').then(r=>r.json())).sha,SHA2);
 const s=stateWith();
 const entry=applyExtensionInstall(s,preview,{installedBy:'agent',audit:()=>{}});
 assert.equal(entry.commit,SHA1,'apply must use the previewed pin, never re-resolve the branch');
 assert.throws(()=>applyExtensionInstall(s,preview,{installedBy:'nobody'}),/installedBy/);
});

// --- Permission toggle (S2) ---
test('extensions toggle: the install tool asks unless agentMayInstallExtensions is on',()=>{
 const tool=toolByName('install_extension');
 assert.ok(tool,'install_extension must be a registered agent tool');
 assert.equal(tool.risk,'install');
 assert.equal(needsApproval(tool,{mayInstallExtensions:true}),false);
 assert.equal(needsApproval(tool,{mayInstallExtensions:false}),true);
 assert.equal(needsApproval(tool),true,'default policy is OFF: the agent must ask per install');
 assert.equal(needsApproval(toolByName('propose_edit'),{mayInstallExtensions:true}),true,'the toggle never auto-approves edits');
});
