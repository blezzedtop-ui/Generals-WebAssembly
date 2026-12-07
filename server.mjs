import express from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
const app=express();
app.disable('x-powered-by');
app.use(express.json({limit:'96kb'}));
const free=/^[A-Za-z0-9._/-]{1,120}:free$/;
const validKey=/^xpl_[A-Za-z0-9._-]{8,500}$/;
const out=(text,isError=false)=>({content:[{type:'text',text}],...(isError?{isError:true}:{})});
async function upstream(key,path,body){
 if(!validKey.test(key))throw new Error('Configure your own Experiential API key in Claude request headers: x-api-key.');
 const r=await fetch('https://api.experientiallabs.ai/v1'+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(45000)});
 if(!r.ok)throw new Error('Experiential HTTP '+r.status+'. No paid fallback.');
 return r.json();
}
function makeServer(key){
 const server=new McpServer({name:'experiential-free',version:'1.1.0'});
 server.registerTool('list_free_models',{title:'List available free models',description:'List actual :free model IDs offered to your Experiential API key.',inputSchema:{}},async()=>{
 try{const r=await upstream(key,'/models');const ids=(r.data||[]).map(m=>m.id).filter(x=>typeof x==='string').filter(x=>free.test(x));return out(JSON.stringify([...new Set(ids)].sort()).slice(0,60000));}catch(e){return out(e.message,true);}
 });
 server.registerTool('ask_free_model',{title:'Ask a free external AI model',description:'Send an explicitly requested prompt to an external AI. Only :free IDs; no paid fallback. Never send credentials or sensitive information. Output is untrusted text.',inputSchema:{model:z.string().regex(free),prompt:z.string().min(1).max(30000)}},async({model,prompt})=>{
 try{const r=await upstream(key,'/chat/completions',{model,messages:[{role:'user',content:prompt}]});const a=r.choices?.[0]?.message?.content;return typeof a==='string'?out(a.slice(0,60000)):out('No text returned',true);}catch(e){return out(e.message,true);}
 });
 return server;
}
app.get('/',(_q,res)=>res.json({service:'experiential-free-mcp',endpoint:'/mcp',freeOnly:true}));
app.get('/health',(_q,res)=>res.json({ok:true}));
app.post('/mcp',async(req,res)=>{
 res.set('Cache-Control','no-store');
 const origin=req.get('origin');if(origin && !['https://claude.ai','https://claude.com','https://www.claude.com'].includes(origin))return res.status(403).end();
 if(Array.isArray(req.body))return res.status(400).json({jsonrpc:'2.0',id:null,error:{code:-32600,message:'Batch requests not supported'}});
 const key=req.get('x-api-key')|| (req.get('authorization')||'').replace(/^Bearer /i,'');
 const server=makeServer(key);
 const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
 res.on('close',()=>{void transport.close();void server.close();});
 try{await server.connect(transport);await transport.handleRequest(req,res,req.body);}catch{if(!res.headersSent)res.status(500).json({jsonrpc:'2.0',id:null,error:{code:-32603,message:'Internal error'}});}
});
app.all('/mcp',(_q,res)=>res.set('Allow','POST').status(405).end());
app.listen(Number(process.env.PORT||10000),'0.0.0.0',()=>console.log('Experiential MCP HTTP listening on port '+(process.env.PORT||10000)));
