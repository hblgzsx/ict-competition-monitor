// Use a single atomic record per installation so a partial write cannot mix revisions.
const key=new URL('./',document.baseURI).pathname;
function transaction(mode,operation){
  return new Promise((resolve,reject)=>{
    const open=indexedDB.open('ict-monitor-snapshots',1);
    open.onupgradeneeded=()=>open.result.createObjectStore('boards');
    open.onerror=()=>reject(open.error);
    open.onblocked=()=>reject(new Error('Storage blocked'));
    open.onsuccess=()=>{
      const db=open.result;
      const tx=db.transaction('boards',mode);
      const result=operation(tx.objectStore('boards'));
      tx.oncomplete=()=>resolve(result?.result);
      tx.onabort=()=>reject(tx.error);
      db.close();
    };
  });
}

export async function readBoard(){
  try{
    const snapshot=await transaction('readonly',store=>store.get(key));
    if(snapshot?.schemaVersion===1&&snapshot.operators?.length===10&&snapshot.total?.length){
      return {...snapshot,connection:'cached'};
    }
  }catch{ /* A fresh request still works without local storage. */ }
}

export async function cacheBoard(snapshot){
  try{
    await transaction('readwrite',store=>store.put(snapshot,key));
  }catch{ /* Private browsing and quota errors must not interrupt live updates. */ }
}
