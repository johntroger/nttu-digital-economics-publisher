import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const taskTemporaryRoot = process.env.PROJECT_TASK_TMP ?? process.env.NODE_COMPILE_CACHE;
assert(taskTemporaryRoot, 'Run through the cleanup wrapper.');
const folder = join(taskTemporaryRoot, 'reels-mock');
await mkdir(folder, { recursive: true });
const bytes = Buffer.from('offline-approved-mp4');
const hash = value => createHash('sha256').update(value).digest('hex');
const manifest = {
  videos: Array.from({ length: 10 }, (_, i) => {
    const episode = String(i + 12);
    return { episode, caption: 'Approved caption ' + episode, captionSha256: hash('Approved caption ' + episode),
      videoSha256: hash(bytes), url: `https://pub-751a772785f5411eab19ef8f5c688466.r2.dev/tap-${episode}-${hash(bytes)}.mp4` };
  }),
  costCheck: { checkedAt: new Date().toISOString(), r2: {
    storageClass: 'Standard', storageBytes: 906490000, classA: 921, classB: 1690,
  }, maxR2Reads: 10, maxExtraStorageBytes: 3441649 },
};
const mockFile = join(folder, 'mock.mjs');
await writeFile(mockFile, `
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
const statePath = ${JSON.stringify(join(folder, 'state.json'))};
const manifest = JSON.parse(Buffer.from(process.env.FACEBOOK_REELS_MANIFEST, 'base64'));
let state = await readFile(statePath, 'utf8').then(JSON.parse).catch(() => ({items:[],uploads:0}));
const persist = () => writeFile(statePath, JSON.stringify(state));
globalThis.fetch = async (input, init = {}) => {
 const url = new URL(input);
 if (url.host.endsWith('.r2.dev')) {
  assert.equal(init.method, undefined);
  return new Response(Buffer.from('offline-approved-mp4'), {headers:{'Content-Type':'video/mp4','Content-Length':'20'}});
 }
 const page='817593604765443';
 if (url.host === 'rupload.facebook.com') {
  assert(Buffer.isBuffer(init.body));
  assert.equal(init.headers.file_size, '20');
  assert.equal(init.headers.file_url, undefined);
  state.uploads++; await persist();
  return Response.json({success:true});
 }
 assert.equal(url.origin,'https://graph.facebook.com');
 if (!init.method) {
  if (url.pathname.endsWith('/me')) return Response.json({id:page});
  if (url.pathname.endsWith('/scheduled_posts')) return Response.json({data:state.items});
  const row=state.items.find(row=>url.pathname.endsWith('/'+row.id));
  assert(row);
  return Response.json({...row,is_published:false});
 }
 assert.equal(init.method,'POST');
 assert.equal(url.pathname,'/v27.0/'+page+'/video_reels');
 const form=init.body;
 if (form.get('upload_phase')==='start') {
  const id=String(7000000000000000+state.items.length);
  return Response.json({video_id:id,upload_url:'https://rupload.facebook.com/video-upload/v27.0/'+id});
 }
 assert.equal(form.get('video_state'),'SCHEDULED');
 const video=manifest.videos[state.items.length];
 assert.equal(form.get('description'),video.caption);
 assert.equal(form.get('is_ai_generated'),'true');
 const id=String(8000000000000000+state.items.length);
 state.items.push({id:page+'_'+id,message:video.caption,scheduled_publish_time:Number(form.get('scheduled_publish_time'))});
 await persist();
 return Response.json({success:true,post_id:id});
};
`);
const runtime = resolve('scripts/facebook-reels-schedule.mjs');
const environment = { ...process.env, GITHUB_ACTIONS: 'false',
  META_PAGE_ACCESS_TOKEN: 'offline-token', META_APP_SECRET: 'offline-secret',
  FACEBOOK_REELS_MANIFEST: Buffer.from(JSON.stringify(manifest)).toString('base64') };
// Exercise the legacy GitHub wrapper as well as the local task wrapper.
delete environment.PROJECT_TASK_TMP;
function run() {
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(mockFile).href, runtime, '--apply'], {
    cwd: folder, env: environment, encoding: 'utf8', timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr);
}
run();
const first = JSON.parse(await readFile(join(folder, 'state.json'), 'utf8'));
assert.equal(first.items.length, 10);
assert.equal(first.uploads, 10);
assert(first.items.every(item => new Date(item.scheduled_publish_time * 1000).getUTCHours() === 13));
run();
const second = JSON.parse(await readFile(join(folder, 'state.json'), 'utf8'));
assert.deepEqual(second, first, 'Replay must not create more Reels.');
console.log('Offline batch 12–21: 10 binary uploads, exact 20:00 Vietnam, replay creates zero duplicates.');
