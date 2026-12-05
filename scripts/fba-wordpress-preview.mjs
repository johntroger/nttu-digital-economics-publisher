// Public preview + SELECT-only production metadata. Never applies a plan.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {prepareWordPress,cloudDatabase} from './fba-wordpress-sync.mjs';
const output=resolve('content/facebook-wordpress');mkdirSync(output,{recursive:true});
const cache=process.env.PROJECT_TASK_TMP??process.env.NODE_COMPILE_CACHE;assert(cache);
const auth=spawnSync(process.execPath,['node_modules/wrangler/bin/wrangler.js','whoami'],{encoding:'utf8',timeout:60000,env:{...process.env,WRANGLER_SEND_METRICS:'false',WRANGLER_LOG_PATH:resolve(cache,'auth.log')}});assert.equal(auth.status,0,'Cloudflare read-only session needed');
const token=readFileSync(resolve(process.env.APPDATA,'xdg.config/.wrangler/config/default.toml'),'utf8').match(/^oauth_token\s*=\s*"([^"]+)"/m)?.[1];assert(token);
const cloud=cloudDatabase(token);let remoteWrites=0;
const readOnly={async batch(statements){assert(statements.every(x=>/^SELECT\b/.test(x.sql)&&!x.sql.includes(';')),'Preview forbids all database mutations');return cloud.batch(statements);}};
const plan=await prepareWordPress(readOnly);
const receipt={checkedAt:new Date().toISOString(),source:'https://fba.ntt.edu.vn/category/kinh-te-so/',publishedArticles:plan.totalPublished,prepared:plan.rows.length,start:plan.start,end:plan.rows.at(-1)?.day,time:'08:00',oldFutureSlots:plan.before.permits.filter(x=>x.business_date>=plan.start).length,unresolvedJobs:0,remoteWrites,facebookPosts:0,productionApplied:false,skipped:plan.skipped,manualFacebookHistoryScan:'Required in trusted GitHub environment before activation',items:plan.rows.map(x=>({wordpressId:x.id,title:x.title,caption:x.caption,url:x.metadata.wordpress.url,image:x.metadata.wordpress.image,checksum:x.checksum,day:x.day}))};
writeFileSync(resolve(output,'preview.json'),JSON.stringify(receipt,null,2)+'\n');
const escape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const html='<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Nguồn WordPress cho Facebook NTTU</title><style>body{font:16px/1.6 system-ui;margin:32px auto;max-width:1000px;padding:0 20px;color:#163047;background:#f3f6f8}h1{font-size:30px}article{background:white;border:1px solid #d7e1e8;border-radius:12px;margin:24px 0;padding:24px;display:flow-root}img{width:280px;max-width:100%;float:right;margin:0 0 20px 24px}pre{white-space:pre-wrap;font:inherit}a{color:#075aa9}small{color:#52677a}</style><h1>Thay nguồn bài Facebook bằng WordPress</h1><p>Bản xem trước — chưa áp dụng production. '+receipt.publishedArticles+' bài đã xuất bản; '+receipt.prepared+' bài đầu dự kiến từ '+escape(receipt.start)+' lúc 08:00. Giữ nguyên lịch sử đăng và video 20:00.</p><p>Tự cập nhật hàng chờ mỗi ngày. Đối chiếu thêm lịch sử fanpage trước khi kích hoạt; không đăng lại cùng một URL bài viết.</p>'+receipt.items.map(x=>'<article><img src="'+escape(x.image)+'" alt="Ảnh gốc WordPress"><small>'+escape(x.day)+' · 08:00 · WP '+x.wordpressId+'</small><h2>'+escape(x.title)+'</h2><pre>'+escape(x.caption)+'</pre><a href="'+escape(x.url)+'">Mở bài gốc</a></article>').join('')+'<p>0 bài Facebook đã gửi; 0 thay đổi production trong bước xem trước.</p></html>';
writeFileSync(resolve(output,'preview.html'),html);
console.log(JSON.stringify({...receipt,items:receipt.items.map(x=>({id:x.wordpressId,title:x.title,day:x.day,image:x.image}))}));
