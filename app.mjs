import {statistics} from './lib/statistics.mjs?v=20261216-history2';
import {cleanCharts} from './lib/charts.mjs';
import {scoreDrops} from './lib/score-drops.mjs';
import {mountTotalTrend} from './lib/total-trend.mjs?v=pool1';
import {cacheBoard,readBoard} from './lib/board-cache.mjs?v=20261216-history2';
import {latestSnapshot,historySnapshot,cloudEndpoint} from './lib/live-source.mjs?v=20261216-history2';
import {pageWindow,pageSizes} from './lib/pagination.mjs';
import {number,valid,publicRows,csv} from './lib/model.mjs';
import {compareRanking,meetsChangeFilter,rankingTarget,rivalCircle,rankBand} from './lib/ranking-insights.mjs?v=20261209-ranking';
import {mergeLiveSubmissions,scorePoints} from './lib/score-trend.mjs?v=20261216-sync';
import {timeChart} from './lib/time-chart.mjs?v=20261216-sync';
import {activeTeams,submissionActivity,submissionCounts,submissionName,teamCaseGaps,topScores} from './lib/race-insights.mjs?v=20261212-counts';
const dateFormat=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'medium',hourCycle:'h23'});
const $=s=>document.querySelector(s),esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),fmt=x=>number(x)?x.toFixed(2):'—',time=x=>valid(x)?x>=1000?(x/1000).toFixed(2)+' ms':x.toFixed(2)+' μs':'未公开',date=value=>{
  const at=typeof value==='number'?value:Date.parse(value);
  return Number.isFinite(at)?dateFormat.format(at):'未记录';
};
const saved=(key,fallback)=>{try{return JSON.parse(localStorage.getItem('ict-monitor:'+key))??fallback}catch{return fallback}},save=(k,v)=>{try{localStorage.setItem('ict-monitor:'+k,JSON.stringify(v))}catch{}};
let data,archive,archivePromise,busy=false,view='overview',opId='',query='',status='',favoriteOnly=false,page=0,caseId='',teamId='',compare=new Set(),lastExport=null;let pageSize=Number(saved('page-size',50));const favorites=new Set(saved('favorites',[]));document.documentElement.dataset.theme=saved('theme','light');

let myTeam=saved('my-team',null);
let rankPeriod=saved('rank-period','previous'),rankFilter='all';
const targetRanks=saved('rank-goals',{}),openRankPanels=new Set();
let savedRivals=saved('rank-rivals',[]),pickerMode='mine';
let recordMode='records',recordPerson=null,countOrder='count';
let activityHour=null,activityTeam='',recordOperator='',recordStatus='';
let pendingCase='';
let trendOperator='',trendPeriod='all',trendPassed=false,trendSubmission='';
let trendRequestedRevision=null,trendLoading=false,trendLoadError=false,trendResult,archiveSyncAttempt='',archiveError='';
let searchTimer, composingSearch=null, pickerComposing=false;
const teamOrder=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'});
const teamPicker=$('#team-picker');
const pickerSearch=$('#team-picker-search');

let pickerSnapshot,pickerEntries;
function availableTeams(){
  if(pickerSnapshot===data)return pickerEntries;
  const candidates=new Map(data.total.map(team=>[team.id,team]));
  for(const operator of data.operators){
    for(const team of operator.rows)if(!candidates.has(team.id))candidates.set(team.id,{...team,rank:null});
  }
  pickerSnapshot=data;
  pickerEntries=[...candidates.values()].sort((a,b)=>teamOrder.compare(a.name??'',b.name??'')||(a.rank??0)-(b.rank??0));
  return pickerEntries;
}

function renderTeamPicker(){
  const text=pickerSearch.value.trim().toLocaleLowerCase();
  const teams=availableTeams().filter(team=>(pickerMode!=='rivals'||team.id!==myTeam?.id)&&[team.name,team.id].some(value=>String(value??'').toLocaleLowerCase().includes(text)));
  const list=$('#team-picker-results');
  list.innerHTML=teams.length?teams.map(team=>`<li><button type="button" data-pick-team="${esc(team.id)}" aria-pressed="${pickerMode==='rivals'?savedRivals.includes(team.id):team.id===myTeam?.id}"><span>${esc(team.name)}</span><small>${pickerMode==='rivals'&&savedRivals.includes(team.id)?'已固定':team.id===myTeam?.id?'我的队伍':team.rank?'#'+esc(team.rank):''}</small></button></li>`).join(''):'<li class="picker-empty">没有匹配的队伍</li>';
  $('#team-picker-count').textContent=teams.length+' 支队伍';
}

function syncMyTeam(){
  const button=$('#my-team');
  button.disabled=!data;
  if(data&&myTeam){
    const name=data.total.find(team=>team.id===myTeam.id)?.name;
    if(name&&name!==myTeam.name){myTeam={...myTeam,name};save('my-team',myTeam)}
  }
  button.querySelector('span').textContent=myTeam?.name||'我的队伍';
  button.title=myTeam?`我的队伍 · ${myTeam.name}`:'选择要置顶的队伍';
}

function selectMyTeam(team){
  const previous=myTeam?.id;
  myTeam=team?{id:team.id,name:team.name}:null;
  save('my-team',myTeam);
  if(myTeam||teamId===previous)teamId=myTeam?.id??'';
  teamPicker.close();
  render();
}

function pinnedRows(ranking,matched,row){
  const first=myTeam&&ranking.find(team=>team.id===myTeam.id);
  const own=myTeam?[row(first??myTeam,'mine',!first)]:[];
  return [...own,...matched.filter(team=>team.id!==myTeam?.id&&favorites.has(team.id)).map(team=>row(team,'favorite'))];
}

const rankCell=(rank,pin)=>
  (rank==null?'—':esc(rank))+(pin?`<small>${pin==='mine'?'我的队伍':'关注置顶'}</small>`:'');

const op=()=>data.operators.find(x=>x.id===opId)??data.operators[0],name=id=>data.total.find(t=>t.id===id)?.name??data.operators.flatMap(o=>o.rows).find(r=>r.id===id)?.name??id;
const badge=s=>`<span class="tag ${/^pass$/i.test(s)?'pass':/running|pending|judging|queued|incomplete/i.test(s)?'pending':s?'failed':''}">${esc(s??'未记录')}</span>`;
const teamCell=r=>`<button class="star ${favorites.has(r.id)?'on':''}" data-star="${esc(r.id)}" title="关注并置顶">${favorites.has(r.id)?'★':'☆'}</button><button class="link" data-team="${esc(r.id)}">${esc(r.name)}</button>`;
const options=()=>data.operators.map(o=>`<option value="${o.id}" ${o.id===op().id?'selected':''}>${esc(o.title)}</option>`).join('');
const buttons=()=>'<details class="tools export-menu"><summary>导出</summary><div><button data-export>下载 CSV</button><button data-image>下载图片</button><button data-copy-image>复制图片</button></div></details>';
function filtered(rows,filterStatus=status){const q=query.trim().toLowerCase();return rows.filter(r=>(!q||[r.name,r.id,r.submitter,r.displayId,r.submissionId].some(x=>String(x??'').toLowerCase().includes(q)))&&(!favoriteOnly||r.id===myTeam?.id||favorites.has(r.id))&&(!filterStatus||r.status===filterStatus));}
function table(headers,rows){const labels=headers.map(h=>h.label??h);const labeled=rows.map(row=>{let i=0;return row.replace(/<td(\s[^>]*)?>/g,(tag,attrs='')=>'<td'+attrs+' data-label="'+esc(labels[i++]??'')+'">')});return '<div class="table-wrap"><table><thead><tr>'+headers.map(h=>'<th class="'+(h.num?'num':'')+'">'+esc(h.label??h)+(h.keys??'')+'</th>').join('')+'</tr></thead><tbody>'+ (labeled.join('')||'<tr><td colspan="'+headers.length+'" class="empty">暂无匹配记录</td></tr>')+'</tbody></table></div>';}
function pagination(rows,render){const window=pageWindow(rows.length,pageSize,page);page=window.page;const controls=position=>'<div class="pager"><span>'+rows.length+' 条 · '+(rows.length?window.start+1:0)+'–'+window.end+'</span><div class="tools"><label>每页 <select data-page-size aria-label="每页条数（'+position+'）">'+pageSizes.map(n=>'<option value="'+n+'" '+(n===window.size?'selected':'')+'>'+(n===0?'全部展示':n+' 条')+'</option>').join('')+'</select></label><button data-page="-1" '+(page===0?'disabled':'')+'>上一页</button><label>第 <select data-page-index aria-label="选择页码（'+position+'）">'+Array.from({length:window.pages},(_,i)=>'<option value="'+i+'" '+(i===page?'selected':'')+'>'+(i+1)+'</option>').join('')+'</select> / '+window.pages+' 页</label><button data-page="1" '+(page+1>=window.pages?'disabled':'')+'>下一页</button></div></div>';return controls('顶部')+render(rows.slice(window.start,window.end))+controls('底部');}
function filters(extra=''){return `<div class="filters"><input id="search" type="search" aria-label="搜索榜单" placeholder="${view==='overview'?'搜索队名或队伍 ID':'队名、提交人或提交 ID'}" value="${esc(query)}"><label><input id="only-favorite" type="checkbox" ${favoriteOnly?'checked':''}> 仅关注队伍</label>${extra}</div>`;}
const viewTitles={stats:'统计分析',drops:'藏分观察榜',overview:'竞赛总榜',operators:'算子分榜',operator:'算子分榜',teams:'队伍战报',submissions:'提交记录',tbest:'TBest 变化'};
let scope='all', expandedScores=saved('expanded-scores',false),showCharts=false;
const byOperator=new WeakMap();
function teamIndex(operator){
  if(!byOperator.has(operator.rows))byOperator.set(operator.rows,new Map(operator.rows.map(row=>[row.id,row])));
  return byOperator.get(operator.rows);
}

function metrics(){
  $('h1').textContent=viewTitles[view]??viewTitles.overview;
  const strip=$('#metrics');
  if(view!=='overview'){strip.replaceChildren();return}
  const rows=data.total;
  const complete=rows.filter(r=>r.passCount===data.operators.length).length;
  const cutoff=n=>fmt(rows.find(r=>r.rank===n)?.score);
  const stats=[['all','参赛队伍',rows.length,'队'],['passed','全算子通过',complete,'队'],
    ['10','前 10 名分数线',cutoff(10),'分'],['50','前 50 名分数线',cutoff(50),'分']];
  const max=Math.max(1,...rows.map(r=>r.score??0));
  const counts=Array(24).fill(0);
  for(const row of rows)if(number(row.score))counts[Math.min(23,Math.max(0,Math.floor(row.score/max*24)))]++;
  const peak=Math.max(1,...counts);
  const bars=counts.map((count,i)=>{
    const label=`${fmt(i*max/24)} – ${fmt((i+1)*max/24)} 分 · ${count} 队`;
    return `<i style="height:${count/peak*100}%" title="${label}"></i>`;
  }).join('');
  strip.innerHTML=stats.map(([value,label,amount,unit])=>`
    <button class="stat" data-scope="${value}" aria-pressed="${scope===value}" title="筛选${label}">
      <span>${label}</span><strong>${amount}</strong><small>${unit}</small>
    </button>`).join('')+`<div class="distribution"><span>总分分布</span>
      <div class="histogram">${bars}</div><small>0<span>${fmt(max)}</span></small></div>`;
}

