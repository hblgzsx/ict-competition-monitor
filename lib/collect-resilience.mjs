export async function stableOperator(meta,load,previous,{attempts=3,delayMs=0,signal,onRetry=()=>{}}={}){
 let error;
 for(let attempt=0;attempt<attempts;attempt++){
  if(signal?.aborted){error=signal.reason??Error('Signal timed out.');break}
  try{return await load(meta)}catch(e){
   error=e;
   onRetry(e,attempt+1);
   if(signal?.aborted||e.status===401||e.status===403||e.status===429)break;
   if(delayMs>0&&attempt+1<attempts)await new Promise(resolve=>setTimeout(resolve,delayMs));
  }
 }
 if(!previous)throw error;
 return {...previous,collectionError:{at:new Date().toISOString(),message:error.message}};
}
