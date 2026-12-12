import {number,csv} from './model.mjs';

const hour=3600000;
const gapLimit=12*60000;
const shortTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const time=at=>shortTime.format(at);
const signed=value=>number(value)?(value>0?'+':'')+value.toFixed(2):'—';
const round=value=>Number(value.toFixed(2));
const cache=new Map();
const modes={score:'总分',rank:'名次',gap:'距目标分差'};
let period=24, mode='score', showCut=false, zoom=null, pinned=null, teamKey='';
const hidden=new Set();
let lastMount, chartTarget;

export function trendValue(sample,index,metric){
  const [rank,score]=sample.teams[index]??[];
  if(metric==='rank')return number(rank)?rank:null;
  if(!number(score))return null;
  if(metric==='gap')return number(sample.cut)?round(score-sample.cut):null;
  return score;
}

export function trendStats(points,index=0){
  const scored=points.filter(p=>number(trendValue(p,index,'score')));
  const first=scored[0]?.teams[index],last=scored.at(-1)?.teams[index];
  const delta=scored.length>1?round(last[1]-first[1]):null;
  const rankDelta=scored.length>1&&number(first[0])&&number(last[0])?first[0]-last[0]:null;
  let gain,loss;
  for(let i=1;i<points.length;i++){
    const point=points[i],prev=points[i-1];
    const before=trendValue(prev,index,'score'),after=trendValue(point,index,'score');
    if(!number(before)||!number(after)||point.at-prev.at>gapLimit)continue;
    const change=round(after-before);
    if(change>(gain?.change??0))gain={change,at:point.at};
    if(change<(loss?.change??0))loss={change,at:point.at};
  }
  return {delta,rankDelta,gain,loss};
}

export function mergeSamples(saved,incoming){
  const samples=new Map(saved.map(s=>[s.at,s]));
  for(const sample of incoming)samples.set(sample.at,sample);
  const ordered=[...samples.values()].sort((a,b)=>a.at-b.at);
  return ordered.filter(s=>s.at>=ordered.at(-1).at-30*hour);
}

function loadSamples(endpoint,peers,target,at,entry,update){
  if(entry.pending||entry.checked>=at)return;
  entry.pending=true;
  entry.error=false;
  const query=new URLSearchParams({target});
  peers.forEach(t=>query.append('team',t.id));
  const latest=entry.rows.at(-1);
  if(latest)query.set('since',new Date(latest.at).toISOString());
  fetch(endpoint+'/api/total-trend?'+query,{signal:AbortSignal.timeout(18000),cache:'no-store'})
    .then(async response=>{
      if(!response.ok)throw Error('HTTP '+response.status);
      const {samples}=await response.json();
      entry.rows=mergeSamples(entry.rows,samples);
      entry.checked=at;
    })
    .catch(()=>{entry.error=true})
    .finally(()=>{entry.pending=false;update()});
}

function scale(values,rank){
  let lo=Math.min(...values),hi=Math.max(...values);
  const padding=Math.max((hi-lo)*.09,rank?1:.05);
  if(rank){
    lo=Math.max(1,Math.floor(lo-padding));
    hi=Math.max(lo+4,Math.ceil(hi+padding));
    hi=lo+4*Math.ceil((hi-lo)/4);
  }else{
    lo-=padding;
    hi+=padding;
  }
  const ticks=Array.from({length:5},(_,i)=>rank?lo+i*(hi-lo)/4:hi-i*(hi-lo)/4);
  return {ticks,y:value=>100*(rank?value-lo:hi-value)/(hi-lo)};
}