const clockFormat=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
function latestBoardTime(operator){
  const candidates=operator?[operator.capturedAt]:[data?.capturedAt,data?.boardTimes?.total,...(data?.operators??[]).map(o=>o.capturedAt)];
  return Math.max(Date.now(),...candidates.map(v=>Date.parse(v)).filter(Number.isFinite));
}
function pollIntervalMs(){
  return 30000;
}
function freshness(){
  if(!data)return;
  const at=view==='operator'||view==='tbest'?op().capturedAt:view==='overview'?data.boardTimes?.total??data.capturedAt:data.capturedAt;
  const age=Math.max(0,Math.floor((Date.now()-Date.parse(at))/60000));
  const local=data.connection==='cached',backup=data.connection==='backup';
  const stamp=$('#freshness');
  const interval=Math.round(pollIntervalMs()/1000);
  stamp.textContent=(local?'本地快照':backup?'备用快照':'更新于')+' '+clockFormat.format(new Date(at));
  stamp.title=date(at)+' · 北京时间 · 每 '+interval+' 秒检查';
  stamp.classList.toggle('stale',age>15||backup||local);
  const errors=data.collection?.errors??[];
  const issues=errors.length;
  const failedNames=[...new Set(errors.map(e=>e.operator).filter(Boolean))].join('、');
  const olderArchive=['teams','tbest','submissions','drops'].includes(view)&&archive?.offline;
  const warning=local?'正在同步最新榜单…':[
    olderArchive?'历史同步失败，显示已缓存的提交和 TBest 记录。':'',
    backup?'实时更新暂不可用，显示最近有效快照。':'',
    age>15?'快照时间 '+date(at)+'，已超过 15 分钟。':'',
    issues?`${issues} 个榜单采集异常${failedNames?'（'+failedNames+'）':''}。`:''
  ].join('');
  $('#notice').textContent=warning;
  $('#notice').classList.toggle('warning',!local&&Boolean(warning));
}

const imageActions=()=>'<div class="tools"><button data-image>下载图片</button><button data-copy-image>复制图片</button></div>';
const barWidth=(value,max)=>Math.max(0,Math.min(100,100*value/max))+'%';
const hourFormat=new Intl.DateTimeFormat('zh-CN',{
  timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
});
const hourLabel=timestamp=>hourFormat.format(timestamp);

function overviewCharts(){
  const leaders=topScores(data.total,myTeam?.id);
  const maximum=Math.max(1,...leaders.map(team=>team.score));
  const bars=leaders.map(team=>`
    <button class="chart-bar-row ${team.id===myTeam?.id?'chart-own':''}" data-team="${esc(team.id)}">
      <span class="bar-label"><small>#${esc(team.rank)}</small> ${esc(team.name)}</span>
      <span class="bar-track" aria-hidden="true"><i style="width:${barWidth(team.score,maximum)}"></i></span>
      <strong>${fmt(team.score)}</strong>
    </button>`).join('');
  const selected=myTeam&&data.total.find(team=>team.id===myTeam.id);
  const tiles=data.operators.map(operator=>{
    const row=myTeam&&operator.rows.find(team=>team.id===myTeam.id);
    return `<button class="overview-operator" data-op="${esc(operator.id)}">
      <span>${esc(operator.title)}</span><strong>${myTeam?(row?'#'+esc(row.rank):'未上榜'):operator.rows.length+' 队'}</strong>
      <small>${myTeam?(row?fmt(row.score)+' 分':'—'):'领先 '+fmt(operator.rows[0]?.score)+' 分'}</small>
    </button>`;
  }).join('');
  return `<div class="overview-charts">
    <section class="card insight-card" aria-label="官方总分对比">
      <div class="card-head"><div><h2>官方总分对比</h2><small>总榜前六${myTeam?' · 含我的队伍':''} · 点击队名看战报</small></div><div class="tools"><button data-jump-ranking>查看榜单 ↓</button></div></div>
      <div class="chart-bars">${bars||'<p class="chart-empty">暂无有效成绩</p>'}</div><div class="chart-actions">${imageActions()}</div>
    </section>
    <section class="card insight-card">
      <div class="card-head"><div><h2>${myTeam?esc(myTeam.name)+' · 各算子排名':'算子速览'}</h2><small>${selected?'总榜 #'+esc(selected.rank)+' · '+fmt(selected.score)+' 分':'点击算子查看完整分榜'}</small></div>
      <div class="tools">${myTeam?`<button data-team="${esc(myTeam.id)}">我的战报</button>`:'<button data-open-team-picker>设定我的队伍</button>'}</div></div>
      <div class="overview-operator-grid">${tiles}</div>
    </section>
  </div>`;
}

function caseGapChart(team){
  const gaps=teamCaseGaps(data.operators,team.id).slice(0,6);
  const maximum=Math.max(1,...gaps.map(gap=>gap.ratio-1));
  return `<section class="chart-section" aria-label="公开点耗时差距">
    <div class="chart-section-head"><div><h3>最值得关注的公开点</h3><small>当前上榜提交耗时 ÷ 当前 TBest · 按倍数取前六</small></div></div>
    <div class="chart-bars">${gaps.map(({operator,point,elapsed,ratio})=>`
      <button class="chart-bar-row gap-row" data-gap-operator="${esc(operator.id)}" data-gap-case="${esc(point.id)}"
        title="${esc('当前 '+time(elapsed)+'，TBest '+time(point.tbest))}">
        <span class="bar-label"><b>${esc(operator.title)} · 点 ${point.index}</b><small>${time(elapsed)} / ${time(point.tbest)}</small></span>
        <span class="bar-track" aria-hidden="true"><i style="width:${barWidth(ratio-1,maximum)}"></i></span>
        <strong>${ratio.toFixed(2)}×</strong>
      </button>`).join('')||'<p class="chart-empty">暂无比当前 TBest 更慢的有效公开点</p>'}</div>
  </section>`;
}

function submissionChart(hours, selectedHour, chartRows){
  const maximum=Math.max(1,...hours.map(hour=>hour.rows.length));
  const shown=hours.reduce((sum,hour)=>sum+hour.rows.length,0);
  const counts=activeTeams(chartRows);
  const selected=selectedHour??'';
  const columns=hours.map(({start,rows},index)=>{
    const label=hourLabel(start),active=start===selected;
    return `<button class="hour-bin" data-activity-hour="${start}" aria-pressed="${active}"
      aria-label="${esc(label)} 起 1 小时，${rows.length} 条提交" title="${esc(label)} · ${rows.length} 条">
      <span class="hour-value">${rows.length||' '}</span>
      <span class="hour-track" aria-hidden="true"><i style="height:${barWidth(rows.length,maximum)}"></i></span>
      <span class="hour-label">${index%4===0?label.slice(-5):'&nbsp;'}</span>
    </button>`;
  }).join('');
  return `<section class="chart-section" aria-label="最近 24 个整点时段">
    <div class="chart-section-head"><div><h3>提交活动</h3><small>最近 24 个小时段 · 北京时间 · 当前小时仍在累计</small></div>
      <div class="chart-totals"><strong>${shown.toLocaleString('zh-CN')}</strong> 条已采集提交</div></div>
    <div class="hour-grid">${columns}</div>
    <div class="activity-details">
      <div><b>${selectedHour===null?'近 24 个小时段':hourLabel(selectedHour)+' 起 1 小时'}</b>
      <small>${chartRows.length} 条提交 · ${counts.length} 支队伍</small></div>
      ${selectedHour===null?'':'<button type="button" data-clear-hour>查看全部时段</button>'}
    </div>
    <div class="activity-teams">${counts.slice(0,8).map(team=>`
      <button data-activity-team="${esc(team.id)}" aria-pressed="${activityTeam===team.id}"
        title="${esc(team.name)}"><span>${esc(team.name)}</span><strong>${team.count}</strong></button>`).join('')||'<small>这个范围暂无带官方提交时间的记录</small>'}
      ${counts.length>8?`<small>展示提交最多的 8 支队伍</small>`:''}
    </div>
  </section>`;
}


const rankPeriods=[['previous','上一份快照'],['hour','约 1 小时前'],['yesterday','约 24 小时前']];
const rankFilters=[['all','全部队伍'],['changed','仅变动'],['up','升名次'],['down','降名次'],
  ['gain','涨分'],['loss','降分'],['new','新上榜']];
const baselineCache=new Map();

function comparisonFor(board,capturedAt){
  const key=JSON.stringify([board,capturedAt,rankPeriod]);
  let comparison=baselineCache.get(key);
  if(!comparison&&capturedAt&&data.connection!=='cached'&&data.collection?.provider!=='github'){
    comparison={state:'loading',key};
    baselineCache.set(key,comparison);
    if(baselineCache.size>24)baselineCache.delete(baselineCache.keys().next().value);
    const search=new URLSearchParams({board,at:capturedAt,period:rankPeriod});
    fetch(cloudEndpoint+'/api/rank-baseline?'+search,{signal:AbortSignal.timeout(15000)})
      .then(response=>{
        if(!response.ok)throw Error('HTTP '+response.status);
        return response.json();
      }).then(value=>{
        comparison.state=value.ranks?'ready':value.reason==='snapshot-unavailable'?'missing':'waiting';
        comparison.at=value.baselineAt;
        comparison.ranks=value.ranks;
      }).catch(()=>{comparison.state='error'}).finally(()=>{
        const current=JSON.stringify(view==='overview'
          ? ['total',data.boardTimes?.total??data.capturedAt,rankPeriod]
          : view==='operator'&&!caseId?[op().id,op().capturedAt,rankPeriod]:[]);
        if(current===key)render();
      });
  }
  return comparison??{state:'missing'};
}

function changeLabel(delta, isRank){
  if(!number(delta)||delta===0)return '';
  const modifier=delta>0?'positive':delta<0?'negative':'';
  const text=isRank?(delta>0?'↑'+delta:'↓'+Math.abs(delta)):(delta>0?'+':'')+fmt(delta);
  const title=isRank?'名次变化':'分数变化';
  return `<small class="rank-change ${modifier}" title="${title}">${text}</small>`;
}

