export async function stableOperator(meta,load,previous,{attempts=3,onRetry=()=>{}}={}){
 let error;
 for(let attempt=0;attempt<attempts;attempt++)try{return await load(meta)}catch(e){error=e;onRetry(e,attempt+1);if(e.status===401||e.status===403||e.status===429)break}
 if(!previous)throw error;
 return {...previous,collectionError:{at:new Date().toISOString(),message:error.message}};
}
