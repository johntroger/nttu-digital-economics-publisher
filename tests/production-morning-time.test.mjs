import test from 'node:test';
import assert from 'node:assert/strict';
import {runnerFixture} from './helpers/production-runner-http.mjs';
import {runSimulatedActionsRunner} from '../scripts/production-actions-runner.mjs';
import {LIVE_TEST_TIME} from './helpers/production-live-fixture.mjs';

test('configured 08:00 permit publishes once and watchdog uses the same due time',async()=>{
 const f=await runnerFixture();
 try{
  const due=LIVE_TEST_TIME-2*3600000;
  f.env.PRODUCTION_PUBLISH_TIME='08:00';
  f.db.exec('UPDATE production_send_permits SET revoked=1');
  f.db.prepare("INSERT INTO production_send_permits(id,page_id,version_id,caption,checksum,business_date,due_at,expires_at,actor,approved_at) SELECT 'morning-permit',page_id,version_id,caption,checksum,business_date,?,?,actor,? FROM production_send_permits LIMIT 1").run(due,due+3600000,due-1000);
  f.setTime(due-1);
  assert.equal((await runSimulatedActionsRunner(f.options)).state,'publication_approval_required');
  assert.equal(f.postCount(),0);
  f.setTime(due);
  assert.equal((await runSimulatedActionsRunner(f.options)).state,'confirmed');
  assert.equal((await runSimulatedActionsRunner(f.options)).state,'day_complete');
  assert.equal(f.postCount(),1);
  f.db.prepare("UPDATE production_publisher_runtime SET last_received_at=?,last_complete_at=?,state='runner_completed' WHERE id=1").run(due-1000,due-1000);
  f.setTime(due+21*60000);
  assert.equal((await f.request('/runner/watchdog')).status,503);
 }finally{await f.dispose();}
});

test('08:00 configuration rejects a permit still pinned to 10:00',async()=>{
 const f=await runnerFixture();
 try{
  f.env.PRODUCTION_PUBLISH_TIME='08:00';
  const r=await f.request('/runner/claim',{runner:crypto.randomUUID()});
  assert.equal(r.status,409);
  assert.equal((await r.json()).error,'RUNNER_PERMIT_TIME_INVALID');
  assert.equal(f.postCount(),0);
 }finally{await f.dispose();}
});