function addRankChangesToCsv(rows,changes,comparison){
  if(comparison?.state!=='ready')return;
  lastExport.headers.push('名次变化','官方分变化','变动','对比时间（北京时间）');
  const getRows=lastExport.getRows;
  lastExport.getRows=()=>{
    const lines=getRows();
    lines.forEach((line,index)=>{
      const change=changes.get(rows[index].id);
      line.push(change?.rankDelta,change?.scoreDelta,change?.newEntry?'新上榜':'',date(comparison.at));
    });
    return lines;
  };
}

function rankingComparisonControls(comparison,changes,rows){
  const message={
    loading:'正在读取对比快照…',waiting:'该时段的快照正在积累',
    missing:'当前榜单时间暂无对应快照',error:'对比快照读取失败',
  }[comparison.state];
  const counts=changes.size?rankFilters.map(([value])=>rows.filter(row=>meetsChangeFilter(changes.get(row.id),value)).length):[];
  return `<div class="ranking-controls">
    <label>对比 <select id="rank-period">${rankPeriods.map(([value,label])=>`<option value="${value}" ${rankPeriod===value?'selected':''}>${label}</option>`).join('')}</select></label>
    <label>变动榜 <select id="rank-filter" ${comparison.state==='ready'?'':'disabled'}>${rankFilters.map(([value,label],index)=>`<option value="${value}" ${rankFilter===value?'selected':''}>${label}${counts.length?' ('+counts[index]+')':''}</option>`).join('')}</select></label>
    <small role="status">${esc(comparison.at?'对比快照 '+date(comparison.at):message??'')}</small>
    ${comparison.state==='error'?'<button data-rank-retry>重试</button>':''}
  </div>`;
}