export function mountTotalTrend(root,options){
  const {peers,at,endpoint,esc,date,fmt,download}=options;
  const target=chartTarget??options.target;
  const key=JSON.stringify([peers.map(team=>team.id),target]);
  if(teamKey!==key){
    teamKey=key;
    zoom=null;
    pinned=null;
    hidden.clear();
  }
  let entry=cache.get(key);
  if(!entry){
    entry={rows:[],checked:0};
    cache.set(key,entry);
    if(cache.size>8)cache.delete(cache.keys().next().value);
  }
  lastMount={root,paint};
  function update(){
    if(teamKey===key&&lastMount.root.isConnected)lastMount.paint();
  }
  function request(){
    loadSamples(endpoint,peers,target,at,entry,update);
    paint();
  }
  function paint(){
    const end=entry.rows.at(-1)?.at;
    const points=entry.rows.filter(p=>zoom?p.at>=zoom[0]&&p.at<=zoom[1]:!period||p.at>=end-period*hour);
    if(zoom&&points.length<2){zoom=null;paint();return}
    const title=`<div class="card-head"><div><h2>官方总分走势</h2>
      <small>${esc(peers[0].name)} · ${points.length?date(points[0].at)+' — '+date(points.at(-1).at)+' · '+points.length+' 份快照':'总榜快照'}</small></div>
      ${points.length?'<div class="tools"><button data-total-csv>下载 CSV</button><button data-image>下载图片</button><button data-copy-image>复制图片</button></div>':''}</div>`;
    const warning=entry.error?'<div class="chart-empty">历史同步失败 <button data-retry>重试</button></div>':
      end&&end<at-120000?'<div class="chart-empty">历史曲线更新至 '+date(end)+'，最新总榜正在同步。</div>':'';
    if(!points.length){
      root.innerHTML=title+(warning||`<div class="chart-empty">${entry.pending?'正在读取总分历史…':'等待总榜快照'}</div>`);
      root.querySelector('[data-retry]')?.addEventListener('click',request);
      return;
    }
    const latest=points.at(-1),stats=trendStats(points);
    const rank=mode==='rank';
    const targetLabel='第 '+target+' 名';
    const format=v=>!number(v)?'—':rank?'#'+v:mode==='gap'?signed(v):fmt(v);
    const jump=(label,item)=>`<button class="tt-jump" data-jump="${item?.at??''}" ${item?'':'disabled'}>
      <small>${label}</small><b class="${item?.change>0?'tt-positive':'tt-negative'}">${signed(item?.change)}</b>
      ${item?`<span>${time(item.at)} ↗</span>`:''}</button>`;
    const rankChange=stats.rankDelta;
    const controls=`<div class="tt-controls">
      <div class="view-switch">${Object.entries(modes).map(([id,label])=>`<button data-mode="${id}" aria-pressed="${mode===id}">${label}</button>`).join('')}</div>
      <select class="tt-goal" aria-label="图表目标名次">
        <option value="">跟随总榜 · 第 ${options.target} 名</option>
        ${[1,3,5,10,20,30,50,100,200,500].map(n=>`<option value="${n}" ${chartTarget===n?'selected':''}>目标 · 第 ${n} 名</option>`).join('')}
      </select>
      <div class="tt-period">${[[1,'1 小时'],[6,'6 小时'],[24,'24 小时'],[0,'全部']].map(([hours,label])=>`<button data-hours="${hours}" aria-pressed="${!zoom&&hours===period}">${label}</button>`).join('')}
      ${zoom?'<button data-reset-zoom>恢复范围</button>':''}</div></div>`;
    const summary=`<div class="tt-summary"><div><small>区间总分变化</small><b>${signed(stats.delta)}</b></div>
      <div><small>区间名次变化</small><b>${!number(rankChange)?'—':rankChange===0?'持平':(rankChange>0?'↑ ':'↓ ')+Math.abs(rankChange)}</b></div>
      ${jump('单次最大涨分',stats.gain)}${jump('单次最大降分',stats.loss)}</div>`;
    const legends=peers.map((team,i)=>`<button class="tt-key tt-c${i}" data-line="${i}" aria-pressed="${!hidden.has(i)}" ${i?'':'disabled'}><i></i>${esc(team.name)}</button>`).join('');
    const legend=`<div class="tt-legend">${legends}${mode==='gap'?`<span>相对${targetLabel} · 正值领先</span>`:
      `<button class="tt-key tt-target" aria-pressed="${showCut}" data-cut><i></i>${targetLabel}${rank?'':'分数线'}</button>`}</div>`;
    const lines=peers.map((_,i)=>({i,values:points.map(p=>trendValue(p,i,mode))})).filter(line=>!hidden.has(line.i));
    if(showCut||mode==='gap')lines.push({i:-1,values:points.map(p=>rank?target:mode==='gap'?0:p.cut)});
    const values=lines.flatMap(line=>line.values.filter(number));
    const base=title+warning+controls+summary+legend;
    root.innerHTML=base+'<div class="tt-body"></div>';
    root.querySelector('[data-retry]')?.addEventListener('click',request);
    root.querySelector('[data-total-csv]').onclick=()=>{
      const columns=['时间（北京时间）',targetLabel+'分数线',...peers.flatMap(t=>[t.name+' 总分',t.name+' 名次',t.name+' 距目标分差'])];
      const rows=points.map(p=>[date(p.at),p.cut,...peers.flatMap((_,i)=>['score','rank','gap'].map(metric=>trendValue(p,i,metric)))]);
      download(csv(columns,rows),'text/csv;charset=utf-8',peers[0].name+'-官方总分走势.csv');
    };
    root.querySelector('.tt-goal').onchange=event=>{
      chartTarget=Number(event.target.value)||undefined;
      mountTotalTrend(root,options);
    };
    root.onclick=event=>{
      const b=event.target.closest('button');
      if(!b)return;
      const d=b.dataset;
      if(d.mode)mode=d.mode;
      else if(d.hours!==undefined){period=Number(d.hours);zoom=null;pinned=null}
      else if(d.resetZoom!==undefined){zoom=null;pinned=null}
      else if(d.line!==undefined){
        const i=Number(d.line);
        if(hidden.has(i))hidden.delete(i);else hidden.add(i);
      }else if(d.cut!==undefined)showCut=!showCut;
      else if(d.jump){pinned=Number(d.jump);select(pinned);return}
      else return;
      paint();
    };
    const body=root.querySelector('.tt-body');
    const hasData=lines.some(line=>line.i>=0&&line.values.some(number));
    if(!hasData){
      root.querySelectorAll('[data-jump]').forEach(b=>{b.disabled=true});
      body.innerHTML='<p class="chart-empty">当前范围暂无可比较的数据，试试其他时间段或目标名次。</p>';
      return;
    }
    const axes=scale(values,rank);
    const start=points[0].at,span=latest.at-start;
    const x=at=>span?100*(at-start)/span:50;
    const pathFor=({values,i})=>{
      let path='',previous;
      const dots=[];
      values.forEach((value,index)=>{
        if(!number(value)){previous=null;return}
        const at=points[index].at;
        const fresh=!previous||at-previous>gapLimit;
        const px=x(at),py=axes.y(value);
        path+=(fresh?'M':'L')+(px*10).toFixed(2)+' '+(py*3).toFixed(2);
        if(i>=0&&(fresh||index===points.length-1||points[index+1].at-at>gapLimit)){
          dots.push(`<i class="tt-end" style="left:${px}%;top:${py}%"></i>`);
        }
        previous=at;
      });
      const palette=getComputedStyle(root);
      const ink=i<0?'var(--muted)':[
        palette.getPropertyValue('--tt-main'),palette.getPropertyValue('--tt-rival'),
        palette.getPropertyValue('--tt-up'),'#a66be5','#e65a98',
      ][i];
      return `<div class="tt-line ${i<0?'tt-target':'tt-c'+i}">
        <svg viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
        <path d="${path}" fill="none" stroke="${i<0?palette.getPropertyValue('--muted'):ink}" stroke-width="${i===0?2.6:2}" stroke-dasharray="${i<0?'5 6':'none'}" vector-effect="non-scaling-stroke"/></svg>${dots.join('')}</div>`;
    };
    const gaps=points.flatMap((p,i)=>{
      if(!i||p.at-points[i-1].at<=gapLimit)return [];
      const from=x(points[i-1].at);
      return [`<div class="tt-gap" style="left:${from}%;width:${x(p.at)-from}%"></div>`];
    });
    const ticks=axes.ticks.map((v,i)=>`<span class="tt-grid" style="top:${25*i}%"><span>${format(v)}</span></span>`).join('');
    const labels=Array.from({length:span?5:1},(_,i)=>{
      const at=start+span*i/4;
      return `<span style="left:${x(at)}%">${time(at)}</span>`;
    }).join('');
    body.innerHTML=`<div class="tt-frame"><div class="tt-plot" tabindex="0" role="slider" aria-label="选取总榜快照" aria-valuemin="1" aria-valuemax="${points.length}">
      ${ticks}${gaps.join('')}${lines.slice().reverse().map(pathFor).join('')}
      <div class="tt-brush" hidden></div><div class="tt-cursor"></div><div class="tt-dates">${labels}</div>
      </div></div>
      <div class="tt-nav"><button data-step="-1" aria-label="上一份快照">‹</button><strong></strong><button data-step="1" aria-label="下一份快照">›</button>
      <button data-latest>回到最新</button><small>点选锁定 · 横拖放大${gaps.length?' · 斜纹区为采集空档':''}</small></div>
      <div class="tt-readings"></div>`;
    const plot=body.querySelector('.tt-plot'),cursor=body.querySelector('.tt-cursor');
    const prev=body.querySelector('[data-step="-1"]'),next=body.querySelector('[data-step="1"]');
    const readings=body.querySelector('.tt-readings');
    let selected=-1;
    function nearest(at){
      let i=0;
      while(i<points.length-1&&at>(points[i].at+points[i+1].at)/2)i++;
      return i;
    }
    function select(at){
      const index=nearest(at),p=points[index];
      if(selected===index)return;
      selected=index;
      prev.disabled=index===0;
      next.disabled=index===points.length-1;
      plot.setAttribute('aria-valuenow',String(index+1));
      plot.setAttribute('aria-valuetext',date(p.at)+' '+format(trendValue(p,0,mode)));
      cursor.style.left=x(p.at)+'%';
      cursor.innerHTML=lines.map(line=>number(line.values[index])&&line.i>=0?
        `<i class="tt-end tt-c${line.i}" style="top:${axes.y(line.values[index])}%"></i>`:'').join('');
      body.querySelector('.tt-nav strong').textContent=date(p.at);
      const before=points[index-1];
      const adjacent=before&&p.at-before.at<=gapLimit;
      readings.innerHTML=peers.map((team,i)=>{
        if(hidden.has(i))return '';
        const [place,score]=p.teams[i]??[];
        const old=adjacent?trendValue(before,i,'score'):null;
        const change=number(old)&&number(score)?signed(round(score-old)):'—';
        const lead=number(score)&&number(p.teams[0]?.[1])?round(p.teams[0][1]-score):null;
        const context=i?'主队相对该队 '+signed(lead):'距第 '+target+' 名 '+signed(trendValue(p,i,'gap'));
        return `<div class="tt-reading tt-c${i}"><span>${esc(team.name)}</span>
          <strong>${fmt(score)}</strong> <b>${number(place)?'#'+place:'未上榜'}</b>
          <small>较上一快照 ${change}　${context}</small></div>`;
      }).join('');
    }
    if(pinned!==null&&(pinned<start||pinned>latest.at))pinned=null;
    select(pinned??latest.at);
    function step(n){
      pinned=points[Math.min(points.length-1,Math.max(0,selected+n))].at;
      select(pinned);
    }
    prev.onclick=()=>step(-1);
    next.onclick=()=>step(1);
    body.querySelector('[data-latest]').onclick=()=>{
      pinned=null;
      if(zoom){zoom=null;paint()}else select(latest.at);
    };
    plot.onkeydown=e=>{
      if(!['ArrowLeft','ArrowRight','Home','End','Escape'].includes(e.key))return;
      e.preventDefault();
      if(e.key==='Escape'){pinned=null;zoom=null;paint();root.querySelector('.tt-plot')?.focus({preventScroll:true});return}
      step({ArrowLeft:-1,ArrowRight:1,Home:-points.length,End:points.length}[e.key]);
    };
    const brush=body.querySelector('.tt-brush');
    const position=e=>{
      const rect=plot.getBoundingClientRect();
      return Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width));
    };
    let drag=null;
    plot.onpointerdown=e=>{
      if(!e.isPrimary||e.button!==0)return;
      plot.setPointerCapture(e.pointerId);
      drag=position(e);
    };
    plot.onpointermove=e=>{
      const pos=position(e);
      if(drag!==null){
        brush.hidden=false;
        brush.style.left=100*Math.min(pos,drag)+'%';
        brush.style.width=100*Math.abs(pos-drag)+'%';
      }
      if(drag!==null||pinned===null)select(start+pos*span);
    };
    plot.onpointerup=e=>{
      if(drag===null)return;
      const pos=position(e),a=nearest(start+drag*span),b=nearest(start+pos*span);
      const moved=Math.abs(pos-drag)*plot.clientWidth;
      drag=null;
      brush.hidden=true;
      if(moved>12&&a!==b){
        zoom=[points[Math.min(a,b)].at,points[Math.max(a,b)].at];
        pinned=null;
        paint();
      }else{
        pinned=points[b].at;
        select(pinned);
      }
    };
    plot.onpointercancel=()=>{drag=null;brush.hidden=true;select(pinned??latest.at)};
    plot.onpointerleave=()=>{if(drag===null)select(pinned??latest.at)};
  }
  request();
}
