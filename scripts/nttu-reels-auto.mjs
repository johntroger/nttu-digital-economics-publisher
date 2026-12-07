import assert from 'node:assert/strict';
import {createHash,createHmac} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {appendFile} from 'node:fs/promises';
export const PAGE='817593604765443', REPO='johntroger/nttu-digital-economics-publisher';
export const ORIGIN='https://pub-751a772785f5411eab19ef8f5c688466.r2.dev';
export const REGISTRY=ORIGIN+'/facebook-nttu-approved.json';
const TITLE='[Operations] NTTU Facebook Reels ledger';
export const hash=x=>createHash('sha256').update(x).digest('hex');
export const normal=x=>x.replace(/\r\n/g,'\n').trim();
export function validateRegistry(r){
 assert.equal(r.page,PAGE);assert.equal(r.version,1);assert.equal(r.source,'nttu-tiktok-approved');assert(Array.isArray(r.videos)&&r.videos.length<=500);
 const sha=new Set(),episodes=new Set(),captions=new Set();
 for(const v of r.videos){
  assert(/^\d{2,4}$/.test(v.episode)&&/^[a-f0-9]{64}$/.test(v.videoSha256));
  assert(typeof v.caption==='string'&&v.caption.length>20&&v.caption.length<10000&&normal(v.caption)===v.caption&&hash(v.caption)===v.captionSha256);
  assert.equal(v.url,ORIGIN+'/tap-'+v.episode+'-'+v.videoSha256+'.mp4');
  assert.equal(v.approval,'owner-approved-nttu-tiktok');
  assert(!sha.has(v.videoSha256)&&!episodes.has(v.episode)&&!captions.has(v.captionSha256),'Duplicate registry entry');
  sha.add(v.videoSha256);episodes.add(v.episode);captions.add(v.captionSha256);
 }
 assert(Array.isArray(r.history));return r;
}
export function slots(now,occupied,days=7){
 let first=Date.parse(new Date(now+7*3600000).toISOString().slice(0,10)+'T20:00:00+07:00');
 if(first<now+30*60000)first+=86400000;
 return Array.from({length:days},(_,i)=>first+i*86400000).filter(t=>!occupied.has(t));
}
export function selectCandidates(registry,ledger,posts){
 const remote=new Set(posts.filter(p=>typeof p.message==='string').map(p=>hash(normal(p.message))));
 const used=new Set([...registry.history.map(x=>x.videoSha256),...ledger.items.map(x=>x.videoSha256)]);
 return registry.videos.filter(v=>!used.has(v.videoSha256)&&!remote.has(v.captionSha256)).sort((a,b)=>Number(a.episode)-Number(b.episode));
}
export async function run(env,{transport=fetch,now=Date.now(),audit=false}={}){
 assert(env.GITHUB_ACTIONS==='true'&&env.GITHUB_REPOSITORY===REPO&&env.GITHUB_REF==='refs/heads/main'&&env.GITHUB_WORKFLOW_REF===REPO+'/.github/workflows/facebook-nttu-reels.yml@refs/heads/main');
 assert(['workflow_dispatch','schedule'].includes(env.GITHUB_EVENT_NAME)&&env.RUNNER_ENVIRONMENT==='github-hosted');
 assert(env.PRODUCTION_REELS_ENABLED==='true','Reels automation disabled');
 assert(env.META_PAGE_ACCESS_TOKEN&&env.META_APP_SECRET&&env.GITHUB_TOKEN);
 const proof=createHmac('sha256',env.META_APP_SECRET).update(env.META_PAGE_ACCESS_TOKEN).digest('hex');
 async function request(url,options={}){
  const r=await transport(url,{...options,redirect:'error',signal:AbortSignal.timeout(25000)});
  if(!r.ok)throw Error('API HTTP '+r.status+' '+new URL(url).hostname);
  const d=await r.json();if(d.error)throw Error('Meta API '+d.error.code);return d;
 }
 const gh=(path,method='GET',body)=>request('https://api.github.com/repos/'+REPO+(path?'/'+path:''),{method,headers:{Authorization:'Bearer '+env.GITHUB_TOKEN,Accept:'application/vnd.github+json','Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
 const meta=(path,params={})=>request('https://graph.facebook.com/v27.0/'+path+'?'+new URLSearchParams({...params,appsecret_proof:proof}),{method:'GET',headers:{Authorization:'Bearer '+env.META_PAGE_ACCESS_TOKEN}});
 const repo=await gh('');assert.equal(repo.visibility,'public');
 const main=await gh('git/ref/heads/main');assert.equal(main.object.sha,env.GITHUB_SHA,'Stale workflow release');
 assert.equal((await meta('me',{fields:'id'})).id,PAGE,'Wrong Page credential');
 const rr=await transport(REGISTRY,{method:'GET',redirect:'error',signal:AbortSignal.timeout(20000),headers:{'Cache-Control':'no-cache'}});assert(rr.ok,'Approved R2 registry unavailable');
 const text=await rr.text();assert(text.length<=512000);const registry=validateRegistry(JSON.parse(text));
 async function listing(edge,fields){
  const rows=[];let after;const cursors=new Set();
  for(let i=0;i<20;i++){
   const r=await meta(PAGE+'/'+edge,{fields,limit:'100',...(after?{after}:{})});assert(Array.isArray(r.data));rows.push(...r.data);
   if(!r.paging?.next)return rows;
   after=r.paging?.cursors?.after;assert(after&&!cursors.has(after),'Meta pagination incomplete');cursors.add(after);
  }throw Error('Meta history pagination limit; stop before sending');
 }
 let scheduled=await listing('scheduled_posts','id,message,scheduled_publish_time');
 const published=await listing('posts','id,message,created_time');
 // A repository issue is the durable journal, written BEFORE each external side effect.
 let issue,all=[];
 for(let page=1;page<=10;page++){const p=await gh('issues?state=all&per_page=100&page='+page);assert(Array.isArray(p));all.push(...p);if(p.length<100)break;assert(page<10,'Issue pagination incomplete');}
 const found=all.filter(x=>x.title===TITLE&&!x.pull_request);assert(found.length<=1,'Duplicate ledger');issue=found[0];
 let ledger=issue?JSON.parse(issue.body):{version:1,page:PAGE,items:[],alerts:{}};
 assert.equal(ledger.version,1);assert.equal(ledger.page,PAGE);assert(Array.isArray(ledger.items));assert(ledger.alerts&&typeof ledger.alerts==='object');
 const save=async()=>{
  assert(!audit,'Audit cannot write');const body=JSON.stringify(ledger,null,2);assert(body.length<60000,'Ledger capacity reached');
  if(!issue)issue=await gh('issues','POST',{title:TITLE,body});else issue=await gh('issues/'+issue.number,'PATCH',{body});
  assert.equal(issue.body,body,'Ledger write not confirmed');
 };
 async function notify(key,message){
  if(audit||ledger.alerts[key])return;
  assert(env.TELEGRAM_BOT_TOKEN&&env.TELEGRAM_CHAT_ID==='1548618770','Telegram configuration missing');
  ledger.alerts[key]={state:'requested',at:new Date(now).toISOString()};await save();
  const r=await request('https://api.telegram.org/bot'+env.TELEGRAM_BOT_TOKEN+'/sendMessage',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:env.TELEGRAM_CHAT_ID,text:message,disable_web_page_preview:true})});assert(r.ok&&r.result?.message_id,'Telegram not confirmed');
  ledger.alerts[key]={state:'delivered',messageId:r.result.message_id};await save();
 }
 let uploads=0;
 try{
  // Any uncertain upload blocks further sends. Never infer failure from an absent post.
  for(const entry of ledger.items){
   if(entry.state==='published')continue;
   const v=registry.videos.find(v=>v.videoSha256===entry.videoSha256);assert(v,'Previously scheduled video missing from registry');
   const matches=[...scheduled,...published].filter(p=>p.id===entry.postId||typeof p.message==='string'&&hash(normal(p.message))===v.captionSha256);
   const unique=[...new Map(matches.map(x=>[x.id,x])).values()];assert(unique.length<=1,'Duplicate remote Reel');
   let match=unique[0];
   // Page posts lists may omit an older Reel: use its durable post ID before
   // classifying it as absent. A GET failure remains blocked, never re-uploaded.
   if(!match&&entry.postId){
    const direct=await meta(entry.postId,{fields:'id,is_published,scheduled_publish_time'});
    assert.equal(direct.id,entry.postId);match=direct;
    if(direct.is_published===true)published.push(direct);
    else assert.equal(direct.is_published,false);
   }
   if(match){
    const isPublished=published.some(p=>p.id===match.id);
    if(!isPublished)assert.equal(Number(match.scheduled_publish_time)*1000,entry.dueAt,'Scheduled time changed externally');
    entry.postId=match.id;entry.state=isPublished?'published':'scheduled';
   }else throw Error('Reel needs reconciliation: episode '+entry.episode+' '+entry.state);
  }
  const occupied=new Set([...scheduled.map(p=>Number(p.scheduled_publish_time)*1000),...ledger.items.filter(i=>i.state==='scheduled').map(i=>i.dueAt)]);
  const available=selectCandidates(registry,ledger,[...scheduled,...published]);
  const targets=slots(now,occupied);
  if(audit)return {audit:true,remoteWrites:0,available:available.map(v=>v.episode),scheduled:scheduled.length,history:published.length,slots:targets.map(t=>new Date(t).toISOString())};
  await save();
  for(const [i,dueAt] of targets.entries()){
   const v=available[i];if(!v)break;
   // Verify exact approved R2 bytes before claiming or creating a Meta video.
   const r=await transport(v.url,{method:'GET',redirect:'error',signal:AbortSignal.timeout(30000)});assert(r.ok&&r.headers.get('content-type')?.startsWith('video/mp4'),'R2 MP4 unavailable');
   const length=Number(r.headers.get('content-length'));assert(length>0&&length<=50000000,'R2 video size limit');
   const reader=r.body.getReader(),parts=[];let size=0;
   while(true){const p=await reader.read();if(p.done)break;size+=p.value.length;if(size>length){await reader.cancel();throw Error('R2 size mismatch');}parts.push(p.value);}
   const bytes=Buffer.concat(parts);assert.equal(bytes.length,length);assert.equal(hash(bytes),v.videoSha256,'R2 checksum mismatch');
   assert(dueAt>Date.now()+15*60000||env.REELS_OFFLINE_TEST==='true','Slot too close');
   const entry={episode:v.episode,videoSha256:v.videoSha256,captionSha256:v.captionSha256,dueAt,state:'starting'};ledger.items.push(entry);await save();
   const reel=(params)=>request('https://graph.facebook.com/v27.0/'+PAGE+'/video_reels',{method:'POST',headers:{Authorization:'Bearer '+env.META_PAGE_ACCESS_TOKEN},body:new URLSearchParams({...params,appsecret_proof:proof})});
   const start=await reel({upload_phase:'start'});assert(/^\d{5,25}$/.test(start.video_id));
   entry.videoId=start.video_id;entry.state='uploading';await save();
   const upload=new URL(start.upload_url);assert.equal(upload.origin,'https://rupload.facebook.com');assert.equal(upload.pathname,'/video-upload/v27.0/'+entry.videoId);assert(!upload.search&&!upload.hash);
   const sent=await request(upload.href,{method:'POST',headers:{Authorization:'OAuth '+env.META_PAGE_ACCESS_TOKEN,offset:'0',file_size:String(length),'Content-Type':'application/octet-stream'},body:bytes});assert(sent.success);
   entry.state='submitting';await save();
   const finish=await reel({upload_phase:'finish',video_id:entry.videoId,video_state:'SCHEDULED',scheduled_publish_time:String(dueAt/1000),description:v.caption,is_ai_generated:'true'});assert(finish.success);
   entry.state='verifying';if(finish.post_id)entry.postId=PAGE+'_'+finish.post_id;await save();uploads++;
   let confirmed;
   for(let attempt=0;attempt<12;attempt++){
    // Meta may expose the exact post before its scheduled_posts index catches
    // up. Verify the returned ID directly instead of treating index lag as a
    // failed upload. The journal still blocks any second upload of this video.
    if(entry.postId){
     const direct=await meta(entry.postId,{fields:'id,message,is_published,scheduled_publish_time'}).catch(()=>null);
     if(direct?.id===entry.postId&&direct.is_published===false&&Number(direct.scheduled_publish_time)*1000===dueAt&&typeof direct.message==='string'&&hash(normal(direct.message))===v.captionSha256){confirmed=direct;break;}
    }
    scheduled=await listing('scheduled_posts','id,message,scheduled_publish_time');
    const matches=scheduled.filter(p=>Number(p.scheduled_publish_time)*1000===dueAt&&typeof p.message==='string'&&hash(normal(p.message))===v.captionSha256);assert(matches.length<=1);
    if(matches.length===1){confirmed=matches[0];break;}
    await new Promise(r=>setTimeout(r,2000));
   }
   assert(confirmed,'Meta schedule pending; do not retry upload');entry.postId=confirmed.id;entry.state='scheduled';await save();
  }
  const remaining=selectCandidates(registry,ledger,[...scheduled,...published]);
  const future=ledger.items.filter(i=>i.state==='scheduled'&&i.dueAt>now);
  const last=future.length?new Date(Math.max(...future.map(i=>i.dueAt))+7*3600000).toISOString().slice(0,10):null;
  if(remaining.length<=3){const key='stock:'+hash(JSON.stringify(registry.videos.map(v=>v.videoSha256)))+':'+(remaining.length?'low':'empty');await notify(key,'[NTTU] Kho video TikTok Kinh tế số còn '+remaining.length+' video chưa lên lịch. Facebook có '+future.length+' video chờ đăng lúc 20:00'+(last?', đến '+last:'')+'. Vui lòng bổ sung video đã duyệt; hệ thống không đăng lại video cũ.');}
  return {uploads,remaining:remaining.length,scheduled:future.map(i=>({episode:i.episode,dueAt:new Date(i.dueAt).toISOString(),postId:i.postId})),ledgerIssue:issue.number};
 }catch(e){
  // Generic alert suppresses credentials, provider URLs, and raw exception text.
  await notify('error:'+new Date(now+7*3600000).toISOString().slice(0,10),'[NTTU] Tự bổ sung video Facebook gặp lỗi. Hãy kiểm tra Actions và sổ đối soát Reels; không chạy lại việc tải lên khi trạng thái chưa rõ.').catch(()=>{});
  throw e;
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 run(process.env,{audit:process.env.REELS_AUDIT_ONLY==='true'}).then(async result=>{console.log(JSON.stringify(result));if(process.env.GITHUB_STEP_SUMMARY)await appendFile(process.env.GITHUB_STEP_SUMMARY,'```json\n'+JSON.stringify(result,null,2)+'\n```\n');}).catch(e=>{console.error('Reels automation failed:',e.message);process.exitCode=1;});
}