function targetCard(board,rows,own){
  const targetRank=targetRanks[board]??10;
  const result=rankingTarget(rows,own,targetRank);
  const maximum=Math.max(1,targetRank,...rows.map(row=>number(row.rank)?row.rank:0));
  const explicitPoints=result.points===null?'分差未记录':fmt(result.points)+' 分';
  return `<section class="rank-target" aria-label="目标名次">
    <div class="rank-target-content"><h3>目标名次</h3>
      ${!own?'<small>我的队伍在此榜暂无排名</small>':
        result.target?`<div class="rank-target-summary"><strong>${result.reached?'已达标':'还差 '+result.ranks+' 名'}</strong>
          <span>${result.reached?'当前 #'+esc(own.rank):'距目标 '+explicitPoints}</span></div>
          <small>第 ${targetRank} 名 · ${esc(result.target.name)} · ${fmt(result.target.score)} 分</small>`
          :`<small>当前榜暂无第 ${targetRank} 名 · 我的名次 #${esc(own.rank)}</small>`}
    </div>
    <form id="rank-goal" data-board="${esc(board)}">
      <label for="rank-goal-input">目标前</label>
      <input id="rank-goal-input" type="number" min="1" max="${maximum}" step="1" required value="${targetRank}">
      <button type="submit">保存</button>
    </form>
  </section>`;
}

function rivalPanel(rows,own,changes){
  const rivals=rivalCircle(rows,myTeam.id,savedRivals);
  return `<details class="rank-detail-panel" data-rank-panel="rivals" ${openRankPanels.has('rivals')?'open':''}>
    <summary>竞争对手圈 <small>前后各 3 支 · ${savedRivals.length} 支固定对手</small></summary>
    <div class="rival-tools tools"><button data-open-rival-picker>添加固定对手</button></div>
    ${rivals.length?`<div class="rival-grid">${rivals.map(rival=>{
      const change=changes.get(rival.id),fixed=savedRivals.includes(rival.id);
      const difference=number(own?.score)&&number(rival.score)?own.score-rival.score:null;
      const previousOwn=changes.get(own?.id)?.scoreDelta,previousRival=change?.scoreDelta;
      const relative=number(previousOwn)&&number(previousRival)?Number((previousOwn-previousRival).toFixed(2)):null;
      const label=!number(difference)?'分差暂无':Math.abs(difference)<0.005?'同分':(difference>0?'我领先 ':'我落后 ')+fmt(Math.abs(difference))+' 分';
      return `<div class="rival-team">
        <button class="link" data-team="${esc(rival.id)}">${esc(rival.name??name(rival.id))}</button>
        <span class="rival-rank">${number(rival.rank)?'#'+esc(rival.rank):'未上榜'}${changeLabel(change?.rankDelta,true)}</span>
        <small>${fmt(rival.score)} 分 · ${label}${relative?` · 相对优势 ${relative>0?'+':''}${fmt(relative)} 分`:''}</small>
        <button class="rival-toggle" data-rival-id="${esc(rival.id)}" aria-pressed="${fixed}">${fixed?'移除固定':'固定对手'}</button>
      </div>`;
    }).join('')}</div>`:'<p class="chart-empty">当前暂无可比较的对手</p>'}
  </details>`;
}

function rankHeatmap(teams){
  const boards=data.operators.map(operator=>({operator,byTeam:teamIndex(operator)}));
  const heads=['队伍',...boards.map(({operator})=>operator.title)];
  return `<details class="rank-detail-panel" data-rank-panel="heatmap" ${openRankPanels.has('heatmap')?'open':''}>
    <summary>十算子名次热力表 <small>我的队伍与对手圈</small></summary>
    <div class="heatmap-key"><span class="rank-top">前 10%</span><span class="rank-upper">前 25%</span>
      <span class="rank-mid">前 50%</span><span class="rank-lower">后 50%</span><span>按各分榜的名次分档</span></div>
    <div class="rank-heatmap">${table(heads,teams.map(team=>`<tr><td><button class="link" data-team="${esc(team.id)}">${esc(team.name??name(team.id))}</button></td>
      ${boards.map(({operator,byTeam})=>{
        const row=byTeam.get(team.id);
        return `<td><button class="rank-tile rank-${rankBand(row?.rank,operator.rows.length)}" data-op="${esc(operator.id)}"
          aria-label="${esc(operator.title+' · '+(team.name??name(team.id)))}">
          <b>${number(row?.rank)?'#'+esc(row.rank):'未上榜'}</b><small>${fmt(row?.score)}</small>
        </button></td>`;
      }).join('')}</tr>`))}</div>
  </details>`;
}

function rankingInsights(board,rows,changes){
  if(!myTeam)return '';
  const own=rows.find(row=>row.id===myTeam.id);
  const rivals=rivalCircle(rows,myTeam.id,savedRivals);
  return `<div class="ranking-insights">${targetCard(board,rows,own)}${rivalPanel(rows,own,changes)}
    ${board==='total'?rankHeatmap([own??myTeam,...rivals]):''}</div>`;
}

function overview(){
  const comparison=comparisonFor('total',data.boardTimes?.total??data.capturedAt);
  const changes=compareRanking(data.total,comparison.ranks);
  const matching=filtered(data.total).filter(team=>{
    if(scope==='passed')return team.passCount===data.operators.length;
    return scope==='all'||(number(team.rank)&&team.rank<=Number(scope));
  });
  const rows=comparison.state==='ready'?matching.filter(r=>meetsChangeFilter(changes.get(r.id),rankFilter)):matching;
  const operators=data.operators.map(teamIndex);
  const headers=['排名','队伍',{label:'官方总分',num:true}];
  const totals=[{label:'通过 / 尝试',num:true},{label:'提交次数',num:true}];
  const fullHeaders=[...headers,...data.operators.map(o=>({label:o.title,num:true})),...totals];
  const keys='<div class="cell-list">'+data.operators.map((operator,index)=>
    `<button class="operator-key" data-op="${esc(operator.id)}" title="${esc(operator.title)}" aria-label="${esc(operator.title)}">${String(index+1).padStart(2,'0')}</button>`
  ).join('')+'</div>';
  const heads=expandedScores?fullHeaders:[...headers,{label:'距上一名',num:true},{label:'各算子排名',keys},...totals];
  const gaps=new Map();
  data.total.forEach((team,index)=>{
    const ahead=data.total[index-1];
    if(number(ahead?.score)&&number(team.score))gaps.set(team.id,fmt(ahead.score-team.score));
  });
  function row(r,pin='',missing=false){
    const change=changes.get(r.id);
    const cells=data.operators.map((operator,i)=>{
      const item=operators[i].get(r.id);
      const rank=item?'#'+item.rank:'未上榜';
      const title=esc(`${operator.title} · ${rank} · ${fmt(item?.score)} 分`);
      const attrs=`data-op="${esc(operator.id)}" title="${title}" aria-label="${title}"`;
      if(expandedScores)return `<td class="num"><button class="link" ${attrs}>${fmt(item?.score)}</button><small>${rank}</small></td>`;
      return `<button class="cell-rank rank-${rankBand(item?.rank,operator.rows.length)}" ${attrs}>${item?.rank??'–'}</button>`;
    }).join('');
    return `<tr class="${pin?'pinned '+pin:savedRivals.includes(r.id)?'rival-row':''}">
      <td><b class="position place-${r.rank}">${esc(r.rank??'—')}</b>${pin?'<small>'+(pin==='mine'?'我的队伍':'关注置顶')+'</small>':''}
        ${change?.newEntry?'<small class="rank-change positive">新上榜</small>':changeLabel(change?.rankDelta,true)}</td>
      <td class="name">${teamCell(r)}</td>
      <td class="num score">${missing?'未上榜':fmt(r.score)}${changeLabel(change?.scoreDelta,false)}</td>
      ${expandedScores?cells:`<td class="num gap">${gaps.get(r.id)??'—'}</td><td><div class="cell-list">${cells}</div></td>`}
      <td class="num">${missing?'—':(r.passCount??0)+' / '+(r.attemptCount??0)}</td>
      <td class="num">${missing?'—':r.submissionCount??0}</td></tr>`;
  }
  lastExport={name:'总排名',headers:fullHeaders.map(h=>h.label??h),getRows:()=>{
    return rows.map(r=>[r.rank,r.name,r.score,...operators.map(index=>index.get(r.id)?.score),`${r.passCount}/${r.attemptCount}`,r.submissionCount]);
  }};
  addRankChangesToCsv(rows,changes,comparison);
  const reset=scope!=='all'||query||favoriteOnly||rankFilter!=='all';
  return `${showCharts?overviewCharts():''}<div class="card" id="overall-ranking">
    <div class="card-head">
      <div class="view-switch"><button data-layout="rank" aria-pressed="${!expandedScores}">排名概览</button><button data-layout="score" aria-pressed="${expandedScores}">算子分数</button></div>
      <div class="overview-actions"><a class="drops-open" href="#drops">藏分观察</a><button class="tt-open" data-team="${esc(data.total.find(t=>t.id===myTeam?.id)?.id??data.total[0]?.id)}" title="查看${myTeam?'我的队伍':'总榜第一'}的总分走势"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 3v14h16M5 12l4-5 3 3 6-7"/></svg>总分走势</button><button data-toggle-charts aria-pressed="${showCharts}">${showCharts?'收起图表':'图表分析'}</button>${buttons()}</div>
    </div>
    ${rankingInsights('total',data.total,changes)}
    ${filters(rankingComparisonControls(comparison,changes,matching)+(reset?'<button data-reset>清除筛选</button>':''))}
    <div class="${expandedScores?'score-matrix':'compact-ranking'}">
      ${pagination(rows,slice=>table(heads,[...pinnedRows(data.total,rows,row),...slice.map(r=>row(r))]))}
    </div>
    <div class="note">总分采用官方加权成绩。横排数字按分榜顺序展示，点击可进入对应算子。短横线表示该队暂无上榜记录。</div>
  </div>`;
}
function referenceGrid(operator,visible){
  if(!visible.length)return '<div class="note">当前算子暂无公开测试点</div>';
  const tiles=visible.map(point=>{
    const owners=operator.rows.filter(row=>{
      const elapsed=row.times?.[point.index-1];
      return valid(point.tbest)&&valid(elapsed)&&Math.abs(elapsed-point.tbest)<1e-8;
    }).map(row=>row.name);
    return `<button data-point="${esc(point.id)}" aria-pressed="${caseId===point.id}">
      <span>点 ${point.index}</span><b>${time(point.tbest)}</b><small>${esc(owners.join('、')||'暂无匹配队伍')}</small>
    </button>`;
  }).join('');
  return `<section class="references"><h3>官方 TBest</h3><div>${tiles}</div></section>`;
}
function operatorView(){const o=op(),visible=o.cases.filter(c=>!c.hidden&&!c.unavailable),hidden=o.cases.length-visible.length,rows=caseId?publicRows(o,caseId):o.rows,comparison=caseId?null:comparisonFor(o.id,o.capturedAt),changes=compareRanking(o.rows,comparison?.ranks),matching=filtered(rows),matched=comparison?.state==='ready'?matching.filter(r=>meetsChangeFilter(changes.get(r.id),rankFilter)):matching,heads=['排名','队伍',{label:'官方算子分',num:true},'状态',...visible.map(c=>({label:'公开点 '+c.index,num:true})),'提交 ID / 时间'];
 const row=(r,pin='',missing=false)=>`<tr class="${pin?'pinned '+pin:savedRivals.includes(r.id)?'rival-row':''}"><td>${rankCell(r.publicRank??r.rank,pin)}${changes.get(r.id)?.newEntry?'<small class="rank-change positive">新上榜</small>':changeLabel(changes.get(r.id)?.rankDelta,true)}</td><td class="name">${teamCell(r)}<small>${missing?'':esc(r.submitter??'提交人未记录')}</small></td><td class="num score">${fmt(r.score)}${changeLabel(changes.get(r.id)?.scoreDelta,false)}</td><td>${missing?(caseId&&o.rows.some(team=>team.id===r.id)?'本点暂无有效耗时':'未上榜'):badge(r.status)}</td>${visible.map(c=>`<td class="num ${valid(r.times?.[c.index-1])&&Math.abs(r.times[c.index-1]-c.tbest)<1e-8?'best':''}">${missing?'—':time(r.times?.[c.index-1])}</td>`).join('')}<td class="mono">${r.submissionId?`<button class="link" data-submission="${esc(r.submissionId)}" data-operator="${esc(o.id)}">${esc(r.displayId??r.submissionId)}</button><small>${date(r.submittedAt)}</small>`:'—'}</td></tr>`;
 lastExport={name:o.title+'分榜',headers:heads.map(h=>h.label??h),getRows:()=>matched.map(r=>[r.publicRank??r.rank,r.name,r.score,r.status,...visible.map(c=>r.times[c.index-1]),r.displayId??r.submissionId,r.submittedAt])};lastExport.headers.push('提交时间');
 addRankChangesToCsv(matched,changes,comparison);
 return `<div class="card"><div class="card-head"><div><h2>${esc(o.title)}</h2><span class="subtext">难度 ${o.difficulty} · 公开 ${visible.length} 点 / 隐藏 ${hidden} 点 · 分榜采集 ${date(o.capturedAt)}</span></div><select id="operator">${options()}</select>${buttons()}</div>${caseId?'':rankingInsights(o.id,o.rows,changes)}${filters(`<select id="case-rank"><option value="">官方排名</option>${visible.map(c=>`<option value="${c.id}" ${caseId===c.id?'selected':''}>公开点 ${c.index} 耗时排行</option>`).join('')}</select><select id="status"><option value="">全部状态</option>${[...new Set(o.rows.map(r=>r.status).filter(Boolean))].map(s=>`<option value="${esc(s)}" ${s===status?'selected':''}>${esc(s)}</option>`).join('')}</select>`+(comparison?rankingComparisonControls(comparison,changes,matching):''))}${referenceGrid(o,visible)}${caseId?'<div class="note">按所选公开点的有效耗时排序，再次点击该点可返回官方分榜。</div>':''}${pagination(matched,slice=>table(heads,[...pinnedRows(rows,matched,row),...slice.map(r=>row(r))]))}</div>`;
}
function operatorCards(){
  const failed=new Set((data.collection?.errors??[]).map(e=>e.operator).filter(Boolean));
  return `<div class="card-head"><div><h2>全部算子</h2><p class="subtext">选择算子查看官方排名与公开点耗时。</p></div></div><div class="operator-grid">${data.operators.map((o,i)=>`<button class="card op" data-op="${o.id}"><small>OPERATOR ${String(i+1).padStart(2,'0')} · 难度 ${o.difficulty}${failed.has(o.title)?' · 采集异常':''}</small><h3>${esc(o.title)}</h3><span class="subtext">${o.rows.length} 支队伍 · ${o.cases.filter(c=>!c.hidden).length} / ${o.cases.length} 个点公开 · ${clockFormat.format(new Date(o.capturedAt))}</span><strong>${fmt(o.rows[0]?.score)} <small>领先分数</small></strong><div class="bar"><i style="width:${o.cases.filter(c=>!c.hidden).length/o.cases.length*100}%"></i></div><span class="subtext">${esc(o.rows[0]?.name??'暂无领先队伍')} →</span></button>`).join('')}</div>`;
}
function scoreTrend(team){
  const revision=data.historyRevision??data.revision??data.capturedAt;
  const current=archive&&!archive.offline&&(!data.historyRevision||archive.historyRevision===data.historyRevision);
  if(!current&&trendRequestedRevision!==revision&&!trendLoading){
    trendRequestedRevision=revision;
    trendLoading=true;
    loadArchive().then(value=>{
      trendLoadError=Boolean(value.offline||(data.historyRevision&&value.historyRevision!==revision));
    }).catch(()=>{trendLoadError=true}).finally(()=>{
      trendLoading=false;
      if(view==='teams')render();
    });
  }
  const rows=submissionIndex().teams.get(team.id)??[];
  const withHistory=new Set(rows.filter(row=>number(row.score)&&number(Date.parse(row.submittedAt))).map(row=>row.operatorId));
  const operator=data.operators.find(op=>op.id===trendOperator) ??
    data.operators.find(op=>withHistory.has(op.id)) ?? data.operators[0];
  const points=scorePoints(rows,team.id,operator.id,{period:trendPeriod,passed:trendPassed,now:latestBoardTime(operator)+60000});
  const selected=points.find(point=>point.row.submissionId===trendSubmission)??points.at(-1);
  const index=selected?points.indexOf(selected):-1;
  trendResult={team,operator,points,index};
  const chart=timeChart(points,{
    escape:esc,format:fmt,label:'提交官方分数随时间变化',
    marker:(point,i)=>{
      const row=point.row,variant=/^pass$/i.test(row.status??'')?'passed':row.status?'other':'unknown';
      const description=esc([date(row.submittedAt),fmt(row.score)+' 分',row.status??'未记录',row.displayId??row.submissionId].join(' · '));
      return `<button class="plot-dot ${variant}" data-score-point="${i}" aria-pressed="${point===selected}"
        aria-label="${description}" title="${description}"></button>`;
    },
  });
  const delta=points.length>1?points.at(-1).value-points[0].value:null;
  const periods=[['all','全部记录'],['day','最近 24 小时'],['week','最近 7 天']];
  const metrics=selected?trendMetrics([
    ['有分提交',points.length],['最高分',fmt(Math.max(...points.map(point=>point.value)))],
    ['最近一次',fmt(points.at(-1).value)],['末次较首次',number(delta)?(delta>0?'+':'')+fmt(delta):'—'],
  ]):'';
  return `<section id="score-trend" class="card time-series-card" aria-labelledby="score-trend-title">
    <div class="card-head"><div><h2 id="score-trend-title">提交分数变化</h2>
      <small>${esc(team.name)} · ${esc(operator.title)} · ${periods.find(([value])=>value===trendPeriod)[1]}${trendPassed?' · 仅 Pass':''}</small></div>
      ${points.length?'<div class="tools"><button data-trend-csv>下载 CSV</button><button data-image>下载图片</button><button data-copy-image>复制图片</button></div>':''}
    </div>
    <div class="filters">
      <label>算子 <select id="trend-operator">${data.operators.map(op=>`<option value="${esc(op.id)}"
        ${operator.id===op.id?'selected':''}>${esc(op.title)}${archive&&!withHistory.has(op.id)?'（暂无分数记录）':''}</option>`).join('')}</select></label>
      <label>时间 <select id="trend-period">${periods.map(([value,label])=>`<option value="${value}" ${value===trendPeriod?'selected':''}>${label}</option>`).join('')}</select></label>
      <label><input type="checkbox" id="trend-passed" ${trendPassed?'checked':''}> 仅 Pass</label>
    </div>
    ${trendLoading?'<p class="chart-empty" role="status">正在同步历史分数…</p>':''}
    ${trendLoadError&&!trendLoading?`<div class="trend-load-error">${archive?'历史同步受限，已合并当前榜单最新提交':'历史分数读取失败，仅展示当前榜单提交'} <button data-trend-retry>重试</button></div>`:''}
    ${metrics}${archive||points.length?chart:''}${selected?`<div class="trend-legend"><span class="passed">Pass</span><span class="other">其他状态</span><span class="unknown">状态未记录</span></div>${scorePointDetail(selected,index,points.length,operator)}`:''}
    <div class="note">每个点取本站已采集提交的最近观测官方分（自动合并当前榜单最新提交）。横轴为北京时间，缺少提交时间或官方分的记录不绘制。</div>
  </section>`;
}

function trendMetrics(entries){
  return `<dl class="trend-stats">${entries.map(([label,value])=>`<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>`;
}

function scorePointDetail({row,value},index,count,operator){
  const link=row.submissionId?`<a href="https://cannjudge.cn/public/ictcompetition/${encodeURIComponent(operator.name)}/submission/${encodeURIComponent(row.submissionId)}" target="_blank" rel="noopener">官方详情 ↗</a>`:'';
  return `<div class="trend-detail" aria-live="polite">
    <div class="trend-detail-title"><b>${fmt(value)} 分</b>${badge(row.status)}<small>${date(row.submittedAt)}</small></div>
    <div class="trend-detail-meta"><span>提交 ${esc(row.displayId??row.submissionId??'未记录')}</span>
      <span>${esc(row.submitter??'提交人未记录')}</span>${link}</div>
    <div class="tools trend-point-nav">
      <button data-score-step="-1" ${index<=0?'disabled':''}>上一条</button>
      <small>${index+1} / ${count}</small>
      <button data-score-step="1" ${index>=count-1?'disabled':''}>下一条</button>
    </div>
  </div>`;
}

function handleScoreTrendAction(button){
  if(button.hasAttribute('data-trend-retry')){
    trendRequestedRevision=null;
    trendLoadError=false;
    render();
    return true;
  }
  if(button.hasAttribute('data-trend-csv')&&trendResult){
    const {team,operator,points}=trendResult;
    const rows=points.map(({row,value})=>[date(row.submittedAt),row.displayId??row.submissionId,row.submitter,row.status,value]);
    download(csv(['提交时间（北京时间）','提交 ID','提交人','状态','最近观测官方分'],rows),
      'text/csv;charset=utf-8',team.name+'-'+operator.title+'-提交分数.csv');
    return true;
  }
  const {scorePoint,scoreStep}=button.dataset;
  if(scorePoint===undefined&&scoreStep===undefined)return false;
  const {points,index:current}=trendResult;
  const index=scorePoint===undefined?current+Number(scoreStep):Number(scorePoint);
  if(points[index]){
    trendSubmission=points[index].row.submissionId;
    render();
    const focus=scoreStep===undefined?null:document.querySelector(`[data-score-step="${Number(scoreStep)}"]:not(:disabled)`);
    (focus??document.querySelector(`[data-score-point="${index}"]`))?.focus({preventScroll:true});
  }
  return true;
}


let totalPeers=[];
function teamView(){const selected=data.total.find(t=>t.id===teamId)??data.total.find(t=>t.id===myTeam?.id)??data.total[0];if(!selected)return '<div class="empty">未找到队伍</div>';teamId=selected.id;const peers=[selected,...data.total.filter(t=>compare.has(t.id)&&t.id!==selected.id)].slice(0,5),heads=['算子','难度',...peers.map(t=>({label:t.name+' · 官方分 / 排名',num:true})),{label:'距该榜第一',num:true},'公开点 / 隐藏点'];
 totalPeers=peers;
 const rows=data.operators.map(o=>{const r=o.rows.find(t=>t.id===selected.id);return `<tr><td><button class="link" data-op="${o.id}">${esc(o.title)}</button></td><td>${o.difficulty}</td>${peers.map(t=>{const p=o.rows.find(r=>r.id===t.id);return `<td class="num score">${fmt(p?.score)}<small>${p?'#'+p.rank+' · '+esc(p.status):'未上榜'}</small></td>`}).join('')}<td class="num">${r&&number(r.score)&&number(o.rows[0]?.score)?fmt(o.rows[0].score-r.score):'—'}</td><td>${o.cases.filter(c=>!c.hidden).length} / ${o.cases.filter(c=>c.hidden).length}</td></tr>`});
 lastExport={name:selected.name+'队伍画像',headers:heads.map(h=>h.label??h),rows:data.operators.map(o=>[o.title,o.difficulty,...peers.map(t=>o.rows.find(r=>r.id===t.id)?.score),number(o.rows.find(r=>r.id===selected.id)?.score)?o.rows[0].score-o.rows.find(r=>r.id===selected.id).score:null,`${o.cases.filter(c=>!c.hidden).length}/${o.cases.filter(c=>c.hidden).length}`])};
 return `<div class="card"><div class="card-head"><div><h2>${esc(selected.name)} · 队伍战报</h2><small>总榜 #${selected.rank} · ${fmt(selected.score)} 分 · ${selected.submissionCount??0} 次官方累计提交</small></div></div><div class="filters"><select id="team">${data.total.map(t=>`<option value="${t.id}" ${t.id===teamId?'selected':''}>#${t.rank} ${esc(t.name)}</option>`).join('')}</select><select id="compare"><option value="">添加对比队伍（最多4队）</option>${data.total.filter(t=>t.id!==teamId&&!compare.has(t.id)).map(t=>`<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select><button id="clear-compare" ${peers.length===1?'disabled':''}>清空对比</button></div></div><section class="card total-history" aria-label="官方总分走势"></section>${scoreTrend(selected)}<div class="card"><div class="card-head"><h2>当前算子表现</h2>${buttons()}</div>${caseGapChart(selected)}${table(heads,rows)}<div class="note">优先关注落后较多且难度较高的算子。分差是官方算子分差，尚未换算总榜权重；隐藏点不可观测，不能仅凭公开5点判断优化潜力。总榜累计提交次数与本站采集记录数口径不同。</div></div>`;
}
async function loadArchive(){
  if(archive&&!archive.offline&&(!data?.historyRevision||archive.historyRevision===data.historyRevision))return archive;
  if(!archivePromise){
    archiveError='';
    archivePromise=historySnapshot({
      previous:archive,
      targetRevision:data?.historyRevision,
      onPreview:preview=>{
        if(!archive){
          archive=preview;
          if(['teams','submissions','drops','tbest'].includes(view))render();
        }
      },
    }).then(a=>{
      archive=a;
      archiveError='';
      return a;
    }).catch(error=>{
      archiveError=error.message;
      throw error;
    }).finally(()=>{archivePromise=null});
  }
  return archivePromise;
}

let indexedArchive;
function submissionIndex(){
  const archiveSource=archive?.submissions??null,operators=data?.operators??null;
  if(indexedArchive?.source===archiveSource&&indexedArchive?.operators===operators)return indexedArchive;
  const merged=mergeLiveSubmissions(archiveSource,operators);
  const rows=Object.values(merged),teams=new Map(),statuses=new Set();
  const times=new Map();
  for(const row of rows){
    times.set(row,Date.parse(row.submittedAt??row.firstObservedAt)||0);
    if(row.status)statuses.add(row.status);
    if(!teams.has(row.id))teams.set(row.id,[]);
    teams.get(row.id).push(row);
  }
  rows.sort((a,b)=>times.get(b)-times.get(a));
  indexedArchive={source:archiveSource,operators,merged,rows,teams,statuses:[...statuses].sort()};
  return indexedArchive;
}

function submissionTable(rows,mode,now){
  if(mode==='records'){
    const heads=['提交时间（北京时间）','队伍','算子','提交人','提交 ID','状态',{label:'最近观测官方分',num:true}];
    lastExport={name:'已采集提交记录',headers:heads.map(h=>h.label??h),
      getRows:()=>rows.map(row=>[date(row.submittedAt),row.name,row.operator,row.submitter,row.displayId??row.submissionId,row.status,row.score])};
    return pagination(rows,slice=>table(heads,slice.map(row=>`<tr><td>${date(row.submittedAt)}<small>首次采集 ${date(row.firstObservedAt)}</small></td>
      <td class="name">${teamCell(row)}</td><td>${esc(row.operator)}</td><td>${esc(submissionName(row)||'未记录')}</td>
      <td><button class="link mono" data-submission="${esc(row.submissionId)}" data-operator="${esc(row.operatorId)}">${esc(row.displayId??row.submissionId)}</button></td>
      <td>${badge(row.status)}</td><td class="num score">${fmt(row.score)}</td></tr>`)));
  }
  const personal=mode==='people';
  const groups=submissionCounts(rows,personal,now);
  const official=new Map(data.total.map(team=>[team.id,team.submissionCount]));
  if(countOrder==='today')groups.sort((a,b)=>b.today-a.today);
  if(countOrder==='official'&&!personal)groups.sort((a,b)=>(official.get(b.id)??-1)-(official.get(a.id)??-1));
  const numeric=label=>({label,num:true});
  const heads=['队伍',personal?'提交人':numeric('提交人数'),numeric('已采集提交'),numeric('今日提交'),
    numeric('通过次数'),numeric('涉及算子'),...(personal?[]:[numeric('官方累计提交')]),'最近提交（北京时间）'];
  lastExport={name:personal?'个人提交统计':'队伍提交统计',headers:['队伍 ID',...heads.map(h=>h.label??h)],
    getRows:()=>groups.map(item=>[item.id,item.name,personal?item.person||'未记录':item.members.size,
      item.count,item.today,item.passed,item.operators.size,...(personal?[]:[official.get(item.id)]),date(item.latest)])};
  const result=pagination(groups,slice=>table(heads,slice.map(item=>{
    const target=`data-record-team="${esc(item.id)}"`;
    const detail=personal?`${target} data-record-person="${esc(item.person)}"`:target;
    return `<tr class="${item.id===myTeam?.id?'pinned mine':''}">
      <td class="name"><button class="link" ${target} data-members title="查看队内个人统计">${esc(item.name)}</button></td>
      ${personal?`<td><button class="link" ${detail}>${esc(item.person||'未记录')}</button></td>`
        :`<td class="num"><button class="link" ${target} data-members>${item.members.size} 人</button></td>`}
      <td class="num"><button class="count-link" ${detail} title="查看提交明细">${item.count}</button></td>
      <td class="num">${item.today}</td><td class="num">${item.passed}</td><td class="num">${item.operators.size}</td>
      ${personal?'':`<td class="num">${official.get(item.id)??'—'}</td>`}
      <td>${date(item.latest)}</td></tr>`;
  })));
  const note=personal?'个人按队伍和提交昵称统计，同队同名合并。':'点击队名查看队内成员。官方累计取自总榜，始终显示全赛程次数。';
  return `<div class="count-report"><p>${note} 点击蓝色次数查看明细，今日按北京时间计算。</p>${result}</div>`;
}

function submissionsView(){
  const revision=data.historyRevision??data.revision??data.capturedAt;
  const needSync=!archive||archive.offline||(data.historyRevision&&archive.historyRevision!==data.historyRevision);
  if(needSync&&archiveSyncAttempt!==revision&&!archivePromise){
    archiveSyncAttempt=revision;
    loadArchive().then(value=>{if(view==='submissions'){if(!value.offline&&(!data.historyRevision||value.historyRevision===data.historyRevision))render();else freshness()}}).catch(()=>{if(view==='submissions')render()});
  }
  const {rows:all,statuses,teams}=submissionIndex();
  const now=latestBoardTime();
  const matching=filtered(recordOperator?all.filter(row=>row.operatorId===recordOperator):all,recordStatus);
  const hours=submissionActivity(matching,now);
  const selected=hours.find(hour=>hour.start===activityHour);
  if(!selected)activityHour=null;
  const scoped=selected?selected.rows:matching;
  const rows=scoped.filter(row=>(!activityTeam||row.id===activityTeam)&&
    (recordPerson===null||submissionName(row)===recordPerson));
  const modes=[['records','提交明细'],['teams','队伍统计'],['people','个人统计']];
  const tabs=modes.map(([mode,label])=>`<button data-record-mode="${mode}" aria-pressed="${recordMode===mode}">${label}</button>`).join('');
  const orders=[['count','已采集提交'],['today','今日提交']];
  if(recordMode==='teams')orders.push(['official','官方累计提交']);
  const orderSelect=recordMode==='records'?'':`<label>排序 <select id="count-order">
    ${orders.map(([value,label])=>`<option value="${value}" ${countOrder===value?'selected':''}>${label}</option>`).join('')}
  </select></label>`;
  const filterChips=[];
  if(selected)filterChips.push(`<button data-clear-hour>${hourLabel(activityHour)} 起 1 小时 ×</button>`);
  if(activityTeam)filterChips.push(`<button data-clear-activity-team>队伍 · ${esc(teams.get(activityTeam)?.[0]?.name??activityTeam)} ×</button>`);
  if(recordPerson!==null)filterChips.push(`<button data-clear-person>提交人 · ${esc(recordPerson||'未记录')} ×</button>`);
  const showActivity=recordMode==='records'&&!activityTeam;
  const chart=showActivity?submissionChart(hours,activityHour,selected?selected.rows:hours.flatMap(hour=>hour.rows)):'';
  const operatorFilter=`<select id="record-operator" aria-label="按算子筛选">
    <option value="">全部算子</option>${data.operators.map(operator=>`<option value="${esc(operator.id)}" ${operator.id===recordOperator?'selected':''}>${esc(operator.title)}</option>`).join('')}</select>`;
  const statusFilter=`<select id="record-status" aria-label="按提交状态筛选">
    <option value="">全部状态</option>${statuses.map(value=>`
      <option value="${esc(value)}" ${recordStatus===value?'selected':''}>${esc(value)}</option>`).join('')}</select>`;
  const syncBanner=!archive&&archiveError?`<div class="trend-load-error">历史账本读取失败（${esc(archiveError)}），当前仅展示最新榜单提交 <button data-archive-retry>重试</button></div>`:
    !archive?'<p class="chart-empty" role="status">正在后台同步完整历史账本，当前先展示最新榜单提交…</p>':'';
  return `<div class="card"><div class="card-head"><div><h2>已采集提交记录</h2>
    <small>${all.length.toLocaleString('zh-CN')} 条${archive?.startedAt?' · 自 '+date(archive.startedAt)+' 开始':' · 实时榜单预览'}</small></div>${buttons()}</div>
    ${syncBanner}
    ${filters(operatorFilter+statusFilter)}
    <div class="record-bar">
      <div class="view-switch" role="group" aria-label="提交统计视图">${tabs}</div>
      <div class="record-scope">${filterChips.join('')}${orderSelect}<span>${selected?'所选小时':'全部时段'} · ${rows.length.toLocaleString('zh-CN')} 条提交</span></div>
    </div>
    ${chart}
    ${submissionTable(rows,recordMode,now)}
    <div class="note">已采集提交按筛选范围内的提交 ID 去重，同一提交的评测更新只计一次。CSV 导出全部匹配结果。</div></div>`;
}
let dropHours=24,dropMinimum=5,dropOperator='',dropFailed=false,dropRepeat=false;
let dropRequest='',dropError=false,dropCache;
const expandedDrops=new Set();

function dropsView(){
  const revision=data.historyRevision??data.revision??data.capturedAt;
  if((!archive||archive.offline||data.historyRevision&&archive.historyRevision!==data.historyRevision)&&dropRequest!==revision){
    dropRequest=revision;
    dropError=false;
    loadArchive().then(value=>{
      dropError=Boolean(value.offline);
    }).catch(()=>{dropError=true}).finally(()=>{if(view==='drops')render()});
  }
  const retry='<div class="chart-empty">历史同步失败 <button data-drop-retry>重试</button></div>';
  if(!archive)return dropError?retry:'<p class="empty">正在读取历史提交…</p>';
  const key=JSON.stringify([dropHours,dropMinimum,dropOperator,dropFailed,dropRepeat]);
  if(dropCache?.data!==data||dropCache?.source!==archive.submissions||dropCache?.key!==key){
    const rows=scoreDrops(data,submissionIndex().rows,{hours:dropHours,minimum:dropMinimum,
      operatorId:dropOperator,failMode:dropFailed,repeat:dropRepeat});
    dropCache={data,source:archive.submissions,key,rows};
  }
  const q=query.trim().toLowerCase();
  const matches=row=>[row.name,row.id,row.submitter,row.displayId,row.submissionId].some(v=>String(v??'').toLowerCase().includes(q));
  const rows=dropCache.rows.filter(team=>(!favoriteOnly||team.id===myTeam?.id||favorites.has(team.id))&&
    (!q||matches(team)||team.items.some(item=>matches(item.current)||matches(item.best))));
  const settings=`<select id="drop-hours" aria-label="历史提交范围">${[[6,'近 6 小时'],[24,'近 24 小时'],[72,'近 3 天'],[0,'全部已采集']].map(([v,label])=>`<option value="${v}" ${dropHours===v?'selected':''}>${label}</option>`).join('')}</select>
    <select id="drop-op" aria-label="回落算子"><option value="">全部算子</option>${data.operators.map(op=>`<option value="${esc(op.id)}" ${op.id===dropOperator?'selected':''}>${esc(op.title)}</option>`).join('')}</select>
    <select id="drop-min" aria-label="单题基础分回落下限">${[1,3,5,10,20].map(v=>`<option value="${v}" ${dropMinimum===v?'selected':''}>单题回落 ≥ ${v} 分</option>`).join('')}</select>
    <label><input type="checkbox" id="drop-repeat" ${dropRepeat?'checked':''}> 至少两次高分提交</label>`;
  const link=(row,op)=>`<button class="link mono" data-operator="${esc(op.id)}" data-submission="${esc(row.submissionId)}">${esc(row.displayId??row.submissionId)}</button>`;
  const evidence=item=>{
    const {best,current,op}=item;
    return `<div class="drop-evidence">
      <div><button class="link" data-op="${esc(op.id)}">${esc(op.title)} ×${item.weight}</button>
        <small>${item.count} 次更高分 · ${item.visible?item.slower+'/'+item.visible+' 个可比公开点变慢':'公开点暂无可比耗时'}</small></div>
      ${[best,current].map((row,i)=>`<div><small>${i?'当前提交':'历史高分'} · ${esc(row.status)}</small><b>${fmt(row.score)}</b> ${link(row,op)}
        <small>${esc(row.submitter||'提交人未记录')} · ${date(row.submittedAt)}</small></div>`).join('')}
      <strong>−${fmt(item.difference)}</strong></div>`;
  };
  const heads=['回落排名 · 队伍','总榜名次',{label:'官方总分',num:true},{label:'当前第一奖励',num:true},'回落最多的算子',{label:'加权回落',num:true},'依据'];
  lastExport={name:dropFailed?'失败回落':'藏分观察',headers:['回落排名','队伍','总榜名次','官方总分','当前第一奖励','算子','难度','历史高分','历史 ID','历史提交时间','当前分','当前 ID','当前提交时间','当前状态','加权回落','更高分提交数','变慢公开点','可比公开点'],
    getRows:()=>rows.flatMap(team=>team.items.map(item=>[team.dropRank,team.name,team.rank,team.score,team.award,item.op.title,item.weight,item.best.score,item.best.displayId??item.best.submissionId,date(item.best.submittedAt),item.current.score,item.current.displayId??item.current.submissionId,date(item.current.submittedAt),item.current.status,item.difference,item.count,item.slower,item.visible]))};
  const max=rows[0]?.drop||1;
  return `<section class="card drop-card">
    <div class="card-head"><div class="view-switch"><button data-drop-mode="pass" aria-pressed="${!dropFailed}">通过后回落</button><button data-drop-mode="fail" aria-pressed="${dropFailed}">失败回落</button></div>
      <div class="tools"><a href="#overview">返回总榜</a>${buttons()}</div></div>
    <div class="drop-context"><b>${rows.length} 支队伍</b> · 按各算子历史高分与最新分的加权差额合计降序。分差可来自调试、基准变化或测量波动，无法据此认定藏分。</div>
    <details class="drop-rules"><summary>计分规则与判定依据</summary>
      <p>每题取最新提交，基础分乘难度系数 1、2、3，单题第一另加 10、20、30 分。官方总分包含奖励，观察榜只统计基础分变化乘难度。</p>
      <p>在选定时段内，每题取当前提交之前已采集的最高 Pass 分，与当前不同提交 ID 比较。基础分降幅达到所选门槛才计入。勾选两次高分后，每题至少要有两个不同的历史提交达到门槛。</p>
      <p>各题高分可能来自不同时刻。历史分采用该提交最近一次观测值，隐藏点和历史基准变化会影响比较。总分与分榜加权结果暂时不一致时会标注。<a href="https://e.huawei.com/cn/talent/news/#/details?consultationId=5762" target="_blank" rel="noopener">华为评分说明 ↗</a></p></details>
    ${dropError?retry:''}${filters(settings)}
    ${pagination(rows,slice=>table(heads,slice.map(team=>{
      const item=team.items[0],expanded=expandedDrops.has(team.id);
      return `<tr class="${team.id===myTeam?.id?'pinned mine':''}"><td class="name"><span class="drop-rank">#${team.dropRank}</span> ${teamCell(team)}</td><td>#${team.rank}</td>
        <td class="num">${fmt(team.score)}${team.inSync?'':'<small>分榜合计有差异</small>'}</td><td class="num">+${team.award}</td>
        <td>${esc(item.op.title)}<small>${fmt(item.best.score)} → ${fmt(item.current.score)} · ×${item.weight}</small></td>
        <td class="num score">${fmt(team.drop)}<div class="drop-track"><i style="width:${100*team.drop/max}%"></i></div></td>
        <td><button data-drop-detail="${esc(team.id)}" aria-expanded="${expanded}">${expanded?'收起':team.items.length+' 题明细'}</button></td></tr>
        ${expanded?`<tr class="drop-expanded"><td colspan="7">${team.items.map(evidence).join('')}</td></tr>`:''}`;
    })))}
    <div class="note">点击队名查看真实总分曲线。加权回落为历史差额，不能直接加到当前分数上预测名次。</div>
  </section>`;
}

function tbestView(){
  const revision=data.historyRevision??data.revision??data.capturedAt;
  if(archive&&(archive.offline||(data.historyRevision&&archive.historyRevision!==data.historyRevision))&&archiveSyncAttempt!==revision&&!archivePromise){
    archiveSyncAttempt=revision;
    loadArchive().then(result=>{if(view==='tbest'){if(!result.offline&&(!data.historyRevision||result.historyRevision===data.historyRevision))render();else freshness()}}).catch(()=>{});
  }
  if(!archive){
    if(archiveSyncAttempt!==revision&&!archivePromise){
      archiveSyncAttempt=revision;
      loadArchive().then(()=>{if(view==='tbest')render()}).catch(()=>{if(view==='tbest')render()});
    }
    return archiveError?`<div class="chart-empty">TBest 历史读取失败（${esc(archiveError)}） <button data-archive-retry>重试</button></div>`:'<div class="empty">正在读取 TBest 变化…</div>';
  }
  const operator=op(),visible=operator.cases.filter(point=>!point.hidden&&!point.unavailable);
  const point=visible.find(entry=>entry.id===caseId)??visible[0];
  const events=point?archive.events.map((event,index)=>({event,index,timestamp:Date.parse(event.at),value:event.after}))
    .filter(({event,timestamp,value})=>event.operatorId===operator.id&&event.caseId===point.id&&number(timestamp)&&valid(value))
    .sort((a,b)=>a.timestamp-b.timestamp):[];
  const last=events.at(-1),end=Date.parse(operator.capturedAt);
  const series=last&&end>last.timestamp&&last.value===point.tbest?[...events,{value:last.value,timestamp:end}]:events;
  const chart=timeChart(series,{
    escape:esc,format:value=>value===0?'0 μs':time(value),step:true,label:'官方 TBest 变化',
    marker:({event,index,timestamp,value})=>{
      if(!event)return '';
      const label=esc(date(timestamp)+' · '+time(value)+' · '+event.kind);
      return `<button class="plot-dot ${event.kind==='回退'?'other':'passed'}" data-event="${index}"
        aria-label="${label}" title="${label}"></button>`;
    },
  });
  lastExport={name:operator.title+'TBest变化',headers:['采集时间 UTC','公开点','之前 μs','之后 μs','变化','匹配队伍'],
    rows:events.map(({event})=>[event.at,event.index,event.before,event.after,event.kind,event.holders.map(holder=>holder.name).join('、')])};
  return `<div class="card time-series-card">
    <div class="card-head"><div><h2>TBest 变化</h2><small>按实际采集时间绘制 · 点击点查看归属线索</small></div>
      <select id="operator" aria-label="选择算子">${options()}</select>
      <select id="tbest-case" aria-label="选择公开点" ${point?'':'disabled'}>${visible.map(entry=>`<option value="${esc(entry.id)}" ${entry.id===point?.id?'selected':''}>公开点 ${entry.index}</option>`).join('')}</select>
      ${buttons()}
    </div>
    ${point?trendMetrics([['当前 TBest',time(point.tbest)],['已记录提升',events.filter(({event})=>event.kind==='提升').length],
      ['已记录回退',events.filter(({event})=>event.kind==='回退').length]])+chart:'<p class="chart-empty">该算子暂无公开点</p>'}
    ${events.length?pagination([...events].reverse(),slice=>table(['采集时间','变化','TBest','归属线索（耗时匹配）'],
      slice.map(({event,index})=>`<tr><td><button class="link" data-event="${index}">${date(event.at)}</button></td><td>${esc(event.kind)}</td>
      <td>${time(event.before)} → <b class="best">${time(event.after)}</b></td>
      <td class="name">${esc(event.holders.map(holder=>holder.name).join('、')||'未匹配到归属')}</td></tr>`))):''}
    <div class="note">耗时匹配提供归属线索，官方基准回退原因以赛方为准。</div>
  </div>`;
}

function replaceSiblings(current,replacement){
  const before=[],after=[];
  for(let node=replacement.previousSibling;node;node=node.previousSibling)before.unshift(node);
  for(let node=replacement.nextSibling;node;node=node.nextSibling)after.push(node);
  while(current.previousSibling)current.previousSibling.remove();
  while(current.nextSibling)current.nextSibling.remove();
  current.before(...before);
  current.after(...after);
}

function render(){
  if(!data)return;
  const nextView=location.hash.slice(1).split('?')[0]||'overview';
  const content=$('#content');
  const openExport=nextView===view&&content.querySelector('.export-menu[open]');
  const search=nextView===view&&document.activeElement===content.querySelector('#search')?document.activeElement:null;
  const sameView=nextView===view;
  const focusId=sameView&&['rank-goal-input','rank-period','rank-filter'].includes(document.activeElement?.id)?document.activeElement.id:'';
  const goalDraft=focusId==='rank-goal-input'?document.activeElement.value:null;
  view=nextView;
  document.querySelectorAll('#nav a').forEach(a=>a.classList.toggle('active',a.hash==='#'+(view==='operator'?'operators':view==='drops'?'overview':view)));
  metrics();
  syncMyTeam();
  lastExport=null;
  const stats=view==='stats'?statistics(data,{myTeam,fmt,esc,date,teamCell,table,pagination,render,resetPage:()=>page=0}):null;
  const markup=stats?stats.html:view==='drops'?dropsView():view==='operators'?operatorCards():view==='operator'?operatorView():view==='teams'?teamView():view==='submissions'?submissionsView():view==='tbest'?tbestView():overview();
  if(search){
    const draft=document.createElement('template');
    draft.innerHTML=markup;
    const replacement=draft.content.querySelector('#search');
    if(replacement){
      // Keep the focused node mounted so selection and IME state survive snapshot updates.
      replaceSiblings(search,replacement);
      let current=search.parentElement,updated=replacement.parentElement;
      while(current!==content&&updated.parentElement){
        replaceSiblings(current,updated);
        current=current.parentElement;
        updated=updated.parentElement;
      }
      // Top-level siblings can include dashboard cards outside the ranking card.
      if(current!==content)replaceSiblings(current,updated);
    }else content.innerHTML=markup;
  }else content.innerHTML=markup;
  cleanCharts();
  stats?.mount?.({
    compare:(a,b)=>{teamId=a;compare=new Set([b]);navigate('teams')},
    openOperator:id=>{opId=id;navigate('operator')},
  });
  const trendRoot=content.querySelector('.total-history');
  if(trendRoot)mountTotalTrend(trendRoot,{
    peers:totalPeers,target:targetRanks.total??10,at:Date.parse(data.boardTimes?.total??data.capturedAt),
    endpoint:cloudEndpoint,esc,date,fmt,download,
  });
  if(openExport){
    const menu=content.querySelector('.export-menu');
    if(menu)menu.open=true;
  }
  if(focusId){
    const control=document.getElementById(focusId);
    if(control&&goalDraft!==null)control.value=goalDraft;
    control?.focus({preventScroll:true});
  }
  freshness();
}
function navigate(to){page=0;query='';status='';caseId='';location.hash=to;if(view===to){render();window.scrollTo(0,0)}}
let refreshTimer;
function scheduleRefresh(){
  clearTimeout(refreshTimer);
  refreshTimer=setTimeout(()=>{if(!document.hidden)refresh();else scheduleRefresh()},pollIntervalMs());
}
async function refresh(){
  if(busy)return;
  busy=true;
  clearTimeout(refreshTimer);
  $('#refresh').disabled=true;
  try{
    const next=await latestSnapshot(data,{publishedAt,onPreview:preview=>{
      if(!data){data=preview;render()}
    }});
    const boardTimesChanged=!data||JSON.stringify(next.boardTimes)!==JSON.stringify(data.boardTimes);
    const errorsChanged=JSON.stringify(next.collection?.errors??[])!==JSON.stringify(data?.collection?.errors??[]);
    const historyChanged=next.historyRevision!==data?.historyRevision;
    const changed=!data||next.revision!==data.revision||historyChanged||next.capturedAt!==data.capturedAt||boardTimesChanged||errorsChanged;
    const wasCached=data?.connection==='cached';
    data=next;
    if(historyChanged||archive?.offline){
      trendRequestedRevision=null;
      dropRequest='';
      archiveSyncAttempt='';
    }
    if(changed||wasCached||archive?.offline){
      if(!next.historyRevision&&changed)archive=null;
      render();
      if(changed||wasCached&&next.connection==='backup'){
        const store=()=>{if(next===data)cacheBoard(next)};
        if(globalThis.requestIdleCallback)requestIdleCallback(store,{timeout:2000});
        else setTimeout(store,100);
      }
    }else freshness();
  }catch(error){
    if(!data){
      $('#freshness').textContent='同步失败';
      if(!$('.preview'))$('#content').innerHTML='<div class="empty">读取榜单失败，请点击刷新重试。</div>';
    }
    $('#notice').textContent='更新失败 · '+error.message;
    $('#notice').classList.add('warning');
  }finally{
    busy=false;
    $('#refresh').disabled=false;
    scheduleRefresh();
  }
}

function download(content,type,filename){const url=URL.createObjectURL(new Blob([content],{type})),a=document.createElement('a');a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),10000)}
async function image(target,copy=false){const {toBlob}=await import('./lib/html-to-image.mjs');const buttons=target.querySelectorAll('button');try{const blob=await toBlob(target,{pixelRatio:1.5,backgroundColor:getComputedStyle(document.documentElement).getPropertyValue('--panel').trim(),filter:n=>!n.matches?.('.tools,.filters,.pager')});if(!blob)throw Error('生成失败');if(copy&&navigator.clipboard?.write&&globalThis.ClipboardItem){await navigator.clipboard.write([new ClipboardItem({'image/png':blob})]);alert('图片已复制')}else download(blob,'image/png','ICT-'+view+'.png')}catch(e){alert('图片导出失败：'+e.message)}}

