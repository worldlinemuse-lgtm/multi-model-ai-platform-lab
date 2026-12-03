// Persistent test keys: a separate, unencrypted route for provider keys
// used only while testing. This is NOT the encrypted vault (vault.v1) and
// never touches it. A key saved here stays open — no passphrase, no
// unlock — until the user deletes it with one tap. Test-only: never save
// a production key here.
import {providerById} from './core.js';
import {validateModel} from './provider-api.js';
const KEY='mm-test-keys.v1';
export class TestKeyStore{
 constructor(){
  // localStorage is synchronous; when it is absent (node tests, or a
  // browser that blocks it) fall back to an in-memory map so the store
  // still works and node tests can run.
  try{this._ls=(typeof localStorage!=='undefined')?localStorage:null;}catch{this._ls=null;}
  this._memory=new Map();
 }
 _read(){
  let raw=null;
  try{raw=this._ls?this._ls.getItem(KEY):(this._memory.get(KEY)??null);}catch{raw=null;}
  if(!raw)return {};
  try{const parsed=JSON.parse(raw);return (parsed&&typeof parsed==='object'&&!Array.isArray(parsed))?parsed:{};}catch{return {};}
 }
 _write(entries){
  const raw=JSON.stringify(entries);
  try{if(this._ls)this._ls.setItem(KEY,raw);else this._memory.set(KEY,raw);}catch{}
 }
 get(provider){
  const entry=this._read()[provider];
  return entry?{...entry,source:'test-key'}:null;
 }
 put(provider,{key,model,account,attested}){
  if(!providerById(provider))throw Error('Unknown provider');
  validateModel(provider,model);
  if(typeof key!=='string'||!key.length||key.length>10000)throw Error('Test key must be 1–10,000 characters.');
  if(!attested)throw Error('Free plan attestation required.');
  if(account!==undefined&&account!==null&&(typeof account!=='string'||account.length>120))throw Error('Account ID must be at most 120 characters.');
  if(provider==='cloudflare'&&!/^[a-f0-9]{32}$/i.test(account||''))throw Error('Cloudflare requires a 32-character account ID');
  const entries=this._read();
  entries[provider]={key,model,account:account||'',attested:true,updated:new Date().toISOString()};
  this._write(entries);
  return {...entries[provider],source:'test-key'};
 }
 drop(provider){
  const entries=this._read();
  delete entries[provider];
  this._write(entries);
 }
 list(){
  return Object.entries(this._read()).map(([id,c])=>({id,model:c.model,updated:c.updated}));
 }
 get count(){return Object.keys(this._read()).length;}
}
// Credential resolution order: the encrypted vault wins when it has the
// route; otherwise a saved test key; otherwise null. The returned
// credential is stamped with its source so callers can tell them apart.
export function resolveCredential(vault,testKeys,provider){
 const fromVault=vault?.get?.(provider);
 if(fromVault)return {...fromVault,source:'vault'};
 const fromTest=testKeys?.get?.(provider);
 if(fromTest)return fromTest;
 return null;
}
