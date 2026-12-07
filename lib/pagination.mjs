export const pageSizes=[25,50,100,200,0];
export function pageWindow(length,size=50,page=0){
 size=pageSizes.includes(Number(size))?Number(size):50;
 const pages=size===0?1:Math.max(1,Math.ceil(length/size));
 page=Math.max(0,Math.min(pages-1,Number.isInteger(Number(page))?Number(page):0));
 return {size,page,pages,start:size===0?0:page*size,end:size===0?length:Math.min(length,(page+1)*size)};
}
