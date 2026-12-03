import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.window={};
import {TestKeyStore,resolveCredential} from '../src/test-keys.js';

// Fake keys only — never a real provider key. The values below are
// obviously fake and exist only to exercise the store.
const FAKE='fake-test-key-123';
const FAKE2='fake-test-key-456';

function stubStorage(){
 const data=new Map();
 const writes=[];
 globalThis.localStorage={
  getItem:(k)=>data.has(k)?data.get(k):null,
  setItem:(k,v)=>{data.set(k,v);writes.push(k);},
  removeItem:(k)=>data.delete(k),
 };
 return {data,writes};
}

test('test keys: set, get (stamped test-key), overwrite, delete removes',()=>{
 const s=new TestKeyStore();
 assert.equal(s.count,0);
 assert.equal(s.get('groq'),null);
 s.put('groq',{key:FAKE,model:'openai/gpt-oss-20b',account:'',attested:true});
 assert.equal(s.count,1);
 const got=s.get('groq');
 assert.equal(got.key,FAKE);
 assert.equal(got.model,'openai/gpt-oss-20b');
 assert.equal(got.source,'test-key');
 // Mutating the returned copy must not mutate the store.
 got.key='tampered';
 assert.equal(s.get('groq').key,FAKE);
 s.put('groq',{key:FAKE2,model:'llama-3.1-8b-instant',account:'',attested:true});
 assert.equal(s.get('groq').key,FAKE2);
 assert.equal(s.count,1);
 s.drop('groq');
 assert.equal(s.get('groq'),null);
 assert.equal(s.count,0);
 s.drop('groq');
 assert.equal(s.count,0);
});

test('test keys: validation rejects unknown provider, empty or oversize key, bad model, unattested, long account',()=>{
 const s=new TestKeyStore();
 assert.throws(()=>s.put('no-such-provider',{key:FAKE,model:'x',account:'',attested:true}),/Unknown provider/);
 assert.throws(()=>s.put('groq',{key:'',model:'openai/gpt-oss-20b',account:'',attested:true}),/1–10,000/);
 assert.throws(()=>s.put('groq',{key:'k'.repeat(10001),model:'openai/gpt-oss-20b',account:'',attested:true}),/1–10,000/);
 assert.throws(()=>s.put('groq',{key:FAKE,model:'',account:'',attested:true}),/model/);
 assert.throws(()=>s.put('groq',{key:FAKE,model:'not a model!',account:'',attested:true}),/unsupported characters/);
 assert.throws(()=>s.put('openrouter',{key:FAKE,model:'openai/gpt-4',account:'',attested:true}),/OpenRouter must use/);
 assert.throws(()=>s.put('groq',{key:FAKE,model:'openai/gpt-oss-20b',account:'',attested:false}),/attestation/);
 assert.throws(()=>s.put('groq',{key:FAKE,model:'openai/gpt-oss-20b',account:'a'.repeat(121),attested:true}),/120/);
 assert.throws(()=>s.put('cloudflare',{key:FAKE,model:'@cf/meta/llama-3.1-8b-instruct-fp8',account:'short',attested:true}),/32-character/);
 assert.equal(s.count,0);
});

test('test keys: list carries no key material, only id/model/updated',()=>{
 const s=new TestKeyStore();
 s.put('groq',{key:FAKE,model:'openai/gpt-oss-20b',account:'',attested:true});
 const list=s.list();
 assert.equal(list.length,1);
 assert.equal(list[0].id,'groq');
 assert.equal(list[0].model,'openai/gpt-oss-20b');
 assert.equal(typeof list[0].updated,'string');
 assert.equal('key' in list[0],false);
 assert.equal(JSON.stringify(list).includes(FAKE),false);
});

test('test keys: vault isolation — the store only ever touches mm-test-keys.v1',()=>{
 const {data,writes}=stubStorage();
 try{
  const s=new TestKeyStore();
  s.put('groq',{key:FAKE,model:'openai/gpt-oss-20b',account:'',attested:true});
  assert.deepEqual(writes,['mm-test-keys.v1']);
  assert.equal(data.has('vault.v1'),false);
  // A second store over the same storage sees the entry (persistence),
  // and a vault-only route returns null from this store.
  const s2=new TestKeyStore();
  assert.equal(s2.get('groq').key,FAKE);
  assert.equal(s2.get('openrouter'),null);
  assert.equal(s2.count,1);
 }finally{delete globalThis.localStorage;}
});

test('resolveCredential prefers the vault, falls back to a test key, else null',()=>{
 const vault={get:(id)=>id==='groq'?{key:'fake-vault-key',model:'openai/gpt-oss-20b',account:'',attested:true}:null};
 const store=new TestKeyStore();
 store.put('groq',{key:FAKE,model:'llama-3.1-8b-instant',account:'',attested:true});
 store.put('openrouter',{key:FAKE2,model:'openrouter/free',account:'',attested:true});
 const fromVault=resolveCredential(vault,store,'groq');
 assert.equal(fromVault.key,'fake-vault-key');
 assert.equal(fromVault.source,'vault');
 const fromTest=resolveCredential(vault,store,'openrouter');
 assert.equal(fromTest.key,FAKE2);
 assert.equal(fromTest.source,'test-key');
 assert.equal(resolveCredential(vault,store,'gemini'),null);
 assert.equal(resolveCredential({get:()=>null},store,'openrouter').source,'test-key');
 assert.equal(resolveCredential(null,null,'groq'),null);
});

test('test keys: in-memory fallback works when localStorage is absent',()=>{
 delete globalThis.localStorage;
 const s=new TestKeyStore();
 s.put('groq',{key:FAKE,model:'openai/gpt-oss-20b',account:'',attested:true});
 assert.equal(s.get('groq').key,FAKE);
 assert.equal(s.count,1);
});
