import {draw,tip} from './charts.mjs';
import {number} from './model.mjs';
import {cloudEndpoint} from './live-source.mjs?v=20261212-analysis';
import {mergeSamples,trendValue} from './total-trend.mjs?v=20261212-analysis';

let target=10, hours=6, active, playing=false, selectedAt;
const label=n=>number(n)?(n>0?'+':'')+n.toFixed(2):'—';
export function raceTeams(scored,main,rival,goal){
  const others=scored.filter(t=>t.id!==main.id&&t.id!==rival.id);
  others.sort((a,b)=>Math.abs(a.rank-goal)-Math.abs(b.rank-goal)||a.rank-b.rank);
  return [main,rival,...others.slice(0,3)];
}
export function raceChanges(samples){
  const frames=[];
  samples.forEach((p,i)=>{
    if(!i||p.at-samples[i-1].at>720000)return;
    const before=trendValue(samples[i-1],0,'rank'),now=trendValue(p,0,'rank');
    if(number(before)&&number(now)&&before!==now)frames.push(i);
  });
  return frames;
}
export function replayCard(tools){
  return `<section class="card race">
    <div class="card-head"><h2>卡位回放</h2>${tools}</div>
    <div class="race-settings">
      <select id="race-target" aria-label="目标名次">${[1,3,5,10,20,30,50,100,200,500].map(n=>`<option value="${n}" ${n===target?'selected':''}>第 ${n} 名分数线</option>`).join('')}</select>
      <select id="race-window" aria-label="回放范围">${[1,6,24].map(n=>`<option value="${n}" ${n===hours?'selected':''}>近 ${n} 小时</option>`).join('')}</select>
      <span>主队、对手与当前分数线附近的 3 支队伍</span>
    </div>
    <div id="race-body" aria-live="off">正在载入总榜快照…</div>
  </section>`;
}
export async function replay({main,rival,scored,at,fmt,esc,date}){
  const root=document.querySelector('#race-body');
  const peers=raceTeams(scored,main,rival,target);
  const key=JSON.stringify([target,peers.map(t=>t.id)]);
  const restart=()=>{playing=false;selectedAt=null;replay({main,rival,scored,at,fmt,esc,date})};
  document.querySelector('#race-target').onchange=e=>{target=Number(e.target.value);restart()};
  document.querySelector('#race-window').onchange=e=>{hours=Number(e.target.value);restart()};
  if(key!==active?.key){
    active={key,rows:[],checked:0};
    selectedAt=null;playing=false;
  }
  const state=active;
  const id=state.view=Symbol();
  clearTimeout(state.timer);
  const current=()=>state===active&&id===state.view&&root.isConnected;
  if(state.checked<at){
    const search=new URLSearchParams({target});
    peers.forEach(t=>search.append('team',t.id));
    if(state.rows.length)search.set('since',new Date(state.rows.at(-1).at).toISOString());
    state.pending??=(async()=>{
      for(let attempt=0;attempt<2;attempt++){
        try{
          const res=await fetch(cloudEndpoint+'/api/total-trend?'+search,{signal:AbortSignal.timeout(12000)});
          if(!res.ok)throw Error('HTTP '+res.status);
          state.rows=mergeSamples(state.rows,(await res.json()).samples);
          state.checked=at;
          return;
        }catch{if(!attempt)await new Promise(r=>setTimeout(r,800))}
      }
    })().finally(()=>state.pending=null);
    root.textContent='正在载入总榜快照…';
    await state.pending;
  }
  if(!current())return;
  const samples=state.rows.filter(p=>p.at>=state.rows.at(-1).at-hours*3600000);
  if(!samples.length){
    root.innerHTML='暂未读取到总榜历史 <button>重试</button>';
    root.querySelector('button').onclick=restart;
    return;
  }
  const last=samples.length-1;
  const changes=raceChanges(samples);
  const threshold=Math.max(1,...samples.flatMap(p=>peers.map((_,i)=>Math.abs(trendValue(p,i,'gap')??0))))*1.07;
  let index=selectedAt?samples.findIndex(s=>s.at>=selectedAt):last;
  if(index<0)index=last;
  root.innerHTML=`<div class="race-info"></div><div class="race-chart"></div>
    <div class="race-controls"><button id="race-play">播放</button><input id="race-slider" type="range" min="0" max="${last}" aria-label="回放总榜快照">
    <button id="race-change">下次变位</button><button id="race-now">最新</button></div>
    <small class="race-hint">每帧对应一份真实快照 · 正值领先，负值落后 · 主队在连续快照间变位 ${changes.length} 次</small>`;
  const slider=root.querySelector('input'),play=root.querySelector('#race-play'),jump=root.querySelector('#race-change');
  const info=root.querySelector('.race-info');
  const graph=root.querySelector('.race-chart');

  const gaps=()=>peers.map((_,i)=>trendValue(samples[index],i,'gap'));
  const names=()=>peers.map((t,i)=>'#'+(samples[index].teams[i]?.[0]??'—')+'   '+t.name);
  const chart=await draw(graph,(chart,c)=>({
    grid:{left:graph.clientWidth<540?'33%':200,right:68,top:6,bottom:9,outerBoundsMode:'none'},
    tooltip:tip(c,({dataIndex:i})=>`<b>${esc(peers[i].name)}</b><br>总分 ${fmt(samples[index].teams[i]?.[1])}<br>分差 ${label(gaps()[i])}`),
    xAxis:{type:'value',min:-threshold,max:threshold,interval:threshold,axisLabel:{show:false},
      splitLine:{lineStyle:{color:c.line,type:'dashed'}}},
    yAxis:[{type:'category',inverse:true,data:names(),axisTick:{show:false},axisLine:{lineStyle:{color:c.muted}},
      axisLabel:{interval:0,width:graph.clientWidth<540?Math.max(68,graph.clientWidth*.33-12):185,overflow:'truncate',color:c.text,fontSize:12}},
      {type:'category',inverse:true,position:'right',data:gaps().map(label),axisTick:{show:false},axisLine:{show:false},
        axisLabel:{color:c.text,fontWeight:600,interval:0}}],
    series:[{type:'bar',barWidth:16,animationDurationUpdate:300,
      itemStyle:{borderRadius:4,color:({dataIndex:i})=>[c.blue,'#e89437',c.muted,c.muted,c.muted][i]},data:gaps()}],
  }));
  if(!chart||!current())return;
  function frame(next,animate=true){
    if(!current())return;
    clearTimeout(state.timer);
    index=next;
    const p=samples[index];
    const missing=index>0&&p.at-samples[index-1].at>720000;
    if(index===last)playing=false;
    selectedAt=index===last?null:p.at;
    info.innerHTML=`<b>${date(p.at)}</b><span>第 ${target} 名　${fmt(p.cut)} 分</span><span>${index+1} / ${samples.length} 帧</span>${missing?'<em>与上一帧之间有采集空档</em>':''}${state.checked<at?'<em>显示已缓存快照</em>':''}`;
    slider.value=index;
    play.textContent=playing?'暂停':index===last?'重播':'播放';
    play.disabled=!last;
    jump.disabled=!changes.length;
    jump.textContent=changes.some(i=>i>index)?'下次变位':'首次变位';
    chart.setOption({yAxis:[{data:names()},{data:gaps().map(label)}],
      series:[{data:gaps(),animationDurationUpdate:animate&&!missing&&!matchMedia('(prefers-reduced-motion: reduce)').matches?300:0}]});
    if(playing)state.timer=setTimeout(()=>frame(index+1),missing?1500:760);
  }
  const observer=new ResizeObserver(()=>{
    if(!current()||chart.isDisposed())return observer.disconnect();
    const width=graph.clientWidth;
    chart.setOption({grid:{left:width<540?'33%':200},yAxis:[{axisLabel:{width:width<540?Math.max(68,width*.33-12):185}}]});
  });
  observer.observe(graph);
  slider.oninput=()=>{playing=false;frame(Number(slider.value),false)};
  play.onclick=()=>{playing=!playing;frame(index===last?0:index,false)};
  jump.onclick=()=>{playing=false;frame(changes.find(i=>i>index)??changes[0],false)};
  root.querySelector('#race-now').onclick=()=>{playing=false;frame(last,false)};
  frame(index);
}
