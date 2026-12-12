import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {refreshRunnerConnection} from '../scripts/production-runner-connection.mjs';
const now=1800000000000,old='a'.repeat(64),fresh='b'.repeat(64),release='c'.repeat(40);
function fixture(){
 const db=new DatabaseSync(':memory:');db.exec(`
 CREATE TABLE production_publisher_config(id INTEGER PRIMARY KEY,enabled INTEGER,revision INTEGER,connection_hash TEXT,active_job TEXT,blocked TEXT);
 INSERT INTO production_publisher_config VALUES(1,1,5,'${old}',NULL,NULL);
 CREATE TABLE application_state(environment TEXT,paused_by_user INTEGER,operation_generation INTEGER,maintenance_owner TEXT,blocked_reasons TEXT);
 INSERT INTO application_state VALUES('production',0,8,NULL,'[]');
 CREATE TABLE production_identity(id INTEGER,database_id TEXT);INSERT INTO production_identity VALUES(1,'09cdecc7-36a2-4196-950e-ef68b1ecd834');
 CREATE TABLE production_publisher_jobs(id TEXT PRIMARY KEY,state TEXT,tries INTEGER,next_at INTEGER);
 CREATE TABLE production_runner_sessions(job TEXT,expires_at INTEGER);
 CREATE TABLE production_publisher_attempts(id TEXT,job TEXT);
 CREATE TABLE editor_imports(batch_id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL);`);
 const env={CLOUDFLARE_API_TOKEN:'fixture',PRODUCTION_MONITOR_TOKEN:'f'.repeat(64),PRODUCTION_RUNNER_RELEASE:release};
 const f={db,env,checks:0,monitorReads:0,onMonitor:()=>{},expected:fresh,verified:true};
 f.provider={fingerprint:async()=>fresh,verify:async()=>{f.checks++;return {verified:f.verified,fingerprint:fresh};}};
 f.transport=async(url,init)=>{
  if(new URL(url).hostname.endsWith('workers.dev')){assert.equal(init.method,'GET');f.monitorReads++;f.onMonitor();return Response.json({environment:'production',release,databaseChecked:true,schemaReady:true,metaConfigured:true,metaConfigurationHash:f.expected});}
  assert.equal(new URL(url).hostname,'api.cloudflare.com');assert.equal(init.method,'POST');const q=JSON.parse(init.body).batch;db.exec('BEGIN');
  try{const result=q.map(x=>{const stmt=db.prepare(x.sql);const results=stmt.columns().length?stmt.all(...x.params):(stmt.run(...x.params),[]);return {success:true,results};});db.exec('COMMIT');return Response.json({success:true,result});}catch(e){db.exec('ROLLBACK');throw e;}
 };f.run=()=>refreshRunnerConnection(env,f.provider,{transport:f.transport,now});return f;
}
test('Fresh owner-installed matching credentials rebind idle config without opening gates',async()=>{
 const f=fixture();try{const r=await f.run();assert.equal(r.state,'rebound');assert.equal(r.facebookPosts,0);assert.equal(f.checks,1);assert.equal(f.monitorReads,2);assert.deepEqual({...f.db.prepare('SELECT * FROM production_publisher_config').get()},{id:1,enabled:1,revision:6,connection_hash:fresh,active_job:null,blocked:null});assert.equal((await f.run()).state,'unchanged');assert.equal(f.checks,1);}finally{f.db.close();}
});
test('Wrong Worker credential, invalid proof, pause or pending intent never rebind',async()=>{
 for(const mode of ['worker','proof','paused','intent']){const f=fixture();try{
  if(mode==='worker')f.expected=old;if(mode==='proof')f.verified=false;
  if(mode==='paused')f.db.exec('UPDATE application_state SET paused_by_user=1');
  if(mode==='intent')f.db.exec("INSERT INTO production_publisher_jobs VALUES('other','requested',1,NULL)");
  await assert.rejects(f.run());assert.equal(f.db.prepare('SELECT connection_hash FROM production_publisher_config').get().connection_hash,old);assert.equal(f.db.prepare('SELECT count(*) n FROM editor_imports').get().n,0);
 }finally{f.db.close();}}
});
test('Only expired held job with zero attempts can be cancelled during verified rotation',async()=>{
 for(const mode of ['safe','live','attempt']){const f=fixture();try{
  f.db.exec("INSERT INTO production_publisher_jobs VALUES('old','held',0,NULL);UPDATE production_publisher_config SET active_job='old'");
  f.db.prepare('INSERT INTO production_runner_sessions VALUES(?,?)').run('old',mode==='live'?now+1:now-1);
  if(mode==='attempt')f.db.exec("INSERT INTO production_publisher_attempts VALUES('t','old')");
  if(mode==='safe'){assert.equal((await f.run()).cancelledUnsentStaleJob,true);assert.equal(f.db.prepare('SELECT state FROM production_publisher_jobs').get().state,'cancelled');}
  else{await assert.rejects(f.run());assert.equal(f.db.prepare('SELECT state FROM production_publisher_jobs').get().state,'held');}
 }finally{f.db.close();}}
});
test('Generation change after verification refuses the entire transaction',async()=>{
 const f=fixture();try{
  f.db.exec("INSERT INTO production_publisher_jobs VALUES('old','held',0,NULL);INSERT INTO production_runner_sessions VALUES('old',1);UPDATE production_publisher_config SET active_job='old'");
  f.onMonitor=()=>{if(f.monitorReads===2)f.db.exec('UPDATE application_state SET operation_generation=operation_generation+1');};
  await assert.rejects(f.run());assert.equal(f.db.prepare('SELECT connection_hash FROM production_publisher_config').get().connection_hash,old);assert.equal(f.db.prepare('SELECT state FROM production_publisher_jobs').get().state,'held');assert.equal(f.db.prepare('SELECT count(*) n FROM editor_imports').get().n,0);
 }finally{f.db.close();}
});
