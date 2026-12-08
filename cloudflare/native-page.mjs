import operators from '../data/operators.json';
import {comparePages} from '../lib/native-page.mjs';
import {normalizationSQL} from './native-sql.mjs';
import {normalizeOperator} from '../lib/model.mjs';
export default {async fetch(request,env){
 if(!env.ADMIN_TOKEN||request.headers.get('Authorization')!=='Bearer '+env.ADMIN_TOKEN)return new Response('Unauthorized',{status:401});
 const url=new URL(request.url),id=url.pathname.slice(1),meta=operators.find(o=>o.id===id),page=Number(url.searchParams.get('page'));
 if(!meta||!Number.isInteger(page)||page<1||page>30||page%2!==1)return new Response('Invalid page',{status:400});
 try{
  const get=async n=>{const r=await fetch('https://cannjudge.cn/api/problems/'+id+'/ranking?page='+n+'&size=100',{signal:AbortSignal.timeout(18000),headers:{Accept:'application/json','User-Agent':'ICT-Monitor-D1/2.0'}});if(!r.ok)throw Error('官方 HTTP '+r.status);return r.text()};
  const [first,second,previous]=await Promise.all([get(page),get(page+1),env.DB.prepare('SELECT payload FROM native_head WHERE id=?').bind(id).first('payload')]);
  const info=await env.DB.prepare(`SELECT json_extract(?1,'$.total') total,json_extract(?1,'$.pages') pages,json_extract(?1,'$.testcases') testcases,json_array_length(?1,'$.rows') n`).bind(first).first();
  if(!Number.isInteger(info.pages)||info.pages<1||info.pages>30||!info.total||info.n>100)throw Error('分页空白或异常');
  const testcases=JSON.parse(info.testcases),sql=normalizationSQL(testcases),raws=page<info.pages?[first,second]:[first],normalized=await env.DB.batch(raws.map(body=>env.DB.prepare(sql).bind(body)));
  const pages=normalized.map(({results:[r]})=>{const testcases=JSON.parse(r.testcases),cases=normalizeOperator(meta,{rows:[],testcases,total:0},'').cases;return {total:r.total,pages:r.pages,testcases,cases,rows:JSON.parse(r.rows).flat().filter(Boolean)}}),result=comparePages(pages,previous?JSON.parse(previous):null);
  console.log(JSON.stringify({kind:'page-d1-cost',operator:id,page,readRows:2+normalized.reduce((n,r)=>n+r.meta.rows_read,0),writtenRows:0}));
  return new Response(JSON.stringify(result.meta)+'\n'+JSON.stringify(result.rows)+'\n'+JSON.stringify(result.changes),{headers:{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'}});
 }catch(error){return Response.json({error:error.message},{status:503})}
}};
