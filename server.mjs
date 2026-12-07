import express from 'express';
import { randomBytes } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
const app=express(); app.disable('x-powered-by');
app.use(express.json({limit:'96kb'}));
const BASE='https://api.experientiallabs.ai', PUBLIC='https://experiential-mcp.onrender.com';
const free=/^[A-Za-z0-9._/-]{1,120}:free$/, validKey=/^xpl_[A-Za-z0-9._-]{8,500}$/;
const modelSchema=z.string().max(125).regex(free), promptSchema=z.string().min(1).max(30000);
const videoId=z.string().regex(/^video_[A-Za-z0-9_-]{1,120}$/);
const out=(text,isError=false)=>({content:[{type:'text',text}],...(isError?{isError:true}:{})});
const json=x=>out(JSON.stringify(x).slice(0,100000));
async function upstream(key,path,body){
 if(!validKey.test(key))throw new Error('Configure your Experiential API key in Claude x-api-key header.');
 const r=await fetch(BASE+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(90000)});
 if(!r.ok){let code='';try{const e=await r.json();const c=e?.error?.code||e?.code;if(typeof c==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(c))code=' '+c;}catch{}throw new Error('Experiential HTTP '+r.status+code+'. No paid fallback.');}
 return r;
}
async function data(key,path,body){return (await upstream(key,path,body)).json();}
async function catalog(key){const r=await data(key,'/api/v1/models');if(!Array.isArray(r.data))throw new Error('Catalog unavailable; generation blocked.');return r.data;}
function zero(m){const p=m?.pricing;return free.test(m?.id||'')&&p&&Object.keys(p).length>0&&Object.values(p).every(x=>(typeof x==='number'||typeof x==='string')&&String(x).trim()!==''&&Number(x)===0);}
function modalities(m){return Array.isArray(m?.architecture?.output_modalities)?m.architecture.output_modalities:[];}
function findModel(models,id){return models.find(m=>m.id===id)||models.find(m=>free.test(m.id||'')&&m.canonical_slug+':free'===id);}
async function requireFree(key,id,kind){
 const m=findModel(await catalog(key),id);
 if(!m||!zero(m)||!modalities(m).includes(kind))throw new Error('FREE_POLICY_BLOCK: no matching eligible zero-priced '+kind+' :free model in your live catalog. No generation request sent.');
 return m.id;
}
const assets=new Map(); const LIMIT=24*1024*1024, TOTAL=48*1024*1024, TTL=5*60*1000;
function clean(){for(const [id,a] of assets)if(a.expires<Date.now())assets.delete(id);}
const timer=setInterval(clean,30000);timer.unref();
async function bytes(r){
 const length=Number(r.headers.get('content-length')||0);if(length>LIMIT){await r.body?.cancel();throw new Error('Asset exceeds 24 MiB; download directly from provider with your API key.');}
 const rd=r.body?.getReader();if(!rd)throw new Error('Empty asset');const chunks=[];let total=0;
 try{while(true){const {done,value}=await rd.read();if(done)break;total+=value.byteLength;if(total>LIMIT)throw new Error('Asset exceeds 24 MiB; use authenticated provider download.');chunks.push(Buffer.from(value));}}finally{await rd.cancel().catch(()=>{});}
 return Buffer.concat(chunks,total);
}
function link(buf,mime,ext){
 clean();if(!buf.length||buf.length>LIMIT)throw new Error('Asset size unsupported.');
 const used=[...assets.values()].reduce((n,a)=>n+a.buf.length,0);
 if(used+buf.length>TOTAL||assets.size>=12)throw new Error('Temporary download capacity full; retry after expiry.');
 const id=randomBytes(32).toString('hex');assets.set(id,{buf,mime,ext,expires:Date.now()+TTL});
 return {download_url:PUBLIC+'/download/'+id,expires_in_seconds:300,private_bearer_link:true,bytes:buf.length};
}
function makeServer(key){
 const server=new McpServer({name:'experiential-free',version:'2.0.0'});
 const tool=(name,title,description,inputSchema,handler)=>server.registerTool(name,{title,description,inputSchema},async args=>{try{return await handler(args);}catch(e){return out(e.message,true);}});
 tool('list_free_models','List eligible free models','Read your live catalog. No generation. Output modality is explicit.',{modality:z.enum(['all','text','image','video','audio']).optional()},async({modality='all'})=>{
 const rows=(await catalog(key)).filter(zero).filter(m=>modality==='all'||modalities(m).includes(modality));
 return json(rows.map(m=>({id:m.id,name:m.name,output_modalities:modalities(m),pricing:m.pricing})));});
 tool('price_check','Check catalog pricing','Read current published catalog rates; token rates are not an exact media job quote. Missing rates are unknown. No inference or paid calls.',{model:z.string().min(1).max(125)},async({model})=>{
 const m=findModel(await catalog(key),model);if(!m)throw new Error('Model not in your catalog.');
 return json({id:m.id,canonical_slug:m.canonical_slug,output_modalities:modalities(m),catalog_pricing:m.pricing||null,free_only_eligible:zero(m),exact_job_quote:null,paid_generation_allowed:false});});
 tool('ask_free_model','Ask a free external AI model','Explicit user request only. Never send secrets or private data. No paid fallback.',{model:modelSchema,prompt:promptSchema},async({model,prompt})=>{
 const id=await requireFree(key,model,'text');const r=await data(key,'/v1/chat/completions',{model:id,messages:[{role:'user',content:prompt}]});const a=r.choices?.[0]?.message?.content;return typeof a==='string'?out(a.slice(0,60000)):out('No text returned',true);});
 tool('generate_video_free','Generate free AI video','Only when explicitly requested and live catalog has a zero-priced video :free lane. No automatic paid fallback. Returns a job ID, not a completed video.',{model:modelSchema,prompt:promptSchema,seconds:z.number().int().min(1).max(20).default(4),size:z.enum(['854x480','480x854','1280x720','720x1280','1920x1080','1080x1920','3840x2160','2160x3840']).default('1280x720')},async({model,prompt,seconds,size})=>{
 const id=await requireFree(key,model,'video');return json(await data(key,'/v1/videos',{model:id,prompt,seconds:String(seconds),size}));});
 tool('video_status','Check video job status','Read an existing video job with your key; no new generation.',{video_id:videoId},async({video_id})=>json(await data(key,'/v1/videos/'+encodeURIComponent(video_id))));
 tool('download_video','Download completed video','Get a private short-lived bearer download link for an existing completed MP4 up to 24 MiB. Do not share the link. No new generation.',{video_id:videoId},async({video_id})=>{
 const p='/v1/videos/'+encodeURIComponent(video_id);const j=await data(key,p);if(j.status!=='completed')return json({status:j.status,message:'Video not completed.'});
 const r=await upstream(key,p+'/content');const mime=(r.headers.get('content-type')||'').split(';')[0];if(!['video/mp4','application/octet-stream'].includes(mime)){await r.body?.cancel();throw new Error('Unsupported video content type.');}
 return json(link(await bytes(r),'video/mp4','mp4'));});
 tool('generate_image_free','Generate free AI image','Only explicitly requested; requires eligible zero-priced image :free lane; no paid fallback.',{model:modelSchema,prompt:promptSchema,size:z.enum(['auto','256x256','512x512','1024x1024','1536x1024','1024x1536','1792x1024','1024x1792']).default('1024x1024')},async({model,prompt,size})=>{
 const id=await requireFree(key,model,'image');const r=await data(key,'/v1/images/generations',{model:id,prompt,size,n:1,output_format:'png'});const a=r.data?.[0];if(typeof a?.b64_json==='string'){const buf=Buffer.from(a.b64_json,'base64');if(buf.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))){return json(link(buf,'image/png','png'));}throw new Error('Unexpected image format.');}
 if(typeof a?.url==='string'&&a.url.startsWith('https://'))return json({image_url:a.url,note:'Provider returned URL; check expiry.'});throw new Error('No supported image returned.');});
 tool('generate_audio_free','Generate free speech audio','Text to speech only; explicitly requested; eligible zero-priced audio :free lane required. No paid fallback.',{model:modelSchema,input:z.string().min(1).max(4000),voice:z.string().min(1).max(120).default('alloy')},async({model,input,voice})=>{
 const id=await requireFree(key,model,'audio');const r=await upstream(key,'/v1/audio/speech',{model:id,input,voice,response_format:'mp3'});const mime=(r.headers.get('content-type')||'').split(';')[0];if(!['audio/mpeg','audio/mp3','application/octet-stream'].includes(mime)){await r.body?.cancel();throw new Error('Unsupported audio content type.');}return json(link(await bytes(r),'audio/mpeg','mp3'));});
 return server;
}
app.get('/',(_q,res)=>res.json({service:'experiential-free-mcp',version:'2.0.0',endpoint:'/mcp',freeOnly:true}));
app.get('/health',(_q,res)=>res.json({ok:true,version:'2.0.0'}));
app.get('/download/:id',(req,res)=>{clean();const a=assets.get(req.params.id);if(!a)return res.status(404).send('Expired or missing download');res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Content-Disposition':'attachment; filename="experiential.'+a.ext+'"','Content-Type':a.mime});res.send(a.buf);});
app.post('/mcp',async(req,res)=>{
 res.set('Cache-Control','no-store');const origin=req.get('origin');if(origin&&!['https://claude.ai','https://claude.com','https://www.claude.com'].includes(origin))return res.status(403).end();
 if(Array.isArray(req.body))return res.status(400).json({jsonrpc:'2.0',id:null,error:{code:-32600,message:'Batch requests not supported'}});
 const key=req.get('x-api-key')||(req.get('authorization')||'').replace(/^Bearer /i,'');
 const server=makeServer(key);const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});res.on('close',()=>{void transport.close();void server.close();});
 try{await server.connect(transport);await transport.handleRequest(req,res,req.body);}catch{if(!res.headersSent)res.status(500).json({jsonrpc:'2.0',id:null,error:{code:-32603,message:'Internal error'}});}
});
app.all('/mcp',(_q,res)=>res.set('Allow','POST').status(405).end());
app.listen(Number(process.env.PORT||10000),'0.0.0.0',()=>console.log('Experiential MCP v2.0.0 listening'));
