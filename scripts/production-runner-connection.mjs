// Rebind an idle publisher only after fresh verification of the credentials
// already installed by the owner in GitHub AND the management Worker.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
const ACCOUNT='4d46e32e5c27ff522ee857308a53e729',DATABASE='09cdecc7-36a2-4196-950e-ef68b1ecd834';
const ORIGIN='https://nttu-publisher-production.nttu-kts-johntroger.workers.dev';
export async function refreshRunnerConnection(env,provider,{transport=fetch,now=Date.now()}={}){
 assert(env.CLOUDFLARE_API_TOKEN&&/^[a-f0-9]{64}$/.test(env.PRODUCTION_MONITOR_TOKEN??''),'RUNNER_CONNECTION_SYNC_CONFIG');
 const expected=await provider.fingerprint();assert(/^[a-f0-9]{64}$/.test(expected));
 async function monitor(){
  const r=await transport(ORIGIN+'/api/production/monitor',{method:'GET',redirect:'error',headers:{Authorization:'Bearer '+env.PRODUCTION_MONITOR_TOKEN},signal:AbortSignal.timeout(15000)});assert(r.ok,'RUNNER_CONNECTION_STATUS_UNAVAILABLE');const s=await r.json();
  assert(s.environment==='production'&&s.release===env.PRODUCTION_RUNNER_RELEASE&&s.databaseChecked===true&&s.schemaReady===true&&s.metaConfigured===true&&s.metaConfigurationHash===expected,'RUNNER_CONNECTION_CONFIG_MISMATCH');return s;
 }
 async function batch(q){const r=await transport(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/d1/database/${DATABASE}/query`,{method:'POST',redirect:'error',headers:{Authorization:'Bearer '+env.CLOUDFLARE_API_TOKEN,'Content-Type':'application/json'},body:JSON.stringify({batch:q}),signal:AbortSignal.timeout(30000)});const d=await r.json();assert(r.ok&&d.success&&d.result?.length===q.length&&d.result.every(x=>x.success),'RUNNER_CONNECTION_DATABASE');return d.result;}
 const sql=`SELECT c.*,a.paused_by_user,a.operation_generation,a.maintenance_owner,a.blocked_reasons,i.database_id,
 j.state job_state,j.tries,s.expires_at session_expires,
 (SELECT count(*) FROM production_publisher_jobs WHERE state IN ('requested','unknown','retry_wait')) unresolved,
 (SELECT count(*) FROM production_publisher_attempts WHERE job=c.active_job) attempts
 FROM production_publisher_config c JOIN application_state a ON a.environment='production' JOIN production_identity i ON i.id=1
 LEFT JOIN production_publisher_jobs j ON j.id=c.active_job LEFT JOIN production_runner_sessions s ON s.job=j.id WHERE c.id=1`;
 await monitor();const state=(await batch([{sql,params:[]}]))[0].results[0];assert.equal(state.database_id,DATABASE);
 if(state.connection_hash===expected)return {state:'unchanged'};
 assert(state.enabled===1&&state.paused_by_user===0&&state.maintenance_owner===null&&state.blocked_reasons==='[]'&&state.blocked===null&&state.unresolved===0,'RUNNER_CONNECTION_REBIND_BLOCKED');
 const stale=state.active_job!==null;
 if(stale)assert(state.job_state==='held'&&state.tries===0&&state.attempts===0&&state.session_expires<=now,'RUNNER_CONNECTION_REBIND_IN_FLIGHT');
 const proof=await provider.verify(now);assert(proof.verified===true&&proof.fingerprint===expected,'RUNNER_CONNECTION_VERIFY_FAILED');
 await monitor();
 const guard=`SELECT 1 FROM (${sql}) x WHERE connection_hash=? AND revision=? AND operation_generation=? AND active_job IS ?
 AND enabled=1 AND paused_by_user=0 AND maintenance_owner IS NULL AND blocked_reasons='[]' AND blocked IS NULL AND unresolved=0
 AND (active_job IS NULL OR (job_state='held' AND tries=0 AND attempts=0 AND session_expires<=?))`;
 const marker='runner-connection-refresh:'+randomUUID();
 const changed=await batch([
  {sql:`INSERT INTO editor_imports(batch_id,fingerprint) SELECT ?,CASE WHEN EXISTS(${guard}) THEN ? ELSE NULL END`,params:[marker,state.connection_hash,state.revision,state.operation_generation,state.active_job,now,expected]},
  {sql:"UPDATE production_publisher_jobs SET state='cancelled',next_at=NULL WHERE id=? AND state='held' AND tries=0 AND NOT EXISTS(SELECT 1 FROM production_publisher_attempts WHERE job=production_publisher_jobs.id)",params:[state.active_job]},
  {sql:'UPDATE production_publisher_config SET connection_hash=?,revision=revision+1,active_job=NULL WHERE id=1 AND connection_hash=? AND revision=? RETURNING connection_hash',params:[expected,state.connection_hash,state.revision]},
 ]);
 assert.equal(changed[2].results?.[0]?.connection_hash,expected,'RUNNER_CONNECTION_REBIND_LOST');
 return {state:'rebound',cancelledUnsentStaleJob:stale,readOnlyMeta:true,facebookPosts:0};
}
