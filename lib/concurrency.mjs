// Keep source requests bounded and preserve the declared operator order.
export async function mapConcurrent(items,limit,run){
 const result=new Array(items.length);let next=0;
 await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{while(next<items.length){const i=next++;result[i]=await run(items[i],i)}}));return result;
}
