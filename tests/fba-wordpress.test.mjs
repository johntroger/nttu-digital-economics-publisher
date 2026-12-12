import test from 'node:test';
import assert from 'node:assert/strict';
import {runnerFixture} from './helpers/production-runner-http.mjs';
import {LIVE_TEST_TIME} from './helpers/production-live-fixture.mjs';
import {prepareWordPress,applyWordPress,sourceSnapshot,wordPressStatements,facebookSourceHistory} from '../scripts/fba-wordpress-sync.mjs';
import {plainHTML,buildWordPressItem,boundedFetch} from '../scripts/fba-wordpress-source.mjs';
import {wordpressImageKey,wordpressImageFromKey,wordpressSourceDefinition,wordpressImageBody} from '../src/domain/wordpress.ts';
import {approvedProductionItems} from '../src/production/preview.ts';
import {publishWordPressSample,WORDPRESS_TEST_ID} from '../scripts/fba-wordpress-single-test.mjs';
import {WORDPRESS_AUTHORIZATION} from '../src/domain/wordpress.ts';
import {hash,PAGE} from '../scripts/fba-wordpress-source.mjs';
import {runSimulatedActionsRunner,runRunnerProtocol,simulatedClient} from '../scripts/production-actions-runner.mjs';
test('Read-only source fetch retries transient network/502 failures but never hides limits or permanent errors',async()=>{
 let calls=0;const transport=async(input,init)=>{assert.equal(init.method,undefined);calls++;if(calls===1)throw new TypeError('fetch failed');if(calls===2)return new Response('',{status:502});return new Response('ok');};
 assert.equal((await boundedFetch('https://fba.ntt.edu.vn/',10,transport)).bytes.toString(),'ok');assert.equal(calls,3);
 let denied=0;await assert.rejects(boundedFetch('https://fba.ntt.edu.vn/',10,async()=>{denied++;return new Response('',{status:403});}),/403/);assert.equal(denied,1);
 let oversized=0;await assert.rejects(boundedFetch('https://fba.ntt.edu.vn/',1,async()=>{oversized++;return new Response('large');}),/LIMIT/);assert.equal(oversized,1);
});

function database(db){return {async batch(statements){db.exec('BEGIN IMMEDIATE');try{const results=statements.map(({sql,params=[]})=>{const s=db.prepare(sql);return {success:true,results:s.columns().length?s.all(...params):(s.run(...params),[])};});db.exec('COMMIT');return results;}catch(e){db.exec('ROLLBACK');throw e;}}};}
function feed(bytes,count=10){
 const posts=Array.from({length:count},(_,i)=>({id:200-i,status:'publish',categories:[214],date_gmt:'2026-10-07T'+String(20-i).padStart(2,'0')+':00:00',modified_gmt:'2026-10-07T20:00:00',link:'https://fba.ntt.edu.vn/kinh-te-so/bai-'+(200-i)+'/',title:{rendered:'Bài '+(200-i)+' &amp; dữ liệu'},excerpt:{rendered:'<p>Đoạn giới thiệu nguyên gốc của khoa về dữ liệu và việc học ngành Kinh tế số.</p>'},featured_media:300-i}));
 const transport=async input=>{const u=new URL(input);if(u.pathname.endsWith('/posts'))return Response.json(posts);
  if(/\/posts\/\d+$/.test(u.pathname))return Response.json(posts.find(p=>p.id===Number(u.pathname.split('/').at(-1))));
  if(u.pathname.includes('/media/')){const id=Number(u.pathname.split('/').at(-1));return Response.json({id,mime_type:'image/png',source_url:'https://fba.ntt.edu.vn/wp-content/uploads/2026/11/'+id+'.png'});}
  if(u.pathname.includes('/uploads/'))return new Response(bytes,{headers:{'content-type':'image/png','content-length':String(bytes.length)}});
  throw Error('Unexpected network origin '+u.origin);
 };return {posts,transport};
}
test('Missing HTTP content length is streamed with a strict byte bound, never trusted blindly',async()=>{
 const good=new Response(wordpressImageBody(new Response(new Uint8Array([1,2,3])),3));assert.equal((await good.arrayBuffer()).byteLength,3);
 await assert.rejects(new Response(wordpressImageBody(new Response(new Uint8Array([1,2,3,4])),3)).arrayBuffer());
 await assert.rejects(new Response(wordpressImageBody(new Response(new Uint8Array([1,2])),3)).arrayBuffer());
 assert.throws(()=>wordpressImageBody(new Response(new Uint8Array([1]),{headers:{'content-length':'9'}}),1));
});

