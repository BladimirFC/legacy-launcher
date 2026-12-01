'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { downloadVerified } = require('../lib/cef-download.cjs');
const { ensureCef, createCefVerifier } = require('../lib/cef.cjs');
const data = Buffer.from('0123456789'.repeat(100));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const asset = { size: data.length, sha256: sha(data) };
const options = { attempts: 3, retryDelayMs: 0, idleMs: 500 };
const url = 'https://example.invalid/client.zip';
async function folder(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cef-resume-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}
function ranged(start, bytes = data.subarray(start), end = data.length - 1) {
  return new Response(bytes, {status:206,headers:{'Content-Range':'bytes '+start+'-'+end+'/'+data.length}});
}
test('interrupted download resumes at saved byte offset', async t => {
  const file = path.join(await folder(t),'client.part');
  const requests = [];
  const progress = [];
  await downloadVerified(asset,url,file,async (_url,init) => {
    requests.push(init.headers.Range);
    return requests.length === 1 ? new Response(data.subarray(0,650)) : ranged(650);
  }, e=>progress.push(e),options);
  assert.deepEqual(requests,[undefined,'bytes=650-']);
  assert.deepEqual(await fs.readFile(file),data);
  assert.ok(progress.some(p=>p.retrying&&p.percent===65));
  assert.equal(progress.at(-1).percent,100);
});
test('partial file survives an exhausted attempt and is resumed next session', async t=>{
  const file=path.join(await folder(t),'client.part');
  await assert.rejects(downloadVerified(asset,url,file,async()=>new Response(data.subarray(0,700)),()=>{}, {...options,attempts:1}));
  assert.equal((await fs.stat(file)).size,700);
  await downloadVerified(asset,url,file,async (_url,init)=>{
    assert.equal(init.headers.Range,'bytes=700-');
    return ranged(700);
  },()=>{},options);
  assert.deepEqual(await fs.readFile(file),data);
});
test('HTTP 200 instead of a range safely replaces the partial file',async t=>{
  const file=path.join(await folder(t),'client.part');
  await fs.writeFile(file,data.subarray(0,600));
  await downloadVerified(asset,url,file,async (_url,init)=>{
    assert.equal(init.headers.Range,'bytes=600-');return new Response(data);
  },()=>{},options);
  assert.deepEqual(await fs.readFile(file),data);
});
test('wrong content range is rejected without damaging the partial',async t=>{
  const file=path.join(await folder(t),'client.part');
  await fs.writeFile(file,data.subarray(0,600));
  await assert.rejects(downloadVerified(asset,url,file,async()=>ranged(500),()=>{}, {...options,attempts:1}));
  assert.equal((await fs.stat(file)).size,600);
});
test('corrupted complete data is discarded; no false 100 percent',async t=>{
  const file=path.join(await folder(t),'client.part');
  const progress=[];
  await assert.rejects(downloadVerified(asset,url,file,async()=>new Response(Buffer.alloc(data.length)),e=>progress.push(e),{...options,attempts:1}));
  await assert.rejects(fs.stat(file),{code:'ENOENT'});
  assert.ok(progress.every(p=>p.percent!==100));
});
test('transient HTTP failure retries; validated cached archive needs no network',async t=>{
  const file=path.join(await folder(t),'client.part');
  let requests=0;
  await downloadVerified(asset,url,file,async()=>++requests===1?new Response(null,{status:503}):new Response(data),()=>{},options);
  assert.equal(requests,2);
  await downloadVerified(asset,url,file,()=>assert.fail('No network needed'),()=>{},options);
});
test('custom DLL is accepted and individual repair does not redownload the runtime',async t=>{
  const dir=await folder(t);
  const runtime=path.join(dir,'cef');
  await fs.mkdir(path.join(runtime,'locales'),{recursive:true});
  for(const n of ['client.dll','renderer.exe','libcef.dll','chrome_elf.dll','d3dcompiler_47.dll','icudtl.dat','resources.pak','chrome_100_percent.pak','chrome_200_percent.pak','v8_context_snapshot.bin','locales/en-US.pak']) await fs.writeFile(path.join(runtime,n),n);
  await fs.writeFile(path.join(dir,'cef.asi'),'loader');
  const spec = bytes=>({size:Buffer.byteLength(bytes),sha256:sha(bytes)});
  const custom=await fs.readFile(path.join(__dirname,'../lib/legacy-client.dll'));
  const assets={client:{...spec('archive'),name:'fixture.zip'},loader:spec('loader'),core:{'client.dll':spec('client.dll'),'renderer.exe':spec('renderer.exe')},libcef:sha('libcef.dll'),customClient:spec(custom)};
  await fs.writeFile(path.join(runtime,'.legacy-cef-package.json'),JSON.stringify({archive:assets.client.sha256,libcef:assets.libcef}));
  const verifier=createCefVerifier({assets});
  assert.equal((await verifier.check(dir)).ready,false);
  const result=await ensureCef(dir,{assets,fetchAsset:()=>assert.fail('No network needed')});
  assert.equal(result.installed,true);
  assert.deepEqual(await fs.readFile(path.join(runtime,'client.dll')),custom);
  assert.equal(await fs.readFile(path.join(result.backupPath,'client.dll'),'utf8'),'client.dll');
  assert.equal((await verifier.check(dir)).ready,true);
  assert.deepEqual(await ensureCef(dir,{assets,fetchAsset:()=>assert.fail('No network needed')}),{installed:false});
  await fs.writeFile(path.join(runtime,'client.dll'),'unknown DLL');
  assert.equal((await verifier.check(dir)).ready,false);
});