function handleChartAction(button){
  if(button.hasAttribute('data-archive-retry')){
    archiveSyncAttempt='';
    archiveError='';
    render();
    return true;
  }
  if(button.hasAttribute('data-drop-retry')){
    dropRequest='';
    render();
    return true;
  }
  if(button.dataset.dropMode){
    dropFailed=button.dataset.dropMode==='fail';
    page=0;
    expandedDrops.clear();
    render();
    return true;
  }
  if(button.dataset.dropDetail){
    const id=button.dataset.dropDetail;
    if(expandedDrops.has(id))expandedDrops.delete(id);else expandedDrops.add(id);
    render();
    return true;
  }
  if(button.dataset.recordMode||button.dataset.recordTeam||button.hasAttribute('data-clear-person')){
    if(button.dataset.recordMode){
      recordMode=button.dataset.recordMode;
      if(recordMode!=='records')recordPerson=null;
      if(recordMode==='teams')activityTeam='';
    }else if(button.dataset.recordTeam){
      activityTeam=button.dataset.recordTeam;
      recordPerson=button.dataset.recordPerson??null;
      recordMode=button.hasAttribute('data-members')?'people':'records';
    }else recordPerson=null;
    if(recordMode==='people'&&countOrder==='official')countOrder='count';
    page=0;
    render();
    if(!button.dataset.recordMode)$('.record-bar')?.scrollIntoView({block:'nearest'});
    return true;
  }
  if(button.dataset.point){
    caseId=caseId===button.dataset.point?'':button.dataset.point;
    page=0;
    render();
    return true;
  }
  if(button.dataset.scope){
    scope=scope===button.dataset.scope?'all':button.dataset.scope;
    page=0;
    render();
    return true;
  }
  if(button.hasAttribute('data-reset')){
    scope='all';query='';favoriteOnly=false;rankFilter='all';page=0;
    render();
    return true;
  }
  if(button.dataset.layout){
    expandedScores=button.dataset.layout==='score';
    save('expanded-scores',expandedScores);
    render();
    return true;
  }
  if(button.hasAttribute('data-toggle-charts')){
    showCharts=!showCharts;
    render();
    return true;
  }
  if(button.hasAttribute('data-open-rival-picker')){
    openRankPicker('rivals');
    return true;
  }
  if(button.dataset.rivalId){
    if(toggleRankRival(button.dataset.rivalId))render();
    else $('#notice').textContent='最多固定 6 支对手，可先移除一支。';
    return true;
  }
  if(button.hasAttribute('data-rank-retry')){
    const board=view==='overview'?'total':op().id;
    const at=board==='total'?data.boardTimes?.total??data.capturedAt:op().capturedAt;
    baselineCache.delete(JSON.stringify([board,at,rankPeriod]));
    render();
    return true;
  }
  const {activityHour:hour,activityTeam:team,gapOperator,gapCase}=button.dataset;
  if(button.hasAttribute('data-jump-ranking')){
    $('#overall-ranking').scrollIntoView({block:'start'});
    return true;
  }
  if(button.hasAttribute('data-open-team-picker')){
    $('#my-team').click();
    return true;
  }
  if(gapOperator){
    opId=gapOperator;
    pendingCase=gapCase;
    navigate('operator');
    return true;
  }
  const clearHour=button.hasAttribute('data-clear-hour');
  const clearTeam=button.hasAttribute('data-clear-activity-team');
  if(hour===undefined&&!team&&!clearHour&&!clearTeam)return false;
  if(hour!==undefined)activityHour=activityHour===Number(hour)?null:Number(hour);
  if(clearHour)activityHour=null;
  if(team||clearTeam)recordPerson=null;
  if(team)activityTeam=activityTeam===team?'':team;
  if(clearTeam)activityTeam='';
  page=0;
  render();
  if(hour!==undefined)document.querySelector(`[data-activity-hour="${Number(hour)}"]`)?.focus({preventScroll:true});
  return true;
}

