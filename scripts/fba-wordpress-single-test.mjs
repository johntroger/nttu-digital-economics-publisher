// Exactly one additional sample, explicitly authorized by the owner on 2026-12-05.
// The daily one-post-per-day ledger and its guards are never changed or bypassed.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {cloudDatabase,sourceSnapshot,verifyWordPressWorkflow,facebookSourceHistory} from './fba-wordpress-sync.mjs';
import {hash,PAGE,OWNER,boundedFetch,buildWordPressItem} from './fba-wordpress-source.mjs';
import {WORDPRESS_ORIGIN,WORDPRESS_AUTHORIZATION,wordpressImageURL} from '../src/domain/wordpress.ts';
import {approvedProductionItems} from '../src/production/preview.ts';
import {versionGuard} from '../src/cloud/version-guard.ts';
import {liveRunnerClient} from './production-runner-live.mjs';
export const WORDPRESS_TEST_ID='wordpress-source-test-20261205';
const select=async(db,sql,params=[])=>(await db.batch([{sql,params}]))[0].results;
const marker=async(db,id)=>(await select(db,'SELECT fingerprint FROM editor_imports WHERE batch_id=?',[id]))[0]?.fingerprint;
const approvalDB=db=>({DB:{prepare(sql){let params=[];return {bind(...p){params=p;return this;},spec(){return {sql,params};}};},batch(q){return db.batch(q.map(x=>x.spec()));}}});
export async function publishWordPressSample({db,approval,release,client,transport=fetch,clock=Date.now,assertRuntime=async()=>{}}){
 assert(approval?.id===WORDPRESS_TEST_ID&&approval.authorization===WORDPRESS_AUTHORIZATION&&approval.pageId===PAGE&&approval.maxPosts===1&&approval.release===release,'WORDPRESS_TEST_APPROVAL_REQUIRED');
 const key='fba-wordpress-test:'+approval.id,done=await marker(db,key+':confirmed');if(done)return JSON.parse(done);
 let intentText=await marker(db,key+':intent'),intent=intentText?JSON.parse(intentText):null;
 if(!intent){
  assert(Number.isSafeInteger(approval.expiresAt)&&approval.expiresAt>clock()&&approval.expiresAt<=clock()+3600000,'WORDPRESS_TEST_APPROVAL_EXPIRED');
  const before=await sourceSnapshot(db);
  const rows=await select(db,'SELECT v.*,a.checksum,a.size_bytes,e.active_version_id FROM post_versions v JOIN content_entries e ON e.active_version_id=v.id JOIN assets a ON a.id=v.asset_id WHERE v.id=?',[approval.versionId]);
  const row=rows[0];assert(row&&row.post_id==='fba-wordpress:'+approval.wordpressId,'WORDPRESS_TEST_ITEM_INVALID');
  const item=(await approvedProductionItems(approvalDB(db),clock(),row.id,'batch'))[0];assert(item?.approvalValid,'WORDPRESS_TEST_APPROVAL_INVALID');
  assert(item.imageChecksum===approval.imageSha256&&hash(item.caption)===approval.captionSha256,'WORDPRESS_TEST_BYTES_CHANGED');
  const meta=JSON.parse(row.metadata_json),w=meta.wordpress;assert(w?.authorization===WORDPRESS_AUTHORIZATION&&w.id===approval.wordpressId);
  const post=JSON.parse((await boundedFetch(WORDPRESS_ORIGIN+'/wp-json/wp/v2/posts/'+w.id+'?_fields=id,date_gmt,modified_gmt,status,link,title,excerpt,featured_media,categories',262144,transport)).bytes);
  assert(!(await facebookSourceHistory([post],client.env,transport)).length,'WORDPRESS_TEST_ALREADY_ON_PAGE');
  const media=JSON.parse((await boundedFetch(WORDPRESS_ORIGIN+'/wp-json/wp/v2/media/'+post.featured_media+'?_fields=id,mime_type,source_url',131072,transport)).bytes);assert(wordpressImageURL(media.source_url));
  const bytes=(await boundedFetch(media.source_url,5242880,transport)).bytes,fresh=buildWordPressItem(post,media,bytes,clock());
  assert(fresh.metadata.wordpress.revision===w.revision&&fresh.caption===item.caption&&fresh.checksum===item.imageChecksum,'WORDPRESS_TEST_SOURCE_CHANGED');
  const proof=await client.provider.verify(clock());assert(proof.verified&&proof.fingerprint===before.state.connection_hash,'WORDPRESS_TEST_META_INVALID');
  await assertRuntime();
  intent={attemptId:'wordpress-sample:'+randomUUID(),sentAt:clock(),pageId:PAGE,caption:item.caption,checksum:item.imageChecksum,versionId:row.id,wordpressId:w.id,sourceUrl:w.url,release,generation:before.state.operation_generation,lockRevision:before.state.revision+1,connection:proof.fingerprint,checkVersion:row.check_version};
  const write=[{sql:`INSERT INTO editor_imports SELECT ?,? WHERE EXISTS(SELECT 1 FROM production_publisher_config WHERE id=1 AND enabled=1 AND revision=? AND active_job IS NULL AND blocked IS NULL) AND EXISTS(SELECT 1 FROM application_state WHERE environment='production' AND paused_by_user=0 AND operation_generation=? AND maintenance_owner IS NULL AND blocked_reasons='[]') AND EXISTS(SELECT 1 FROM post_versions WHERE id=? AND check_version=?) AND ${versionGuard('?',clock())}`,params:[key+':intent',JSON.stringify(intent),before.state.revision,before.state.operation_generation,row.id,row.check_version,row.id]},
   {sql:'UPDATE production_send_permits SET revoked=1 WHERE version_id=? AND revoked=0 AND EXISTS(SELECT 1 FROM editor_imports WHERE batch_id=?)',params:[row.id,key+':intent']},
   {sql:'UPDATE production_publisher_config SET enabled=0,blocked=? WHERE id=1 AND active_job IS NULL AND blocked IS NULL AND EXISTS(SELECT 1 FROM editor_imports WHERE batch_id=?)',params:['wordpress_test_in_progress:'+approval.id,key+':intent']}];
  try{await db.batch(write);}catch(error){const persisted=await marker(db,key+':intent');if(persisted!==JSON.stringify(intent))throw error;}
  assert.equal(await marker(db,key+':intent'),JSON.stringify(intent),'WORDPRESS_TEST_INTENT_NOT_DURABLE');
  const allowed=await select(db,`SELECT 1 ok FROM production_publisher_config c JOIN application_state a ON a.environment='production' JOIN post_versions v ON v.id=? WHERE c.id=1 AND c.enabled=0 AND c.blocked=? AND c.revision=? AND c.active_job IS NULL AND c.connection_hash=? AND a.paused_by_user=0 AND a.operation_generation=? AND a.maintenance_owner IS NULL AND a.blocked_reasons='[]' AND v.check_version=? AND ${versionGuard('v.id',clock())}`,[row.id,'wordpress_test_in_progress:'+approval.id,intent.lockRevision,intent.connection,intent.generation,intent.checkVersion]);
  assert.equal(allowed.length,1,'WORDPRESS_TEST_FINAL_FENCE_CHANGED');
  const response=await client.provider.dispatch({...intent,bytes});
  // Persist the returned hint before GET reconciliation. Never repeat the POST.
  await db.batch([{sql:'INSERT OR IGNORE INTO editor_imports VALUES(?,?)',params:[key+':response',JSON.stringify(response)]}]);
 }
 const responseText=await marker(db,key+':response'),response=responseText?JSON.parse(responseText):null;
 let result={kind:'unknown'};
 if(response?.remoteId){for(let i=0;i<6;i++){result=await client.provider.reconcile(intent,response.remoteId,clock);if(result.kind==='confirmed')break;if(i<5)await new Promise(resolve=>setTimeout(resolve,1500));}}
 else if(response&&response.kind!=='unknown')result=response;
 if(result.kind!=='confirmed'){
  const unknown=result.kind==='unknown';await db.batch([
   {sql:'INSERT OR IGNORE INTO editor_imports VALUES(?,?)',params:[key+':unresolved',JSON.stringify({kind:result.kind,remoteId:response?.remoteId??null,wordpressId:intent.wordpressId})]},
   ...(unknown?[{sql:"UPDATE production_publisher_config SET enabled=0,blocked=? WHERE id=1 AND blocked=?",params:['wordpress_test_unknown:'+approval.id,'wordpress_test_in_progress:'+approval.id]}]:[{sql:"UPDATE production_publisher_config SET enabled=1,blocked=NULL WHERE id=1 AND blocked=? AND EXISTS(SELECT 1 FROM application_state WHERE environment='production' AND paused_by_user=0 AND operation_generation=? AND maintenance_owner IS NULL AND blocked_reasons='[]')",params:['wordpress_test_in_progress:'+approval.id,intent.generation]}]),
   {sql:'INSERT OR IGNORE INTO notification_outbox(event_id,payload_json) VALUES(?,?)',params:[key+':needs-action',JSON.stringify({kind:'needs_reconciliation',environment:'production',page:'Ngành Kinh tế số - NTTU'})]}
  ]);throw Error(unknown?'WORDPRESS_TEST_UNKNOWN_NO_REPOST':'WORDPRESS_TEST_REJECTED_NO_RETRY');
 }
 assert(result.pageId===PAGE&&result.attemptId===intent.attemptId&&result.captionHash===hash(intent.caption)&&result.checksum===intent.checksum&&new RegExp('^'+PAGE+'_[1-9][0-9]{4,24}$').test(result.remoteId)&&result.confirmedAt>=Math.floor(intent.sentAt/1000)*1000&&result.confirmedAt<=clock()+1000,'WORDPRESS_TEST_RECEIPT_INVALID');
 const receipt={state:'confirmed',wordpressId:intent.wordpressId,source:intent.sourceUrl,remoteId:result.remoteId,url:'https://www.facebook.com/'+result.remoteId,confirmedAt:result.confirmedAt,captionSha256:hash(intent.caption),imageSha256:intent.checksum,pageId:PAGE,maxPosts:1};
 await db.batch([
  {sql:'INSERT OR IGNORE INTO editor_imports VALUES(?,?)',params:[key+':confirmed',JSON.stringify(receipt)]},
  {sql:'INSERT OR IGNORE INTO editor_imports VALUES(?,?)',params:['fba-wordpress-seen:'+intent.wordpressId,hash(JSON.stringify(receipt))]},
  {sql:"UPDATE post_versions SET status='quarantined' WHERE id=?",params:[intent.versionId]},
  {sql:'UPDATE production_send_permits SET revoked=1 WHERE version_id=?',params:[intent.versionId]},
  {sql:'INSERT OR IGNORE INTO notification_outbox(event_id,payload_json) VALUES(?,?)',params:[key+':published',JSON.stringify({kind:'published',environment:'production',page:'Ngành Kinh tế số - NTTU',url:receipt.url,time:new Date(receipt.confirmedAt).toISOString()})]},
  {sql:"UPDATE production_publisher_config SET enabled=1,blocked=NULL WHERE id=1 AND blocked IN (?,?) AND EXISTS(SELECT 1 FROM application_state WHERE environment='production' AND paused_by_user=0 AND operation_generation=? AND maintenance_owner IS NULL AND blocked_reasons='[]')",params:['wordpress_test_unknown:'+approval.id,'wordpress_test_in_progress:'+approval.id,intent.generation]}
 ]);
 return receipt;
}
export async function runWordPressSingleTest(env,transport=fetch){
 await verifyWordPressWorkflow(env,transport);assert.equal(env.GITHUB_RUN_ATTEMPT,'1','WORDPRESS_TEST_MANUAL_RERUN_DENIED');
 const approval=JSON.parse(env.PRODUCTION_WORDPRESS_TEST_APPROVAL??'null'),client=liveRunnerClient(env,transport);client.env=env;
 const result=await publishWordPressSample({db:cloudDatabase(env.CLOUDFLARE_API_TOKEN,transport),approval,release:env.PRODUCTION_RUNNER_RELEASE,client,transport,
  assertRuntime:async()=>{const state=await client.call('/runner/status');assert(state.enabled&&state.wordpressEnabled&&state.release===env.PRODUCTION_RUNNER_RELEASE,'WORDPRESS_TEST_RUNTIME_CLOSED');}});
 return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const timer=setTimeout(()=>{console.error('WORDPRESS_TEST_TIMEOUT_NO_REPOST');process.exit(1);},110000);
 try{const receipt=await runWordPressSingleTest(process.env);console.log('WORDPRESS_SAMPLE_RECEIPT='+Buffer.from(JSON.stringify(receipt)).toString('base64'));console.log(JSON.stringify(receipt));}finally{clearTimeout(timer);}
}