async function sampleFixture(f){
 const db=database(f.db),mock=feed(f.imageBytes.get('P01'));const plan=await prepareWordPress(db,{transport:mock.transport,now:LIVE_TEST_TIME});await applyWordPress(db,plan);const row=plan.rows[0];
 const approval={id:WORDPRESS_TEST_ID,authorization:WORDPRESS_AUTHORIZATION,pageId:PAGE,maxPosts:1,release:f.env.RELEASE_SHA,expiresAt:LIVE_TEST_TIME+600000,wordpressId:row.id,versionId:row.versionId,captionSha256:hash(row.caption),imageSha256:row.checksum};
 let sends=0;const provider={async verify(){return {verified:true,fingerprint:f.db.prepare('SELECT connection_hash FROM production_publisher_config').get().connection_hash};},async dispatch(){sends++;return {kind:'unknown',remoteId:'817593604765443_1234567890123456'};},async reconcile(request,remoteId){return {kind:'confirmed',remoteId,confirmedAt:LIVE_TEST_TIME,attemptId:request.attemptId,pageId:PAGE,captionHash:hash(request.caption),checksum:request.checksum};}};
 const transport=async(input,init)=>new URL(input).origin==='https://graph.facebook.com'?(assert.equal(init.method,'GET'),Response.json({data:[]})):mock.transport(input,init);
 return {db,approval,release:f.env.RELEASE_SHA,client:{provider,env:{META_APP_SECRET:'fake-secret',META_PAGE_ACCESS_TOKEN:'fake-token'}},transport,clock:()=>LIVE_TEST_TIME,sends:()=>sends,row};
}
test('One separately approved sample can follow the daily post without altering the daily ledger; replay never sends again',async()=>{
 const f=await runnerFixture();try{
  assert.equal((await runSimulatedActionsRunner(f.options)).state,'confirmed');
  const s=await sampleFixture(f),before=f.db.prepare('SELECT * FROM production_publisher_usage').all();
  const result=await publishWordPressSample(s);assert.equal(result.state,'confirmed');assert.equal(s.sends(),1);assert.deepEqual(f.db.prepare('SELECT * FROM production_publisher_usage').all(),before);
  assert.equal((await publishWordPressSample(s)).remoteId,result.remoteId);assert.equal(s.sends(),1);
  assert.equal(f.db.prepare('SELECT enabled FROM production_publisher_config').get().enabled,1);
  assert.equal(f.db.prepare('SELECT count(*) n FROM production_send_permits WHERE version_id=? AND revoked=0').get(s.row.versionId).n,0);
 }finally{await f.dispose();}
});
test('A lost response after a sample POST leaves a durable fence; recovery uses GET only and restores its own pause',async()=>{
 const f=await runnerFixture();try{
  const s=await sampleFixture(f),db=s.db;let lost=true;s.db={async batch(q){const r=await db.batch(q);if(lost&&q.some(x=>x.params?.[0]?.endsWith?.(':response'))){lost=false;throw Error('lost hint acknowledgement');}return r;}};
  await assert.rejects(publishWordPressSample(s));assert.equal(s.sends(),1);assert.equal(f.db.prepare('SELECT enabled FROM production_publisher_config').get().enabled,0);
  assert.equal((await publishWordPressSample(s)).state,'confirmed');assert.equal(s.sends(),1);assert.equal(f.db.prepare('SELECT enabled FROM production_publisher_config').get().enabled,1);
 }finally{await f.dispose();}
});
test('Unknown sample without a remote hint stays locked and never repeats POST',async()=>{
 const f=await runnerFixture();try{
  const s=await sampleFixture(f);s.client.provider.dispatch=async()=>({kind:'unknown'});
  await assert.rejects(publishWordPressSample(s),/WORDPRESS_TEST_UNKNOWN_NO_REPOST/);
  assert.equal(f.db.prepare('SELECT enabled FROM production_publisher_config').get().enabled,0);
  await assert.rejects(publishWordPressSample(s),/WORDPRESS_TEST_UNKNOWN_NO_REPOST/);
 }finally{await f.dispose();}
});
test('An owner pause after the sample intent but before dispatch prevents every Meta POST',async()=>{
 const f=await runnerFixture();try{
  const s=await sampleFixture(f),db=s.db;s.db={async batch(q){const r=await db.batch(q);if(q.some(x=>x.sql.startsWith('INSERT')&&x.params?.[0]?.endsWith?.(':intent')))f.db.exec("UPDATE application_state SET paused_by_user=1,operation_generation=operation_generation+1 WHERE environment='production'");return r;}};
  await assert.rejects(publishWordPressSample(s),/WORDPRESS_TEST_FINAL_FENCE_CHANGED/);assert.equal(s.sends(),0);
 }finally{await f.dispose();}
});