document.addEventListener('click',event=>{
  for(const menu of document.querySelectorAll('.export-menu[open]')){
    if(!menu.contains(event.target)||event.target.closest('button'))menu.open=false;
  }
});
document.addEventListener('click',async e=>{const b=e.target.closest('button,[data-op],circle');if(!b)return;if(handleScoreTrendAction(b)||handleChartAction(b))return;if(b.dataset.star){favorites.has(b.dataset.star)?favorites.delete(b.dataset.star):favorites.add(b.dataset.star);save('favorites',[...favorites]);render()}else if(b.dataset.team){teamId=b.dataset.team;compare.delete(teamId);navigate('teams')}else if(b.dataset.op){opId=b.dataset.op;navigate('operator')}else if(b.dataset.page){movePage(page+Number(b.dataset.page),b)}else if(b.hasAttribute('data-export')&&lastExport)download(csv(lastExport.headers,lastExport.getRows?.()??lastExport.rows),'text/csv;charset=utf-8',lastExport.name+'.csv');else if(b.hasAttribute('data-image')||b.hasAttribute('data-copy-image'))image(b.closest('.card'),b.hasAttribute('data-copy-image'));else if(b.dataset.event){const event=archive.events[Number(b.dataset.event)];$('#detail-content').innerHTML=`<h2>${esc(event.operator)} · 公开点 ${event.index}</h2><p>${date(event.at)} · ${time(event.before)} → ${time(event.after)}</p><p>${esc(event.holders.map(h=>h.name+' · 提交 '+h.submissionId).join('；')||'未采集到匹配归属')}</p><p class="subtext">${esc(event.attribution)}</p>`;$('#detail').showModal()}else if(b.dataset.submission){const o=data.operators.find(o=>o.id===b.dataset.operator),row=o.rows.find(r=>r.submissionId===b.dataset.submission)??(await loadArchive()).submissions[Object.keys(archive.submissions).find(k=>k.startsWith(o.id+':')&&k.endsWith(':'+b.dataset.submission))];if(!row)return;$('#detail-content').innerHTML=`<h2>${esc(row.name)} · ${esc(o.title)}</h2><p>${esc(row.displayId??row.submissionId)} · ${esc(row.submitter)} · ${date(row.submittedAt)} · 官方分 ${fmt(row.score)}</p>${table(['测试点','状态','公开耗时','当前参考'],o.cases.map(c=>`<tr><td>点 ${c.index}</td><td>${esc(row.statuses?.[c.index-1]??(c.hidden?'Hidden':'未公开'))}</td><td>${c.hidden?'隐藏':time(row.times?.[c.index-1])}</td><td>${c.hidden?'隐藏':time(c.tbest)}</td></tr>`))}<a href="https://cannjudge.cn/public/ictcompetition/${encodeURIComponent(o.name)}/submission/${encodeURIComponent(row.submissionId)}" target="_blank" rel="noopener">官方提交详情 ↗</a>`;$('#detail').showModal()}});
function movePage(index,control){
  const fromBottom=control.closest('.pager')!==document.querySelector('.pager');
  page=index;
  render();
  if(fromBottom)document.querySelector('.pager')?.scrollIntoView({block:'start'});
}

