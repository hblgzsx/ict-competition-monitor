import {replay,replayCard} from './replay.mjs?v=20261216-history2';
import {draw,tip} from './charts.mjs';
import {number} from './model.mjs';

const signed=n=>number(n)?(n>0?'+':'')+n.toFixed(2):'—';
const round=n=>Math.round(n*100)/100;
export function distribution(teams,size){
  const scored=teams.filter(t=>number(t.score)&&t.score>=0).sort((a,b)=>b.score-a.score);
  const count=scored.length;
  const bins=Array.from({length:1+Math.ceil((scored[0]?.score??0)/size)},(_,i)=>({
    label:i?((i-1)*size)+'–'+i*size:'0 分',rows:[],
  }));
  for(const t of scored)bins[Math.ceil(t.score/size)].rows.push(t);
  return {bins,scored,median:count?(scored[Math.floor(count/2)].score+scored[Math.floor((count-1)/2)].score)/2:null};
}

export function breakdown(operators,main,rival){
  return operators.map(op=>{
    const [a,b]=[main,rival].map(t=>op.rows.find(row=>row.id===t.id));
    const weight=Number(op.difficulty);
    const bonus=row=>row?.rank===1&&row.status==='Pass'?10*weight:0;
    const diff=number(a?.score)&&number(b?.score)?round((a.score-b.score)*weight):null;
    return {op,a,b,weight,diff,award:bonus(a)-bonus(b)};
  }).sort((a,b)=>(a.diff??Infinity)-(b.diff??Infinity));
}