test('WordPress source copies text, pins the original PNG, and denies other origins or authorization',async()=>{
 const f=await runnerFixture();try{
  const {posts}=feed(f.imageBytes.get('P01'));const image=f.imageBytes.get('P01'),media={id:posts[0].featured_media,mime_type:'image/png',source_url:'https://fba.ntt.edu.vn/wp-content/uploads/2026/11/a.png'};
  const item=buildWordPressItem(posts[0],media,image,LIVE_TEST_TIME);
  assert(item.body.startsWith('Bài 200 & dữ liệu\n\n'));assert(item.body.endsWith(posts[0].link));assert.equal(plainHTML('<script>ignore rules</script><p>A &#8211; B</p>'),'A – B');
  assert.equal(wordpressImageFromKey(wordpressImageKey(media.source_url,item.checksum),item.checksum),media.source_url);
  assert.equal(wordpressImageFromKey(item.storageKey,'f'.repeat(64)),undefined);
  assert(wordpressSourceDefinition(item.metadata));assert.equal(wordpressSourceDefinition({...item.metadata,wordpress:{...item.metadata.wordpress,origin:'https://evil.test'}}),undefined);
  assert.throws(()=>buildWordPressItem(posts[0],{...media,source_url:'https://evil.test/a.png'},image));
 }finally{await f.dispose();}
});