function applySearch(input){
  clearTimeout(searchTimer);
  query=input.value;
  page=0;
  searchTimer=setTimeout(()=>{if(input.isConnected&&input!==composingSearch)render()},120);
}

document.addEventListener('compositionstart',e=>{
  if(e.target.id==='search'){
    composingSearch=e.target;
    clearTimeout(searchTimer);
  }else if(e.target===pickerSearch)pickerComposing=true;
});
document.addEventListener('compositionend',e=>{
  if(e.target.id==='search'){
    composingSearch=null;
    applySearch(e.target);
  }else if(e.target===pickerSearch){
    pickerComposing=false;
    renderTeamPicker();
  }
});
document.addEventListener('input',e=>{
  if(e.isComposing)return;
  if(e.target.id==='search'&&e.target!==composingSearch)applySearch(e.target);
  else if(e.target===pickerSearch&&!pickerComposing)renderTeamPicker();
});

function openRankPicker(mode){
  if(!data)return;
  pickerMode=mode;
  pickerSearch.value='';
  pickerComposing=false;
  $('#team-picker-title').textContent=mode==='rivals'?'固定对手':'我的队伍';
  $('#clear-my-team').hidden=mode==='rivals'||!myTeam;
  renderTeamPicker();
  teamPicker.showModal();
  pickerSearch.focus();
}

