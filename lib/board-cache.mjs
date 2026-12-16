// Use a single atomic record per installation so a partial write cannot mix revisions.
const key=typeof document!=='undefined'&&document.baseURI?new URL('./',document.baseURI).pathname:'/';
function transaction(storeName,mode,operation){
  if(typeof indexedDB==='undefined')return Promise.resolve();
  return new Promise((resolve,reject)=>{
    const open=indexedDB.open('ict-monitor-snapshots',2);
    open.onupgradeneeded=()=>{
      const db=open.result;
      if(!db.objectStoreNames.contains('boards'))db.createObjectStore('boards');
      if(!db.objectStoreNames.contains('history'))db.createObjectStore('history');
    };
    open.onerror=()=>reject(open.error);
    open.onblocked=()=>reject(new Error('Storage blocked'));
    open.onsuccess=()=>{
      const db=open.result;
      const tx=db.transaction(storeName,mode);
      const result=operation(tx.objectStore(storeName));
      tx.oncomplete=()=>resolve(result?.result);
      tx.onabort=()=>reject(tx.error);
      db.close();
    };
  });
}

export async function readBoard(){
  try{
    const snapshot=await transaction('boards','readonly',store=>store.get(key));
    if(snapshot?.schemaVersion===1&&snapshot.operators?.length===10&&snapshot.total?.length){
      return {...snapshot,connection:'cached'};
    }
  }catch{ /* A fresh request still works without local storage. */ }
}

export async function cacheBoard(snapshot){
  try{
    await transaction('boards','readwrite',store=>store.put(snapshot,key));
  }catch{ /* Private browsing and quota errors must not interrupt live updates. */ }
}

export async function readHistory(){
  try{
    const history=await transaction('history','readonly',store=>store.get(key));
    if(history?.historyRevision&&history.submissions&&Array.isArray(history.events)){
      return history;
    }
  }catch{ /* A fresh request still works without local storage. */ }
}

export async function cacheHistory(history){
  if(!history?.historyRevision||!history.submissions||!Array.isArray(history.events))return;
  try{
    const {historyRevision,startedAt,submissions,events}=history;
    await transaction('history','readwrite',store=>store.put({historyRevision,startedAt,submissions,events},key));
  }catch{ /* Private browsing and quota errors must not interrupt live updates. */ }
}