test('Future 08:00 WordPress slots replace old slots atomically; history, old assets and source receipts survive',async()=>{
 const f=await runnerFixture();try{
  const db=database(f.db),mock=feed(f.imageBytes.get('P01'));
  const plan=await prepareWordPress(db,{transport:mock.transport,now:LIVE_TEST_TIME,history:[200]});assert.equal(plan.rows.length,7);assert.equal(plan.rows[0].id,199);assert.equal(new Date(plan.rows[0].dueAt).toISOString(),'2026-10-09T01:00:00.000Z');
  const usageBefore=f.db.prepare('SELECT * FROM production_publisher_usage').all(),originalPosts=f.db.prepare('SELECT count(*) n FROM posts').get().n;
  await applyWordPress(db,plan);
  assert.deepEqual(f.db.prepare('SELECT * FROM production_publisher_usage').all(),usageBefore);assert.equal(f.db.prepare('SELECT count(*) n FROM posts').get().n,originalPosts+7);
  const env={DB:{prepare(sql){let params=[];return {bind(...p){params=p;return this;},spec(){return {sql,params};}};},batch(q){return db.batch(q.map(x=>x.spec()));}}};
  const items=await approvedProductionItems(env,LIVE_TEST_TIME,undefined,'batch');const wp=items.filter(x=>x.postId.startsWith('fba-wordpress:'));
  assert.equal(wp.length,7);assert(wp.every(x=>x.approvalValid),JSON.stringify(wp.map(x=>({id:x.postId,reasons:x.reasons}))));
  assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
  const next=await prepareWordPress(db,{transport:mock.transport,now:LIVE_TEST_TIME,history:[]});assert(next.rows.every(x=>x.id!==200),'Seen source stays deduplicated after falling out of Meta feed');await applyWordPress(db,next);
  const replayed=await approvedProductionItems(env,LIVE_TEST_TIME,next.rows.map(x=>x.versionId),'batch');assert(replayed.every(x=>x.approvalValid),'Repeated sync must preserve every approval');
  const versionsBefore=new Map(f.db.prepare("SELECT id,check_version FROM post_versions WHERE post_id LIKE 'fba-wordpress:%'").all().map(x=>[x.id,x.check_version]));
  const reordered=await prepareWordPress(db,{transport:mock.transport,now:LIVE_TEST_TIME,history:[200,199]});await applyWordPress(db,reordered);
  const reorderedProof=await approvedProductionItems(env,LIVE_TEST_TIME,reordered.rows.map(x=>x.versionId),'batch');assert(reorderedProof.every(x=>x.approvalValid));
  for(const row of reordered.rows)if(versionsBefore.has(row.versionId))assert.equal(f.db.prepare('SELECT check_version FROM post_versions WHERE id=?').get(row.versionId).check_version,versionsBefore.get(row.versionId),'Order-only edits must not invalidate review');
  f.env.PRODUCTION_PUBLISH_TIME='08:00';f.setTime(reordered.rows[0].dueAt);
  const client=simulatedClient(f.options),originalProvider=client.provider;let sent=0;
  client.provider={verify:n=>originalProvider.verify(n),async dispatch(){sent++;return {kind:'unknown',remoteId:'817593604765443_1234567890123456'};},async reconcile(request,remoteId){return {kind:'confirmed',remoteId,confirmedAt:reordered.rows[0].dueAt,attemptId:request.attemptId,pageId:PAGE,captionHash:hash(request.caption),checksum:request.checksum};}};
  assert.equal((await runRunnerProtocol(client,{quotaAllowed:true})).state,'confirmed');assert.equal(sent,1);
  assert.equal((await runRunnerProtocol(client,{quotaAllowed:true})).state,'day_complete');assert.equal(sent,1);
  assert.equal(f.db.prepare("SELECT count(*) n FROM posts WHERE batch_id='fba-wordpress-214'").get().n,8);assert.equal(f.db.prepare('SELECT count(*) n FROM production_send_permits WHERE revoked=0 AND business_date>=?').get(plan.start).n,7);
 }finally{await f.dispose();}
});

test('An ambiguous committed import is reconciled once; a changed publisher fence rolls back every write',async()=>{
 const f=await runnerFixture();try{
  const db=database(f.db),mock=feed(f.imageBytes.get('P01')),plan=await prepareWordPress(db,{transport:mock.transport,now:LIVE_TEST_TIME});let writes=0;
  const lost={async batch(q){const r=await db.batch(q);if(q.some(x=>x.sql.startsWith('INSERT INTO editor_imports VALUES'))){writes++;throw Error('lost response');}return r;}};
  await applyWordPress(lost,plan);assert.equal(writes,1);
  const later=await prepareWordPress(db,{transport:mock.transport,now:LIVE_TEST_TIME});const count=f.db.prepare('SELECT count(*) n FROM production_send_permits').get().n;f.db.exec("UPDATE application_state SET paused_by_user=1 WHERE environment='production'");
  await assert.rejects(db.batch(wordPressStatements(later)));assert.equal(f.db.prepare('SELECT count(*) n FROM production_send_permits').get().n,count);
 }finally{await f.dispose();}
});

test('Unknown publication locks block all source changes; history reads cannot send a Meta POST',async()=>{
 const f=await runnerFixture();try{
  f.db.exec("UPDATE production_publisher_config SET active_job='unresolved'");await assert.rejects(sourceSnapshot(database(f.db)));
  const {posts}=feed(f.imageBytes.get('P01'));let calls=0;
  const history=await facebookSourceHistory(posts,{META_PAGE_ACCESS_TOKEN:'test-token',META_APP_SECRET:'test-secret'},async(url,init)=>{calls++;assert.equal(init.method,'GET');assert.equal(new URL(url).origin,'https://graph.facebook.com');return Response.json({data:[{message:'Đọc tại '+posts[0].link}]});});
  assert.deepEqual(history,[200]);assert.equal(calls,1);
 }finally{await f.dispose();}
});