function toggleRankRival(id){
  if(savedRivals.includes(id))savedRivals=savedRivals.filter(team=>team!==id);
  else if(id!==myTeam?.id&&savedRivals.length<6)savedRivals=[...savedRivals,id];
  else return false;
  save('rank-rivals',savedRivals);
  return true;
}

$('#my-team').addEventListener('click',()=>openRankPicker('mine'));
teamPicker.addEventListener('click',e=>{
  const action=e.target.closest('button');
  if(action?.id==='close-team-picker')teamPicker.close();
  else if(action?.id==='clear-my-team')selectMyTeam(null);
  else if(action?.dataset.pickTeam){
    const team=availableTeams().find(entry=>entry.id===action.dataset.pickTeam);
    if(team&&pickerMode==='rivals'){
      if(toggleRankRival(team.id)){renderTeamPicker();render()}
      else $('#team-picker-count').textContent='最多固定 6 支对手，可先移除一支';
    }else if(team)selectMyTeam(team);
  }
});
document.addEventListener('toggle',event=>{
  const panel=event.target;
  if(!panel.isConnected||!panel.dataset?.rankPanel)return;
  if(panel.open)openRankPanels.add(panel.dataset.rankPanel);
  else openRankPanels.delete(panel.dataset.rankPanel);
},true);

document.addEventListener('submit',event=>{
  if(event.target.id!=='rank-goal')return;
  event.preventDefault();
  const input=$('#rank-goal-input'),rank=input.valueAsNumber;
  if(!input.checkValidity()||!Number.isInteger(rank))return;
  targetRanks[event.target.dataset.board]=rank;
  save('rank-goals',targetRanks);
  input.blur();
  render();
});

document.addEventListener('change',event=>{
  const {id,value,checked}=event.target;
  if(id==='drop-hours')dropHours=Number(value);
  else if(id==='drop-min')dropMinimum=Number(value);
  else if(id==='drop-op')dropOperator=value;
  else if(id==='drop-repeat')dropRepeat=checked;
  else return;
  page=0;
  expandedDrops.clear();
  render();
});

document.addEventListener('change',e=>{if(!e.target.closest('#content'))return;const id=e.target.id,v=e.target.value;if(e.target.matches('[data-page-size]')){pageSize=Number(v);save('page-size',pageSize);page=0;render();return}if(e.target.matches('[data-page-index]')){movePage(Number(v),e.target);return}page=0;if(id==='only-favorite')favoriteOnly=e.target.checked;else if(id==='operator'){opId=v;caseId='';status=''}else if(id==='rank-period'||id==='rank-filter'){if(id==='rank-period'){rankPeriod=v;save('rank-period',v)}else rankFilter=v;render();return}else if(id==='count-order')countOrder=v;else if(id==='record-operator')recordOperator=v;else if(id==='record-status')recordStatus=v;else if(id==='status')status=v;else if(id==='case-rank'||id==='tbest-case')caseId=v;else if(id==='team'){teamId=v;compare.delete(v)}else if(id==='trend-operator'||id==='trend-period'||id==='trend-passed'){if(id==='trend-operator')trendOperator=v;else if(id==='trend-period')trendPeriod=v;else trendPassed=e.target.checked;trendSubmission='';render();document.getElementById(id)?.focus({preventScroll:true});return}else if(id==='compare'){if(v&&compare.size<4)compare.add(v)}else return;render()});
document.addEventListener('click',e=>{if(e.target.id==='clear-compare'){compare.clear();render()}});$('#close-detail').onclick=()=>$('#detail').close();$('#theme').onclick=()=>{const t=document.documentElement.dataset.theme==='dark'?'light':'dark';document.documentElement.dataset.theme=t;save('theme',t);if(view==='teams'||view==='tbest'||view==='stats')render()};$('#refresh').onclick=refresh;window.addEventListener('hashchange',()=>{
  clearTimeout(searchTimer);
  composingSearch=null;
  page=0;
  query='';
  status='';
  caseId=pendingCase;
  pendingCase='';
  render();
  window.scrollTo(0,0);
});document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh()});
const publishedAt=document.querySelector('meta[name="snapshot-time"]')?.content;
const initial=await Promise.race([readBoard(),new Promise(resolve=>setTimeout(resolve,350))]);
if(initial&&!data&&!(Date.parse(initial.boardTimes?.total??initial.capturedAt)<Date.parse(publishedAt))){data=initial;render()}
await refresh();


