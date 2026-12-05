// Source authorization is explicit; daily imports do not pretend to be manual reviews.
export const WORDPRESS_ORIGIN='https://fba.ntt.edu.vn';
export const WORDPRESS_CATEGORY=214;
export const WORDPRESS_AUTHORIZATION='owner-20261205-fba-kinh-te-so';
export function wordpressImageURL(value:unknown):value is string {
 if(typeof value!=='string')return false;
 try{const u=new URL(value);return u.origin===WORDPRESS_ORIGIN&&!u.username&&!u.password&&!u.search&&!u.hash&&u.pathname.startsWith('/wp-content/uploads/')&&/\.png$/i.test(u.pathname);}catch{return false;}
}
export function wordpressPostURL(value:unknown):value is string {
 if(typeof value!=='string')return false;
 try{const u=new URL(value);return u.origin===WORDPRESS_ORIGIN&&!u.username&&!u.password&&!u.search&&!u.hash&&u.pathname.length>1&&u.pathname.length<2048&&u.pathname.endsWith('/')&&!/^\/(?:wp-|category\/|tag\/|author\/|feed\/)/.test(u.pathname);}catch{return false;}
}
export function wordpressImageKey(url:string,checksum:string){
 if(!wordpressImageURL(url)||!/^[a-f0-9]{64}$/.test(checksum))throw Error('WORDPRESS_IMAGE_KEY_INVALID');
 return 'wordpress/'+checksum+'/'+encodeURIComponent(url);
}
export function wordpressImageFromKey(key:unknown,checksum:unknown){
 if(typeof key!=='string'||typeof checksum!=='string')return undefined;
 const prefix='wordpress/'+checksum+'/';if(!/^[a-f0-9]{64}$/.test(checksum)||!key.startsWith(prefix))return undefined;
 try{const url=decodeURIComponent(key.slice(prefix.length));return wordpressImageURL(url)?url:undefined;}catch{return undefined;}
}
export function wordpressImageBody(response:Response,expected:number){
 const declared=response.headers.get('content-length');
 if(!response.ok||!response.body||!Number.isSafeInteger(expected)||expected<1||expected>5242880||(declared!==null&&Number(declared)!==expected))throw Error('WORDPRESS_IMAGE_RESPONSE_INVALID');
 const reader=response.body.getReader();let length=0;
 return new ReadableStream<Uint8Array>({async pull(controller){
  try{const p=await reader.read();if(p.done){if(length!==expected)throw Error('WORDPRESS_IMAGE_LENGTH_INVALID');controller.close();return;}
   length+=p.value.length;if(length>expected){await reader.cancel();throw Error('WORDPRESS_IMAGE_LENGTH_INVALID');}controller.enqueue(p.value);
  }catch(error){controller.error(error);}
 },async cancel(reason){await reader.cancel(reason);}});
}
export function wordpressSourceDefinition(metadata:any){
 const w=metadata?.wordpress;
 if(!w||w.origin!==WORDPRESS_ORIGIN||w.category!==WORDPRESS_CATEGORY||w.authorization!==WORDPRESS_AUTHORIZATION
  ||!Number.isSafeInteger(w.id)||w.id<1||!wordpressPostURL(w.url)||!wordpressImageURL(w.image)
  ||typeof w.title!=='string'||!w.title.trim()||!/^[a-f0-9]{64}$/.test(w.revision??''))return undefined;
 return {id:'FBA-WP-'+w.id,name:w.title,pages:0,sha256:w.revision,authority:'user_confirmation'};
}