let selected='',against='',size=100,band=null;
export function statistics(data,{myTeam,fmt,esc,date,teamCell,table,pagination,render,resetPage}){
  const {bins,scored,median}=distribution(data.total,size);
  if(scored.length<2)return {html:'<div class="empty">等待更多有效总榜成绩</div>'};
  const pick=id=>scored.find(t=>t.id===id);
  const main=pick(selected)||pick(myTeam?.id)||scored[10]||scored[0];
  const rival=(against!==main.id&&pick(against))||scored.find(t=>t.rank===10&&t.id!==main.id)||scored.find(t=>t.id!==main.id);
  const items=breakdown(data.operators,main,rival);
  const gap=round(main.score-rival.score);
  const awards=items.reduce((sum,it)=>sum+it.award,0);
  const all=items.every(it=>number(it.diff));
  const synced=all&&round(items.reduce((sum,it)=>sum+it.diff,awards))===gap;
  const mainBand=Math.ceil(main.score/size);
  const active=bins[band]?band:mainBand;
  const bin=bins[active];
  const options=id=>scored.map(t=>`<option value="${esc(t.id)}" ${id===t.id?'selected':''}>#${t.rank}　${esc(t.name)} · ${fmt(t.score)}</option>`).join('');
  const tools='<div class="tools"><button data-image>下载图片</button><button data-copy-image>复制图片</button></div>';
  const card=(label,value,caption)=>`<div><small>${label}</small><b>${value}</b><small>${caption}</small></div>`;
  const top=scored.find(t=>t.rank===10);
  const largest=items.find(it=>number(it.diff)&&it.diff<0);
  const rows=bin.rows;
  const html=`<section class="card stat-picker">
    <label>分析队伍<select id="stats-team">${options(main.id)}</select></label>
    <button id="stats-swap" aria-label="互换队伍" title="互换队伍">⇄</button>
    <label>对比队伍<select id="stats-rival">${options(rival.id)}</select></label>
    <button id="stats-auto">恢复默认</button>
    <button id="stats-trend" class="tt-open">对比总分走势 ↗</button></section>
    <div class="stat-kpis">
      ${card('有效总榜成绩',scored.length+' 队',bins[0].rows.length+' 队为零分')}
      ${card('总分中位数',fmt(median),'按有数值的队伍统计')}
      ${card('第 10 名分数线',fmt(top?.score),'主队分差 '+signed(top?round(main.score-top.score):null))}
      ${card('主队相对对手',signed(gap),'名次 #'+main.rank+' / #'+rival.rank)}
    </div>
    <div class="stat-panels">
      <section class="card">
        <div class="card-head"><h2>总分分布</h2>${tools}</div>
        <div class="stat-sub"><span>${esc(main.name)} · ${fmt(main.score)} 分</span>
          <select id="stats-width" aria-label="分段宽度">${[50,100,200].map(v=>`<option value="${v}" ${v===size?'selected':''}>每 ${v} 分</option>`).join('')}</select></div>
        <div class="stat-chart" id="score-bins"></div>
        <div class="stat-note"><b>${bin.label} · ${rows.length} 队</b>${rows.length?'　#'+rows[0].rank+' – #'+rows.at(-1).rank:''}
          <small>点击柱体查看下方名单。零分单列，分段不含下限、包含上限。</small></div>
      </section>
      <section class="card">
        <div class="card-head"><h2>算子加权分差</h2>${tools}</div>
        <div class="stat-sub"><span>${esc(main.name)} − ${esc(rival.name)}</span><span><i class="stat-red"></i>落后　<i></i>领先</span></div>
        <div class="stat-chart" id="weighted-bars"></div>
        <div class="stat-note"><b>${largest?'最大差距 · '+esc(largest.op.title)+' '+signed(largest.diff):'可比算子暂无落后'}</b>　第一奖励差 ${signed(awards)}
          <small>基础分差 × 难度，点击条形进入分榜。${!all?'缺少成绩的算子不计算。':synced?'加上奖励后与总分差一致。':'分榜与总榜暂未对齐。'}</small></div>
      </section>
    </div>
    ${replayCard(tools)}
    <section class="card" id="stat-list"><div class="card-head"><h2>分段队伍 · ${bin.label}</h2>
      <select id="stats-band" aria-label="查看分段"><option value="">跟随主队</option>${bins.map((b,i)=>`<option value="${i}" ${band===i?'selected':''}>${b.label} · ${b.rows.length} 队</option>`).join('')}</select></div>
      ${pagination(rows,slice=>table(['总榜名次','队伍',{label:'官方总分',num:true},{label:'相对主队',num:true},{label:'官方累计提交',num:true},'操作'],slice.map(t=>`<tr class="${t.id===main.id?'mine':''}"><td>#${t.rank}</td><td class="name">${teamCell(t)}</td><td class="num score">${fmt(t.score)}</td><td class="num">${signed(round(t.score-main.score))}</td><td class="num">${t.submissionCount??'—'}</td><td><button data-rival-id="${esc(t.id)}" ${t.id===main.id?'disabled':''}>${t.id===main.id?'主队':'与主队对比'}</button></td></tr>`)))}
      <div class="note">总榜采集于 ${date(data.boardTimes?.total??data.capturedAt)} · 选择队名查看队伍战报</div></section>`;

  function mount({compare,openOperator}){
    replay({main,rival,scored,at:Date.parse(data.boardTimes?.total??data.capturedAt),fmt,esc,date});
    const el=id=>document.getElementById(id);
    function choose(next){
      band=next;
      resetPage();
      render();
    }
    el('stats-team').onchange=e=>{
      selected=e.target.value;
      against=selected===rival.id?main.id:rival.id;choose(null);
    };
    el('stats-rival').onchange=e=>{
      against=e.target.value;
      selected=against===main.id?rival.id:main.id;choose(null);
    };
    el('stats-swap').onclick=()=>{selected=rival.id;against=main.id;choose(null)};
    el('stats-auto').onclick=()=>{selected='';against='';size=100;choose(null)};
    el('stats-trend').onclick=()=>compare(main.id,rival.id);
    el('stats-width').onchange=e=>{size=Number(e.target.value);choose(null)};
    el('stats-band').onchange=e=>choose(e.target.value===''?null:Number(e.target.value));
    for(const button of el('stat-list').querySelectorAll('[data-rival-id]')){
      button.onclick=()=>{
        selected=main.id;against=button.dataset.rivalId;render();
        el('weighted-bars').scrollIntoView({block:'center',behavior:'smooth'});
      };
    }
    const gridLine=c=>({lineStyle:{color:c.line,type:'dashed'}});
    draw(el('score-bins'),(chart,c)=>{
      chart.on('click',p=>{if(p.componentType==='series')choose(p.dataIndex)});
      return {
        grid:{left:42,right:18,top:31,bottom:41},
        xAxis:{type:'category',data:bins.map((b,i)=>i*size),axisTick:{show:false},axisLine:{lineStyle:{color:c.line}},
          axisLabel:{color:c.muted,hideOverlap:true,formatter:v=>v==='0'?'0 分':v}},
        yAxis:{type:'value',minInterval:1,splitLine:gridLine(c),axisLabel:{color:c.muted}},
        tooltip:tip(c,p=>{
          const b=bins[p.dataIndex];
          return `<b>${b.label}</b><br/>${p.value} 队 · ${(100*p.value/scored.length).toFixed(1)}%<br/>${b.rows.slice(0,3).map(t=>'#'+t.rank+' '+esc(t.name)).join('<br/>')}`;
        }),
        series:[{type:'bar',barMaxWidth:40,label:{show:bins.length<=22&&chart.getWidth()>460,position:'top',fontSize:10,color:c.muted},
          data:bins.map((b,i)=>({value:b.rows.length,itemStyle:{color:i===active?c.blue:i===mainBand?c.green:c.blue+'65',borderRadius:[4,4,0,0]}}))}]};
    });
    draw(el('weighted-bars'),(chart,c)=>{
      const narrow=chart.getWidth()<500;
      const limit=Math.max(1,...items.map(t=>Math.abs(t.diff??0)))*1.18;
      chart.on('click',p=>{if(p.componentType==='series')openOperator(items[p.dataIndex].op.id)});
      return {
        grid:{left:narrow?103:151,right:60,top:10,bottom:27,outerBoundsMode:'none'},
        xAxis:{type:'value',min:-limit,max:limit,interval:limit,splitLine:gridLine(c),
          axisLabel:{color:c.muted,formatter:v=>v===0?'0':''},axisLine:{show:false}},
        yAxis:[{type:'category',inverse:true,data:items.map(t=>t.op.title),axisTick:{show:false},
          axisLine:{lineStyle:{color:c.muted}},axisLabel:{color:c.text,interval:0,width:narrow?93:139,fontSize:narrow?10:11,overflow:'breakAll'}},
          {type:'category',inverse:true,position:'right',data:items.map(t=>signed(t.diff)),
          axisTick:{show:false},axisLine:{show:false},axisLabel:{interval:0,fontSize:11,
            color:(_,i)=>items[i].diff===null?c.muted:items[i].diff<0?c.red:c.green}}],
        tooltip:tip(c,p=>{
          const t=items[p.dataIndex];
          return `<b>${esc(t.op.title)} · ×${t.weight}</b><br/>${esc(main.name)}　${fmt(t.a?.score)}<br/>${esc(rival.name)}　${fmt(t.b?.score)}<br/>加权分差 ${signed(t.diff)}　奖励差 ${signed(t.award)}`;
        }),
        series:[{type:'bar',barWidth:13,data:items.map(t=>({
          value:t.diff,itemStyle:{borderRadius:3,color:t.diff<0?c.red:c.green},
          label:{show:false}
        }))}]};
    });
  }
  return {html,mount};
}
