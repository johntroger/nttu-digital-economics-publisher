import {test} from 'node:test';
import assert from 'node:assert/strict';
import {run,PAGE,REPO,ORIGIN,REGISTRY,hash,slots,validateRegistry} from '../scripts/nttu-reels-auto.mjs';
const env={GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:REPO,GITHUB_REF:'refs/heads/main',GITHUB_WORKFLOW_REF:REPO+'/.github/workflows/facebook-nttu-reels.yml@refs/heads/main',GITHUB_EVENT_NAME:'workflow_dispatch',RUNNER_ENVIRONMENT:'github-hosted',PRODUCTION_REELS_ENABLED:'true',META_PAGE_ACCESS_TOKEN:'mock',META_APP_SECRET:'mock',GITHUB_TOKEN:'mock',GITHUB_SHA:'a'.repeat(40),TELEGRAM_BOT_TOKEN:'mock',TELEGRAM_CHAT_ID:'1548618770'};
function fixture({failStart=false,badBytes=false,failFinish=false,indexLag=false}={}){
 const bytes=new Map(),videos=Array.from({length:10},(_,i)=>{const episode=String(22+i),b=Buffer.from('approved video '+episode);const sha=hash(b);const v={episode,caption:'Approved NTTU caption for episode '+episode,videoSha256:sha,approval:'owner-approved-nttu-tiktok'};v.captionSha256=hash(v.caption);v.url=ORIGIN+'/tap-'+episode+'-'+sha+'.mp4';bytes.set(v.url,b);return v;});
 const registry={version:1,page:PAGE,source:'nttu-tiktok-approved',history:[],videos};
 const s={journal:null,scheduled:[],published:[],starts:0,uploads:0,alerts:0,writes:0};
 const transport=async(input,init={})=>{
  const u=new URL(input),method=init.method??'GET';
  if(u.href===REGISTRY)return Response.json(registry);
  if(bytes.has(u.href)){const b=badBytes?Buffer.from('broken'):bytes.get(u.href);return new Response(b,{headers:{'content-type':'video/mp4','content-length':String(b.length)}});}
  if(u.hostname==='api.github.com'){
   if(u.pathname.endsWith('/git/ref/heads/main'))return Response.json({object:{sha:env.GITHUB_SHA}});
   if(u.pathname.endsWith('/'+REPO))return Response.json({visibility:'public'});
   if(method==='GET')return Response.json(s.journal?[{number:1,title:'[Operations] NTTU Facebook Reels ledger',body:s.journal}]:[]);
   s.writes++;s.journal=JSON.parse(init.body).body;return Response.json({number:1,body:s.journal});
  }
  if(u.hostname==='api.telegram.org'){s.alerts++;return Response.json({ok:true,result:{message_id:s.alerts}});}
  if(u.hostname==='rupload.facebook.com'){assert.equal(JSON.parse(s.journal).items.at(-1).state,'uploading');s.uploads++;return Response.json({success:true});}
  assert.equal(u.hostname,'graph.facebook.com');
  if(method==='GET'){
   if(u.pathname.endsWith('/me'))return Response.json({id:PAGE});
   if(u.pathname.endsWith('/scheduled_posts'))return Response.json({data:indexLag?[]:s.scheduled});
   if(u.pathname.endsWith('/posts'))return Response.json({data:s.published});
   const post=s.scheduled.find(p=>u.pathname.endsWith('/'+p.id));if(post)return Response.json({...post,is_published:false});
   throw Error('Unexpected Meta GET');
  }
  const f=init.body;
  if(f.get('upload_phase')==='start'){
   assert.equal(JSON.parse(s.journal).items.at(-1).state,'starting');s.starts++;if(failStart)throw Error('Ambiguous start');
   return Response.json({video_id:String(7000000000+s.starts),upload_url:'https://rupload.facebook.com/video-upload/v27.0/'+(7000000000+s.starts)});
  }
  assert.equal(JSON.parse(s.journal).items.at(-1).state,'submitting');assert.equal(f.get('video_state'),'SCHEDULED');
  const id=String(8000000000+s.starts);s.scheduled.push({id:PAGE+'_'+id,message:f.get('description'),scheduled_publish_time:Number(f.get('scheduled_publish_time'))});
  if(failFinish){failFinish=false;throw Error('Finish response lost');}
  return Response.json({success:true,post_id:id});
 };
 return {s,registry,transport};
}
test('Seven evenings, arbitrary new episodes, repeat and publish reconciliation never duplicate',async()=>{
 const f=fixture();const first=await run(env,f);assert.equal(first.uploads,7);assert.equal(first.remaining,3);assert.equal(f.s.starts,7);assert.equal(f.s.alerts,1);
 assert(first.scheduled.every(x=>x.dueAt.endsWith('T13:00:00.000Z')));
 await run(env,f);assert.equal(f.s.starts,7);assert.equal(f.s.alerts,1);
 const posted=f.s.scheduled.shift();f.s.published.push(posted);
 const next=await run(env,{...f,now:Date.now()+86400000});assert.equal(next.uploads,1);assert.equal(f.s.starts,8);
 assert.equal(JSON.parse(f.s.journal).items[0].state,'published');
});
test('Audit writes nothing; remotely scheduled and published captions are excluded',async()=>{
 const f=fixture();f.s.published.push({id:'old',message:f.registry.videos[0].caption});
 const r=await run(env,{...f,audit:true});assert.equal(r.available.length,9);assert.equal(f.s.writes,0);assert.equal(f.s.starts,0);assert.equal(f.s.alerts,0);
});
test('Direct post readback confirms schedule while the Meta schedule index is delayed',async()=>{
 const f=fixture({indexLag:true});const r=await run(env,f);assert.equal(r.uploads,7);assert.equal(f.s.starts,7);
 assert(JSON.parse(f.s.journal).items.every(i=>i.state==='scheduled'));
 const again=await run(env,f);assert.equal(again.uploads,0);assert.equal(f.s.starts,7,'A stale index must not reopen occupied slots');
});
test('Unknown start blocks next run without a second POST',async()=>{
 const f=fixture({failStart:true});await assert.rejects(run(env,f));await assert.rejects(run(env,f),/reconciliation/);assert.equal(f.s.starts,1);assert.equal(f.s.uploads,0);assert.equal(f.s.alerts,1);
});
test('Lost finish response reconciles remote result before any next upload',async()=>{
 const f=fixture({failFinish:true});await assert.rejects(run(env,f));assert.equal(f.s.starts,1);await run(env,f);assert.equal(f.s.starts,7);assert.equal(f.s.scheduled.length,7);
});
test('Bad bytes stop before Meta start; invalid sources and duplicated catalog are rejected',async()=>{
 const f=fixture({badBytes:true});await assert.rejects(run(env,f),/checksum/);assert.equal(f.s.starts,0);
 const r=fixture().registry;r.videos[0].url='https://example.com/video.mp4';assert.throws(()=>validateRegistry(r));
 const d=fixture().registry;d.videos.push(d.videos[0]);assert.throws(()=>validateRegistry(d));
});
test('Only trusted main workflow can run and late slots move to tomorrow',async()=>{
 const f=fixture();await assert.rejects(run({...env,GITHUB_REF:'refs/heads/other'},f));assert.equal(f.s.starts,0);
 assert.equal(new Date(slots(Date.parse('2026-12-07T19:45:00+07:00'),new Set())[0]).toISOString(),'2026-12-08T13:00:00.000Z');
});
