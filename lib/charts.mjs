const instances = new Map();
let loading;
export function cleanCharts(){
  for (const [node,dispose] of instances) if(!node.isConnected)dispose();
}
export function palette(node){
  const css=getComputedStyle(node);
  return Object.fromEntries(['text','muted','panel','line','blue','green','red','sub'].map(k=>[k,css.getPropertyValue('--'+k).trim()]));
}
export async function draw(node,create){
  cleanCharts();
  try{
    const {init}=await (loading??=import('./echarts.min.mjs'));
    if(!node.isConnected)return;
    const chart=init(node,null,{renderer:'canvas',devicePixelRatio:Math.min(2,Math.max(1.5,devicePixelRatio))});
    const observer=new ResizeObserver(()=>{
      if(!node.isConnected)return cleanCharts();
      if((node.clientWidth<500)!==(chart.getWidth()<500)&&node.id==='weighted-bars'){
        instances.get(node)?.();
        draw(node,create);
      }else if(node.clientWidth!==chart.getWidth()||node.clientHeight!==chart.getHeight())chart.resize();
    });
    instances.set(node,()=>{observer.disconnect();chart.dispose();instances.delete(node)});
    observer.observe(node);
    const c=palette(node);
    const options=create(chart,c);
    chart.setOption({animation:!matchMedia('(prefers-reduced-motion: reduce)').matches,
      animationDuration:400,animationDurationUpdate:280,animationEasing:'cubicOut',
      textStyle:{color:c.muted,fontFamily:'Segoe UI, Microsoft YaHei, sans-serif'},
      ...options});
    return chart;
  }catch(err){
    loading=null;
    instances.get(node)?.();
    if(node.isConnected)node.textContent='图表加载失败，请刷新重试';
    console.error(err);
  }
}
export function tip(c,formatter){
  return {confine:true,backgroundColor:c.panel,borderColor:c.line,padding:12,
    textStyle:{color:c.text,fontSize:12},extraCssText:'border-radius:10px;max-width:85%;white-space:normal;overflow-wrap:anywhere;box-shadow:0 4px 20px #10264c15',
    transitionDuration:0,formatter};
}
