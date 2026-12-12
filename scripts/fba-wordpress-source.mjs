import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {validateFile} from '../src/cloud/storage.ts';
import {composeCaption,FOOTER_VERSION} from '../src/domain/footer.ts';
import {WORDPRESS_ORIGIN,WORDPRESS_CATEGORY,WORDPRESS_AUTHORIZATION,wordpressImageURL,wordpressPostURL,wordpressImageKey} from '../src/domain/wordpress.ts';
export const hash=x=>createHash('sha256').update(x).digest('hex');
export const OWNER='tranthanhtung37@gmail.com';
export const PAGE='817593604765443';
const entities={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',ndash:'–',mdash:'—',hellip:'…',lsquo:'‘',rsquo:'’',ldquo:'“',rdquo:'”'};
export function plainHTML(html){
 assert.equal(typeof html,'string');assert(html.length<=2000000);
 return html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,'').replace(/<[^>]*>/g,' ').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,(m,x)=>{
  if(x.startsWith('#')){const n=x[1].toLowerCase()==='x'?parseInt(x.slice(2),16):Number(x.slice(1));return n>0&&n<=0x10ffff?String.fromCodePoint(n):'';}return entities[x.toLowerCase()]??m;
 }).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'').replace(/\s+/g,' ').trim();
}
export async function boundedFetch(url,limit,transport=fetch){
 let r;
 for(let attempt=0;attempt<3;attempt++){
  try{r=await transport(url,{redirect:'error',signal:AbortSignal.timeout(12000)});}
  catch(error){if(attempt===2||!(error instanceof TypeError||['AbortError','TimeoutError'].includes(error?.name)))throw error;await new Promise(resolve=>setTimeout(resolve,300*(attempt+1)));continue;}
  if([429,502,503,504].includes(r.status)&&attempt<2){await r.body?.cancel();await new Promise(resolve=>setTimeout(resolve,300*(attempt+1)));continue;}
  break;
 }
 assert(r?.ok,'WORDPRESS_HTTP_'+r?.status);
 const reader=r.body?.getReader();assert(reader);let size=0;const parts=[];
 while(true){const p=await reader.read();if(p.done)break;size+=p.value.length;if(size>limit){await reader.cancel();throw Error('WORDPRESS_RESPONSE_LIMIT');}parts.push(p.value);}
 return {bytes:Buffer.concat(parts),headers:r.headers};
}
export async function catalogue(transport=fetch){
 const path='/wp-json/wp/v2/posts?categories='+WORDPRESS_CATEGORY+'&status=publish&per_page=100&orderby=date&order=desc&_fields=id,date_gmt,modified_gmt,status,link,title,excerpt,featured_media,categories';
 const r=await boundedFetch(WORDPRESS_ORIGIN+path,2097152,transport);const posts=JSON.parse(r.bytes);assert(Array.isArray(posts)&&posts.length<=100);
 return posts.filter(p=>p.status==='publish'&&p.categories?.includes(WORDPRESS_CATEGORY)&&wordpressPostURL(p.link)&&Date.parse(p.date_gmt+'Z')<=Date.now()).sort((a,b)=>Date.parse(b.date_gmt+'Z')-Date.parse(a.date_gmt+'Z')||b.id-a.id);
}
export function buildWordPressItem(post,media,bytes,now=Date.now()){
 assert(post.status==='publish'&&post.categories.includes(WORDPRESS_CATEGORY)&&wordpressPostURL(post.link));
 assert(Number.isSafeInteger(post.id)&&post.id>0&&Number.isSafeInteger(post.featured_media)&&post.featured_media>0);
 assert(media.id===post.featured_media&&media.mime_type==='image/png'&&wordpressImageURL(media.source_url),'WORDPRESS_ORIGINAL_IMAGE_UNSUPPORTED');
 const info=validateFile({kind:'image',filename:'wp-'+post.id+'.png',contentType:'image/png'},bytes);
 const title=plainHTML(post.title.rendered),raw=plainHTML(post.excerpt.rendered).replace(/\s*\[&hellip;\]\s*$/,'');assert(title.length>0&&title.length<=300&&raw.length>=25,'WORDPRESS_EXCERPT_INVALID');
 const excerpt=raw.length<=700?raw:raw.slice(0,raw.lastIndexOf(' ',697))+'…';
 const body=title+'\n\n'+excerpt+'\n\nĐọc bài đầy đủ: '+post.link;
 const caption=composeCaption(body),imageChecksum=hash(bytes);
 const revision=hash(JSON.stringify({id:post.id,url:post.link,title,excerpt,modified:post.modified_gmt,image:media.source_url,imageChecksum}));
 const wordpress={origin:WORDPRESS_ORIGIN,category:WORDPRESS_CATEGORY,authorization:WORDPRESS_AUTHORIZATION,id:post.id,url:post.link,title,image:media.source_url,revision,modified:post.modified_gmt};
 const ref={id:'FBA-WP-'+post.id,pages:[],section:post.link,supports:'Tiêu đề và đoạn giới thiệu trích từ bài đã xuất bản của Khoa QTKD NTTU',adaptation:'Dùng nguyên ảnh gốc, giới thiệu ngắn và link đọc đầy đủ theo chỉ đạo chủ dự án'};
 const sourceReceipt={...ref,title,revision,authority:'user_confirmation'};
 const metadata={isBrief:false,sourceRefs:[ref],publicSourceUrls:[post.link],wordpress,
  ownerApproval:{step:23,scope:'content_and_design_only',bodyChecksum:hash(body),captionChecksum:hash(caption),imageChecksum,proofChecksum:imageChecksum,authority:'standing_owner_source_authorization',authorizationId:WORDPRESS_AUTHORIZATION,legacyBatchReviewFormat:true,approvedAt:new Date(now).toISOString()},
  automaticSourceReview:{sourceCopiedExactly:true,originalImageUnchanged:true,categoryVerified:true,approvalIsSourcePolicyNotManualReview:true}};
 return {id:post.id,postId:'fba-wordpress:'+post.id,versionId:'fba-wordpress:'+post.id+':'+revision.slice(0,20),title,body,caption,metadata,ref,sourceReceipt,checksum:imageChecksum,storageKey:wordpressImageKey(media.source_url,imageChecksum),bytes:bytes.length,width:info.width,height:info.height,footer:FOOTER_VERSION};
}
