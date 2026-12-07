// Build the shared R2 index from approved local NTTU source receipts.
import assert from 'node:assert/strict';
import {readFile,readdir,mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {REGISTRY,PAGE,hash,normal,validateRegistry} from './nttu-reels-auto.mjs';
assert(process.env.PROJECT_TASK_TMP,'Use cleanup wrapper');
const mode=process.argv[2]??'--preview';assert(['--preview','--publish'].includes(mode));
const history=JSON.parse(await readFile('content/facebook-nttu-reels-history.json','utf8')),videos=[];
for(const file of await readdir('content/tiktok')){
 if(!/^tap-\d+-r2-pilot.json$/.test(file))continue;
 const r=JSON.parse(await readFile('content/tiktok/'+file,'utf8'));if(r.bucket!=='nttu-tiktok-approved-assets')continue;
 const a=JSON.parse(await readFile('content/tiktok/tap-'+r.episode+'-buffer-schedule.json','utf8'));
 assert(a.channelId==='6af286f062b70b94b0db3094'&&a.episode===r.episode&&a.sha256===r.sha256,'NTTU approved receipt mismatch');
 const suffix=({'03':'-ai-caption.txt','04':'-gioi-thieu-nganh-caption.txt'})[r.episode]??'-caption.txt';
 const caption=normal(await readFile('content/tiktok/tap-'+r.episode+suffix,'utf8'));assert.equal(hash(caption),a.captionSha256,'Approved caption mismatch');
 videos.push({episode:r.episode,caption,captionSha256:hash(caption),videoSha256:r.sha256,url:r.url,approval:'owner-approved-nttu-tiktok'});
}
videos.sort((a,b)=>Number(a.episode)-Number(b.episode));
const registry=validateRegistry({version:1,page:PAGE,source:'nttu-tiktok-approved',updatedAt:new Date().toISOString(),history,videos});
await mkdir('docs/storage-inventory',{recursive:true});await writeFile('docs/storage-inventory/nttu-reels-approved-registry.json',JSON.stringify(registry,null,2)+'\n');
if(mode==='--publish'){
 const refresh=spawnSync(process.execPath,['node_modules/wrangler/bin/wrangler.js','whoami'],{encoding:'utf8',timeout:60000,env:{...process.env,WRANGLER_SEND_METRICS:'false',WRANGLER_LOG_PATH:join(process.env.PROJECT_TASK_TMP,'wrangler.log')}});assert.equal(refresh.status,0,'Cloudflare login unavailable');
 const auth=await readFile(resolve(process.env.APPDATA,'xdg.config/.wrangler/config/default.toml'),'utf8');const token=auth.match(/^oauth_token\s*=\s*"([^"]+)"/m)?.[1];assert(token);
 const before=await fetch(REGISTRY,{redirect:'error',signal:AbortSignal.timeout(20000),headers:{'Cache-Control':'no-cache'}});
 if(before.ok){const old=validateRegistry(await before.json());for(const v of old.videos)assert(videos.some(x=>x.videoSha256===v.videoSha256&&x.captionSha256===v.captionSha256),'Never drop approved source history');}else assert.equal(before.status,404,'Cannot verify old registry');
 const bytes=JSON.stringify(registry);
 const r=await fetch('https://api.cloudflare.com/client/v4/accounts/4d46e32e5c27ff522ee857308a53e729/r2/buckets/nttu-tiktok-approved-assets/objects/facebook-nttu-approved.json',{method:'PUT',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Cache-Control':'no-store'},body:bytes,redirect:'error',signal:AbortSignal.timeout(30000)});assert(r.ok,'R2 registry PUT HTTP '+r.status);assert((await r.json()).success);
 const check=await fetch(REGISTRY,{redirect:'error',signal:AbortSignal.timeout(20000),headers:{'Cache-Control':'no-cache'}});assert(check.ok);assert.equal(hash(await check.text()),hash(bytes),'Registry readback mismatch');
 await writeFile('docs/storage-inventory/nttu-reels-registry-published.json',JSON.stringify({at:new Date().toISOString(),url:REGISTRY,sha256:hash(bytes),videos:videos.length},null,2)+'\n');
}
console.log(JSON.stringify({mode,videos:videos.length,history:history.length,url:REGISTRY}));
