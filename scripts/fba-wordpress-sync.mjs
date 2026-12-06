// A trusted Node-only importer. It prepares future permits, never posts to Meta.
import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {trustedRunnerContext} from './production-runner-live.mjs';
import {businessDate,scheduledInstant} from '../src/domain/policy.ts';
import {catalogue,boundedFetch,buildWordPressItem,hash,OWNER,PAGE} from './fba-wordpress-source.mjs';
import {normalizedBody} from '../src/domain/content.ts';
import {WORDPRESS_ORIGIN,WORDPRESS_AUTHORIZATION} from '../src/domain/wordpress.ts';
export const DATABASE='09cdecc7-36a2-4196-950e-ef68b1ecd834';
export const ACCOUNT='4d46e32e5c27ff522ee857308a53e729';
export function cloudDatabase(token,transport=fetch){
 assert(token);return {async batch(statements){
  const r=await transport(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/d1/database/${DATABASE}/query`,{method:'POST',redirect:'error',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({batch:statements}),signal:AbortSignal.timeout(30000)});
  const j=await r.json();assert(r.ok&&j.success&&j.result?.length===statements.length&&j.result.every(x=>x.success),'WORDPRESS_DATABASE_'+r.status);return j.result;
 }};
}
const select=async(db,sql,params=[])=>(await db.batch([{sql,params}]))[0].results;
export async function sourceSnapshot(db){
 assert.equal((await select(db,'SELECT database_id FROM production_identity WHERE id=1'))[0]?.database_id,DATABASE);
 const state=(await select(db,"SELECT c.*,a.paused_by_user,a.operation_generation,a.maintenance_owner,a.blocked_reasons FROM production_publisher_config c JOIN application_state a ON a.environment='production' WHERE c.id=1"))[0];
 assert(state.enabled===1&&state.paused_by_user===0&&!state.active_job&&!state.blocked&&state.maintenance_owner===null&&state.blocked_reasons==='[]','WORDPRESS_PUBLISHER_NOT_IDLE');
 assert.equal((await select(db,"SELECT count(*) n FROM production_publisher_jobs WHERE state IN ('held','requested','retry_wait','unknown')"))[0].n,0,'WORDPRESS_UNRESOLVED_JOB');
 return {state,usage:await select(db,'SELECT day,post,caption FROM production_publisher_usage'),permits:await select(db,'SELECT p.*,v.post_id FROM production_send_permits p JOIN post_versions v ON v.id=p.version_id WHERE p.revoked=0'),versions:await select(db,"SELECT p.id post_id,max(v.version) version FROM posts p JOIN post_versions v ON v.post_id=p.id WHERE p.batch_id='fba-wordpress-214' GROUP BY p.id"),library:await select(db,'SELECT * FROM cloud_library'),seen:await select(db,"SELECT batch_id FROM editor_imports WHERE batch_id LIKE 'fba-wordpress-seen:%'")};
}
export async function facebookSourceHistory(posts,env,transport=fetch){
 assert(env.META_PAGE_ACCESS_TOKEN&&env.META_APP_SECRET,'WORDPRESS_META_HISTORY_REQUIRED');
 const proof=createHmac('sha256',env.META_APP_SECRET).update(env.META_PAGE_ACCESS_TOKEN).digest('hex');
 const seen=new Set();let after;
 for(let page=0;page<5;page++){
  const url=new URL('https://graph.facebook.com/v26.0/'+PAGE+'/posts');url.searchParams.set('fields','message,attachments{url,target}');url.searchParams.set('limit','100');url.searchParams.set('appsecret_proof',proof);if(after)url.searchParams.set('after',after);
  const r=await transport(url,{method:'GET',redirect:'error',headers:{Authorization:'Bearer '+env.META_PAGE_ACCESS_TOKEN},signal:AbortSignal.timeout(12000)});assert(r.ok,'WORDPRESS_META_HISTORY_'+r.status);
  const body=await r.json();assert(Array.isArray(body.data)&&body.data.length<=100,'WORDPRESS_META_HISTORY_INVALID');
  for(const entry of body.data){const text=JSON.stringify(entry);for(const post of posts)if(text.includes(post.link))seen.add(post.id);}
  if(!body.paging?.next||!body.paging?.cursors?.after)break;after=body.paging.cursors.after;
 }
 return [...seen];
}
export async function prepareWordPress(db,{transport=fetch,now=Date.now(),history=[],posts:providedPosts}={}){
 const before=await sourceSnapshot(db),today=businessDate(new Date(now)),start=businessDate(new Date(now+86400000));
 const reserved=await select(db,"SELECT fingerprint FROM editor_imports WHERE batch_id LIKE 'fba-wordpress-test:%:intent'");
 const posts=providedPosts??await catalogue(transport);assert(posts.length,'WORDPRESS_EMPTY_CATALOGUE');
 const seen=new Set([...history,...before.seen.map(x=>Number(x.batch_id.split(':')[1])),...reserved.map(x=>JSON.parse(x.fingerprint).wordpressId)]);
 const used=new Set(before.usage.map(x=>x.post));
 const heldToday=new Set(before.permits.filter(x=>x.business_date===today&&x.expires_at>now).map(x=>x.post_id));
 for(const p of posts)if(before.usage.some(x=>x.caption.includes(p.link)))seen.add(p.id);
 const rows=[],skipped=[];const began=performance.now();let tried=0;
 for(const post of posts){
  if(rows.length===7)break;if(seen.has(post.id)||used.has('fba-wordpress:'+post.id)||heldToday.has('fba-wordpress:'+post.id))continue;
  assert(performance.now()-began<65000,'WORDPRESS_PREPARE_TIMEOUT');if(++tried>20)break;
  try{
   const media=JSON.parse((await boundedFetch(WORDPRESS_ORIGIN+'/wp-json/wp/v2/media/'+post.featured_media+'?_fields=id,mime_type,source_url',131072,transport)).bytes);
   assert(media.mime_type==='image/png','WORDPRESS_ORIGINAL_IMAGE_UNSUPPORTED');
   const {wordpressImageURL}=await import('../src/domain/wordpress.ts');assert(wordpressImageURL(media.source_url),'WORDPRESS_IMAGE_ORIGIN_INVALID');
   const downloaded=await boundedFetch(media.source_url,5242880,transport);const image=downloaded.bytes;
   const declared=downloaded.headers.get('content-length');if(declared!==null)assert.equal(Number(declared),image.length,'WORDPRESS_IMAGE_LENGTH_INVALID');
   const item=buildWordPressItem(post,media,image,now);
   // New receipt generation repairs prior versions invalidated by no-op edits.
   // Its identity stays stable on later syncs of the same source bytes.
   item.versionId+=':receipt-v2';
   const oldFile=before.library.find(x=>x.kind==='image'&&x.checksum===item.checksum&&x.state==='complete');
   item.libraryId=oldFile?.id??'wp-'+item.checksum;item.asset='library-'+item.libraryId;item.existingLibrary=!!oldFile;if(oldFile)item.storageKey=oldFile.storage_key;
   item.version=(before.versions.find(x=>x.post_id===item.postId)?.version??0)+1;
   const day=new Date(Date.parse(start+'T00:00:00Z')+rows.length*86400000).toISOString().slice(0,10);
   rows.push({...item,day,dueAt:scheduledInstant(day,'08:00').getTime(),expiresAt:scheduledInstant(day,'09:00').getTime()});
  }catch(error){skipped.push({id:post.id,title:post.title?.rendered,reason:error instanceof Error?error.message:'WORDPRESS_ITEM_INVALID'});}
 }
 if(!rows.length&&posts.some(p=>!seen.has(p.id)&&!used.has('fba-wordpress:'+p.id)&&!heldToday.has('fba-wordpress:'+p.id)))throw Error('WORDPRESS_NO_VALID_ORIGINAL_IMAGES');
 const additions=rows.filter(x=>!x.existingLibrary);assert(before.library.length+additions.length<=256&&before.library.reduce((n,x)=>n+x.size_bytes,0)+additions.reduce((n,x)=>n+x.bytes,0)<=104857600,'WORDPRESS_LIBRARY_LIMIT');
 const plan={id:'fba-sync:'+randomUUID(),authorization:WORDPRESS_AUTHORIZATION,stamp:new Date(now).toISOString(),now,start,today,rows,before,history:[...seen],skipped,totalPublished:posts.length};plan.fingerprint=hash(JSON.stringify(plan));return plan;
}
export function wordPressStatements(plan){
 const {rows,now,stamp,before}=plan;const result=[];const add=(sql,...params)=>result.push({sql,params});
 add(`INSERT INTO editor_imports VALUES(?,CASE WHEN EXISTS(SELECT 1 FROM production_publisher_config WHERE id=1 AND enabled=1 AND revision=? AND active_job IS NULL AND blocked IS NULL) AND EXISTS(SELECT 1 FROM application_state WHERE environment='production' AND paused_by_user=0 AND operation_generation=? AND maintenance_owner IS NULL AND blocked_reasons='[]') AND NOT EXISTS(SELECT 1 FROM production_publisher_jobs WHERE state IN ('held','requested','retry_wait','unknown')) AND (SELECT count(*) FROM production_publisher_usage)=? THEN ? ELSE NULL END)`,plan.id,before.state.revision,before.state.operation_generation,before.usage.length,plan.fingerprint);
 const json=JSON.stringify(rows),table='json_each(?)',f=k=>`json_extract(j.value,'$.${k}')`;
 // Confirmed history and current-day approvals are preserved. Only future slots
 // are replaced; original warehouse versions remain auditable, not deleted.
 add('UPDATE production_send_permits SET revoked=1 WHERE revoked=0 AND business_date>=?',plan.start);
 add("UPDATE post_versions SET status='quarantined' WHERE id IN(SELECT e.active_version_id FROM content_entries e JOIN posts p ON p.id=e.post_id WHERE p.batch_id!='fba-wordpress-214' AND NOT EXISTS(SELECT 1 FROM production_publisher_usage u WHERE u.post=p.id))");
 add(`INSERT OR IGNORE INTO cloud_library(id,kind,filename,checksum,storage_key,content_type,size_bytes,width,height,state,actor,created_at) SELECT ${f('libraryId')},'image','wp-'||${f('id')}||'.png',${f('checksum')},${f('storageKey')},'image/png',${f('bytes')},1080,1080,'complete',?,? FROM ${table} j`,OWNER,stamp,json);
 add(`INSERT OR IGNORE INTO assets SELECT 'library-'||l.id,l.storage_key,l.checksum,l.content_type,l.width,l.height,l.size_bytes,'complete' FROM cloud_library l JOIN ${table} j ON l.id=${f('libraryId')} WHERE l.state='complete'`,json);
 add(`INSERT OR IGNORE INTO posts SELECT ${f('postId')},'fba-wordpress-214','WP-'||${f('id')},'D','scheduled',? FROM ${table} j`,stamp,json);
 // Version identity pins public source revision and original image bytes.
 add(`INSERT OR IGNORE INTO post_versions(id,post_id,version,body,caption_title,image_headline,image_points,image_description,primary_audience,metadata_json,asset_id,status) SELECT ${f('versionId')},${f('postId')},${f('version')},${f('body')},${f('title')},${f('title')},'[]','Original WordPress featured image','prospective_student',json_extract(j.value,'$.metadata'),${f('asset')},'needs_review' FROM ${table} j`,json);
 add(`INSERT INTO content_entries SELECT ${f('postId')},${f('versionId')},${f('title')},'Đọc bài gốc trên website Khoa QTKD',10000+CAST(j.key AS INTEGER),'caption' FROM ${table} j WHERE 1 ON CONFLICT(post_id) DO UPDATE SET active_version_id=excluded.active_version_id,concept=excluded.concept,angle=excluded.angle,stage='caption' WHERE content_entries.active_version_id IS NOT excluded.active_version_id OR content_entries.concept IS NOT excluded.concept OR content_entries.angle IS NOT excluded.angle OR content_entries.stage!='caption'`,json);
 // Order-only changes must not fire entry_edit_revision and invalidate review.
 add(`UPDATE content_entries SET stable_order=(SELECT 10000+CAST(j.key AS INTEGER) FROM ${table} j WHERE ${f('postId')}=content_entries.post_id) WHERE post_id IN(SELECT ${f('postId')} FROM ${table} j) AND stable_order!=(SELECT 10000+CAST(j.key AS INTEGER) FROM ${table} j WHERE ${f('postId')}=content_entries.post_id)`,json,json,json);
 add(`INSERT OR IGNORE INTO sources SELECT ${f('versionId')}||':source',${f('title')},json_extract(j.value,'$.metadata.wordpress.revision'),json_extract(j.value,'$.metadata.wordpress.url'),'user_confirmation','verified',?,NULL FROM ${table} j`,stamp,json);
 add(`INSERT OR IGNORE INTO version_sources SELECT ${f('versionId')},${f('versionId')}||':source',json_extract(j.value,'$.ref') FROM ${table} j`,json);
 add(`INSERT OR IGNORE INTO asset_bindings SELECT v.id,v.asset_id,v.check_version,${f('checksum')} FROM ${table} j JOIN post_versions v ON v.id=${f('versionId')}`,json);
 add(`INSERT OR IGNORE INTO editor_revisions SELECT ${f('versionId')},NULL,NULL,'import',?,? FROM ${table} j`,OWNER,stamp,json);
 add(`INSERT OR IGNORE INTO cloud_reviews SELECT v.id||':review',v.id||':request',?,v.post_id,v.id,v.check_version,${f('checksum')},${f('footer')},json_array(json(json_extract(j.value,'$.sourceReceipt'))),v.body,${f('caption')},?, ?,? FROM ${table} j JOIN post_versions v ON v.id=${f('versionId')}`,plan.fingerprint,JSON.stringify({accuracy:true,usefulness:true,clarity:true,originality:true,visual_quality:true}),OWNER,stamp,json);
 add(`INSERT OR IGNORE INTO cloud_review_requests SELECT ${f('versionId')}||':request',?,${f('versionId')}||':review' FROM ${table} j`,plan.fingerprint,json);
 const keys=JSON.stringify(rows.map(x=>({...x,bodyKey:hash(normalizedBody(x.body))})));
 add(`INSERT INTO cloud_caption_keys SELECT ${f('bodyKey')},${f('postId')},${f('versionId')} FROM ${table} j WHERE 1 ON CONFLICT(post_id) DO UPDATE SET checksum=excluded.checksum,version_id=excluded.version_id`,keys);
 add(`INSERT INTO production_send_permits(id,page_id,version_id,caption,checksum,business_date,due_at,expires_at,mode,actor,approved_at) SELECT ?||':'||${f('day')},?,${f('versionId')},${f('caption')},${f('checksum')},${f('day')},${f('dueAt')},${f('expiresAt')},'normal',?,? FROM ${table} j`,plan.id,PAGE,OWNER,now,json);
 add('INSERT OR IGNORE INTO editor_imports SELECT ?||CAST(value AS TEXT),? FROM json_each(?)','fba-wordpress-seen:',plan.fingerprint,JSON.stringify(plan.history));
 add('UPDATE production_publisher_config SET revision=revision+1,stock_pending=1 WHERE id=1');
 add('INSERT INTO editor_imports VALUES(?,?)',plan.id+':complete',plan.fingerprint);
 return result;
}
export async function applyWordPress(db,plan){
 try{await db.batch(wordPressStatements(plan));}catch(error){
  const marker=await select(db,'SELECT fingerprint FROM editor_imports WHERE batch_id=?',[plan.id+':complete']);if(marker[0]?.fingerprint!==plan.fingerprint)throw error;
 }
 const live=await select(db,'SELECT p.*,v.post_id FROM production_send_permits p JOIN post_versions v ON v.id=p.version_id WHERE p.revoked=0 AND p.business_date>=? ORDER BY p.business_date',[plan.start]);
 assert.equal(live.length,plan.rows.length);for(const row of plan.rows)assert(live.some(x=>x.version_id===row.versionId&&x.due_at===row.dueAt&&x.caption===row.caption&&x.checksum===row.checksum));
 if(plan.rows.length){
  const {approvedProductionItems}=await import('../src/production/preview.ts');
  const env={DB:{prepare(sql){let params=[];return {bind(...p){params=p;return this;},spec(){return {sql,params};}};},batch(q){return db.batch(q.map(x=>x.spec()));}}};
  const approved=await approvedProductionItems(env,Date.now(),plan.rows.map(x=>x.versionId),'batch');
  assert(approved.length===plan.rows.length&&approved.every(x=>x.approvalValid),'WORDPRESS_SAVED_APPROVAL_INVALID');
 }
 return {source:WORDPRESS_ORIGIN+'/category/kinh-te-so/',start:plan.start,end:plan.rows.at(-1)?.day??null,count:plan.rows.length,time:'08:00',historyScanSeen:plan.history.length,skipped:plan.skipped,first:plan.rows[0]?{id:plan.rows[0].id,postId:plan.rows[0].postId,versionId:plan.rows[0].versionId,title:plan.rows[0].title,url:plan.rows[0].metadata.wordpress.url,captionSha256:hash(plan.rows[0].caption),imageSha256:plan.rows[0].checksum}:null,metaPosts:0};
}
export async function verifyWordPressWorkflow(env,transport=fetch){
 assert(trustedRunnerContext(env)&&env.PRODUCTION_WORDPRESS_ENABLED==='true','WORDPRESS_TRUSTED_WORKFLOW_REQUIRED');
 const run=await transport('https://api.github.com/repos/johntroger/nttu-digital-economics-publisher/actions/runs/'+env.GITHUB_RUN_ID,{headers:{Authorization:'Bearer '+env.GITHUB_TOKEN,Accept:'application/vnd.github+json'},redirect:'error',signal:AbortSignal.timeout(15000)});assert(run.ok);const identity=await run.json();assert(identity.head_sha===env.GITHUB_SHA&&identity.path==='.github/workflows/production-runner.yml'&&identity.event==='workflow_dispatch'&&identity.status==='in_progress');
}
export async function runWordPressSync(env,transport=fetch){
 await verifyWordPressWorkflow(env,transport);
 const db=cloudDatabase(env.CLOUDFLARE_API_TOKEN,transport);const posts=await catalogue(transport),history=await facebookSourceHistory(posts,env,transport);const plan=await prepareWordPress(db,{transport,history,posts});return applyWordPress(db,plan);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const timer=setTimeout(()=>{console.error('WORDPRESS_SYNC_TIMEOUT');process.exit(1);},110000);
 try{console.log(JSON.stringify(await runWordPressSync(process.env)));}finally{clearTimeout(timer);}
}
