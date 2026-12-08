import {latestSnapshot,historySnapshot} from './lib/live-source.mjs?v=20261208-supabase';
import {pageWindow,pageSizes} from './lib/pagination.mjs';
import {number,valid,publicRows,csv} from './lib/model.mjs';
const $=s=>document.querySelector(s),esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),fmt=x=>number(x)?x.toFixed(2):'—',time=x=>valid(x)?x>=1000?(x/1000).toFixed(2)+' ms':x.toFixed(2)+' μs':'未公开',date=x=>x?new Date(x).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'未记录';
const saved=(key,fallback)=>{try{return JSON.parse(localStorage.getItem('ict-monitor:'+key))??fallback}catch{return fallback}},save=(k,v)=>{try{localStorage.setItem('ict-monitor:'+k,JSON.stringify(v))}catch{}};
let data,archive,archivePromise,busy=false,view='overview',opId='',query='',status='',favoriteOnly=false,page=0,caseId='',teamId='',compare=new Set(),lastExport=null;let pageSize=Number(saved('page-size',50));const favorites=new Set(saved('favorites',[]));document.documentElement.dataset.theme=saved('theme','light');

let myTeam=saved('my-team',null);
let searchTimer, composingSearch=null, pickerComposing=false;
const teamOrder=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'});
const teamPicker=$('#team-picker');
const pickerSearch=$('#team-picker-search');

function availableTeams(){
  const candidates=new Map(data.total.map(team=>[team.id,team]));
  for(const operator of data.operators){
    for(const team of operator.rows)if(!candidates.has(team.id))candidates.set(team.id,{...team,rank:null});
  }
  return [...candidates.values()].sort((a,b)=>teamOrder.compare(a.name??'',b.name??'')||(a.rank??0)-(b.rank??0));
}

function renderTeamPicker(){
  const text=pickerSearch.value.trim().toLocaleLowerCase();
  const teams=availableTeams().filter(team=>[team.name,team.id].some(value=>String(value??'').toLocaleLowerCase().includes(text)));
  const list=$('#team-picker-results');
  list.innerHTML=teams.length?teams.map(team=>`<li><button type="button" data-pick-team="${esc(team.id)}" aria-pressed="${team.id===myTeam?.id}"><span>${esc(team.name)}</span><small>${team.id===myTeam?.id?'已设为我的队伍':team.rank?'#'+esc(team.rank):''}</small></button></li>`).join(''):'<li class="picker-empty">没有匹配的队伍</li>';
  $('#team-picker-count').textContent=teams.length+' 支队伍';
}

function syncMyTeam(){
  const button=$('#my-team');
  button.disabled=!data;
  if(data&&myTeam){
    const name=data.total.find(team=>team.id===myTeam.id)?.name;
    if(name&&name!==myTeam.name){myTeam={...myTeam,name};save('my-team',myTeam)}
  }
  button.querySelector('span').textContent=myTeam?.name||'设定队伍';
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
const buttons=()=>'<div class="tools"><button data-export>下载 CSV</button><button data-image>下载图片</button><button data-copy-image>复制图片</button></div>';
function filtered(rows){const q=query.trim().toLowerCase();return rows.filter(r=>(!q||[r.name,r.submitter,r.displayId,r.submissionId].some(x=>String(x??'').toLowerCase().includes(q)))&&(!favoriteOnly||r.id===myTeam?.id||favorites.has(r.id))&&(!status||r.status===status));}
function table(headers,rows){const labels=headers.map(h=>h.label??h);const labeled=rows.map(row=>{let i=0;return row.replace(/<td(\s[^>]*)?>/g,(tag,attrs='')=>'<td'+attrs+' data-label="'+esc(labels[i++]??'')+'">')});return '<div class="table-wrap"><table><thead><tr>'+headers.map(h=>'<th class="'+(h.num?'num':'')+'">'+esc(h.label??h)+'</th>').join('')+'</tr></thead><tbody>'+ (labeled.join('')||'<tr><td colspan="'+headers.length+'" class="empty">暂无匹配记录</td></tr>')+'</tbody></table></div>';}
function pagination(rows,render){const window=pageWindow(rows.length,pageSize,page);page=window.page;const controls=position=>'<div class="pager"><span>'+rows.length+' 条 · '+(rows.length?window.start+1:0)+'–'+window.end+'</span><div class="tools"><label>每页 <select data-page-size aria-label="每页条数（'+position+'）">'+pageSizes.map(n=>'<option value="'+n+'" '+(n===window.size?'selected':'')+'>'+(n===0?'全部展示':n+' 条')+'</option>').join('')+'</select></label><button data-page="-1" '+(page===0?'disabled':'')+'>上一页</button><label>第 <select data-page-index aria-label="选择页码（'+position+'）">'+Array.from({length:window.pages},(_,i)=>'<option value="'+i+'" '+(i===page?'selected':'')+'>'+(i+1)+'</option>').join('')+'</select> / '+window.pages+' 页</label><button data-page="1" '+(page+1>=window.pages?'disabled':'')+'>下一页</button></div></div>';return controls('顶部')+render(rows.slice(window.start,window.end))+controls('底部');}
function filters(extra=''){return `<div class="filters"><input id="search" type="search" aria-label="搜索榜单" placeholder="队名、提交人或提交 ID" value="${esc(query)}"><label><input id="only-favorite" type="checkbox" ${favoriteOnly?'checked':''}> 仅关注队伍</label>${extra}<span class="scroll-note">★ 关注队伍会额外展示在榜首上方，保留原排名</span></div>`;}
function metrics(){const publicCount=data.operators.reduce((n,o)=>n+o.cases.filter(c=>!c.hidden&&!c.unavailable).length,0),all=data.operators.reduce((n,o)=>n+o.cases.length,0);$('#metrics').innerHTML=[['参赛队伍',data.total.length,'官方总榜覆盖队伍'],['比赛算子',data.operators.length,'每个算子独立排名'],['公开 / 隐藏测试点',publicCount+' / '+(all-publicCount),'隐藏点不参与耗时推算'],['当前总榜第一',fmt(data.total[0]?.score),data.total[0]?.name??'暂无']].map(([a,b,c])=>`<div class="metric"><span>${a}</span><strong>${b}</strong><small>${esc(c)}</small></div>`).join('');}
function freshness(){if(!data)return;const age=Math.max(0,Math.floor((Date.now()-Date.parse(data.capturedAt))/60000));$('#freshness').textContent='快照 '+date(data.capturedAt)+' · '+age+' 分钟前';$('#notice').textContent=(age>15?'数据已超过15分钟未更新。':'')+(data.connection==='backup'?'实时通道未连接，当前保留有效快照。':data.collection?.provider==='github'?'正在使用备用采集通道（目标每分钟，任务排队时可能延迟）。':data.collection?.provider==='supabase'?'Supabase 云端每分钟采集。':'Cloudflare 云端每分钟采集。')+'总榜使用官方难度加权成绩；算子榜展示官方算子分。公开5点耗时不代表全部隐藏点表现。各分榜依次采集，存在采集时间差。';$('#notice').classList.toggle('warning',age>15);}
function overview(){const rows=filtered(data.total),heads=['排名','队伍',{label:'官方总分',num:true},...data.operators.map(o=>({label:o.title,num:true})),{label:'通过 / 尝试',num:true},{label:'提交次数',num:true}],row=(r,pin='',missing=false)=>`<tr class="${pin?'pinned '+pin:''}"><td>${rankCell(r.rank,pin)}</td><td class="name">${teamCell(r)}</td><td class="num score">${missing?'未上榜':fmt(r.score)}</td>${data.operators.map(o=>{const t=o.rows.find(t=>t.id===r.id);return `<td class="num"><button class="link" data-op="${o.id}" title="查看 ${esc(o.title)}">${fmt(t?.score)}</button><small>${t?'#'+t.rank:'未上榜'}</small></td>`}).join('')}<td class="num">${missing?'—':(r.passCount??0)+' / '+(r.attemptCount??0)}</td><td class="num">${missing?'—':r.submissionCount??0}</td></tr>`;
 lastExport={name:'总排名',headers:heads.map(h=>h.label??h),rows:rows.map(r=>[r.rank,r.name,r.score,...data.operators.map(o=>o.rows.find(t=>t.id===r.id)?.score),`${r.passCount}/${r.attemptCount}`,r.submissionCount])};
 return `<div class="card"><div class="card-head"><div><h2>十算子总榜</h2><div class="subtext">总分直接采用官方总榜，不把单算子原始分直接相加。点击队名查看完整算子画像。</div></div>${buttons()}</div>${filters()}${pagination(rows,slice=>table(heads,[...pinnedRows(data.total,rows,row),...slice.map(r=>row(r))]))}<div class="note">“—”表示该分榜未出现此队伍，不能推断为零分。总榜与分榜记录可能来自不同时间或官方聚合策略。</div></div>`;}
function operatorView(){const o=op(),visible=o.cases.filter(c=>!c.hidden&&!c.unavailable),hidden=o.cases.length-visible.length,rows=caseId?publicRows(o,caseId):o.rows,matched=filtered(rows),heads=['排名','队伍',{label:'官方算子分',num:true},'状态',...visible.map(c=>({label:'公开点 '+c.index,num:true})),'提交 ID / 时间'];
 const row=(r,pin='',missing=false)=>`<tr class="${pin?'pinned '+pin:''}"><td>${rankCell(r.publicRank??r.rank,pin)}</td><td class="name">${teamCell(r)}<small>${missing?'':esc(r.submitter??'提交人未记录')}</small></td><td class="num score">${fmt(r.score)}</td><td>${missing?(caseId&&o.rows.some(team=>team.id===r.id)?'本点暂无有效耗时':'未上榜'):badge(r.status)}</td>${visible.map(c=>`<td class="num ${valid(r.times?.[c.index-1])&&Math.abs(r.times[c.index-1]-c.tbest)<1e-8?'best':''}">${missing?'—':time(r.times?.[c.index-1])}</td>`).join('')}<td class="mono">${r.submissionId?`<button class="link" data-submission="${esc(r.submissionId)}" data-operator="${esc(o.id)}">${esc(r.displayId??r.submissionId)}</button><small>${date(r.submittedAt)}</small>`:'—'}</td></tr>`;
 lastExport={name:o.title+'分榜',headers:heads.map(h=>h.label??h),rows:matched.map(r=>[r.publicRank??r.rank,r.name,r.score,r.status,...visible.map(c=>r.times[c.index-1]),r.displayId??r.submissionId,r.submittedAt])};lastExport.headers.push('提交时间');
 return `<div class="card"><div class="card-head"><div><h2>${esc(o.title)}</h2><span class="subtext">难度 ${o.difficulty} · 公开 ${visible.length} 点 / 隐藏 ${hidden} 点 · 分榜采集 ${date(o.capturedAt)}</span></div><select id="operator">${options()}</select>${buttons()}</div>${filters(`<select id="case-rank"><option value="">官方排名</option>${visible.map(c=>`<option value="${c.id}" ${caseId===c.id?'selected':''}>公开点 ${c.index} 耗时排行</option>`).join('')}</select><select id="status"><option value="">全部状态</option>${[...new Set(o.rows.map(r=>r.status).filter(Boolean))].map(s=>`<option value="${esc(s)}" ${s===status?'selected':''}>${esc(s)}</option>`).join('')}</select>`)}<div class="note">${caseId?'当前按所选公开点耗时升序排序，仅含该点公开有效的记录；不是官方总排名。':'官方排名包含隐藏点影响；公开点仅展示可见耗时。'} ${hidden} 个隐藏点统一显示为隐藏，不补零、不推测。</div>${table(['参考','公开点',...visible.map(c=>({label:'点 '+c.index,num:true}))],[`<tr><td>TBest</td><td>当前官方参考</td>${visible.map(c=>`<td class="num best">${time(c.tbest)}<small>${esc(o.rows.filter(r=>valid(r.times[c.index-1])&&Math.abs(r.times[c.index-1]-c.tbest)<1e-8).map(r=>r.name).join('、')||'当前榜未匹配到归属')}</small></td>`).join('')}</tr>`])}${pagination(matched,slice=>table(heads,[...pinnedRows(rows,matched,row),...slice.map(r=>row(r))]))}</div>`;
}
function operatorCards(){return `<div class="card-head"><div><h2>10 个独立战场</h2><p class="subtext">点击算子进入完整榜单与公开 case 对比。</p></div></div><div class="operator-grid">${data.operators.map((o,i)=>`<button class="card op" data-op="${o.id}"><small>OPERATOR ${String(i+1).padStart(2,'0')} · 难度 ${o.difficulty}</small><h3>${esc(o.title)}</h3><span class="subtext">${o.rows.length} 支队伍 · ${o.cases.filter(c=>!c.hidden).length} / ${o.cases.length} 个点公开</span><strong>${fmt(o.rows[0]?.score)} <small>领先分数</small></strong><div class="bar"><i style="width:${o.cases.filter(c=>!c.hidden).length/o.cases.length*100}%"></i></div><span class="subtext">${esc(o.rows[0]?.name??'暂无领先队伍')} →</span></button>`).join('')}</div>`;}
function teamView(){const selected=data.total.find(t=>t.id===teamId)??data.total.find(t=>t.id===myTeam?.id)??data.total[0];if(!selected)return '<div class="empty">未找到队伍</div>';teamId=selected.id;const peers=[selected,...data.total.filter(t=>compare.has(t.id)&&t.id!==selected.id)].slice(0,5),heads=['算子','难度',...peers.map(t=>({label:t.name+' · 官方分 / 排名',num:true})),{label:'距该榜第一',num:true},'公开点 / 隐藏点'];
 const rows=data.operators.map(o=>{const r=o.rows.find(t=>t.id===selected.id);return `<tr><td><button class="link" data-op="${o.id}">${esc(o.title)}</button></td><td>${o.difficulty}</td>${peers.map(t=>{const p=o.rows.find(r=>r.id===t.id);return `<td class="num score">${fmt(p?.score)}<small>${p?'#'+p.rank+' · '+esc(p.status):'未上榜'}</small></td>`}).join('')}<td class="num">${r&&number(r.score)&&number(o.rows[0]?.score)?fmt(o.rows[0].score-r.score):'—'}</td><td>${o.cases.filter(c=>!c.hidden).length} / ${o.cases.filter(c=>c.hidden).length}</td></tr>`});
 lastExport={name:selected.name+'队伍画像',headers:heads.map(h=>h.label??h),rows:data.operators.map(o=>[o.title,o.difficulty,...peers.map(t=>o.rows.find(r=>r.id===t.id)?.score),number(o.rows.find(r=>r.id===selected.id)?.score)?o.rows[0].score-o.rows.find(r=>r.id===selected.id).score:null,`${o.cases.filter(c=>!c.hidden).length}/${o.cases.filter(c=>c.hidden).length}`])};
 return `<div class="card"><div class="card-head"><div><h2>${esc(selected.name)} · 队伍战报</h2><small>总榜 #${selected.rank} · ${fmt(selected.score)} 分 · ${selected.submissionCount??0} 次官方累计提交</small></div>${buttons()}</div><div class="filters"><select id="team">${data.total.map(t=>`<option value="${t.id}" ${t.id===teamId?'selected':''}>#${t.rank} ${esc(t.name)}</option>`).join('')}</select><select id="compare"><option value="">添加对比队伍（最多4队）</option>${data.total.filter(t=>t.id!==teamId&&!compare.has(t.id)).map(t=>`<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select><button id="clear-compare">清空对比</button></div>${table(heads,rows)}<div class="note">优先关注落后较多且难度较高的算子。分差是官方算子分差，尚未换算总榜权重；隐藏点不可观测，不能仅凭公开5点判断优化潜力。总榜累计提交次数与本站采集记录数口径不同。</div></div>`;
}
async function loadArchive(){if(archive&&(!data?.historyRevision||archive.historyRevision===data.historyRevision))return archive;if(!archivePromise)archivePromise=historySnapshot({previous:archive}).then(a=>archive=a).finally(()=>archivePromise=null);return archivePromise;}
function submissionsView(){if(archive&&data.historyRevision&&archive.historyRevision!==data.historyRevision&&!archivePromise)loadArchive().then(a=>{if(view==='submissions'&&a.historyRevision===data.historyRevision)render()}).catch(()=>{});if(!archive){loadArchive().then(()=>{if(view==='submissions')render()}).catch(e=>$('#notice').textContent=e.message);return '<div class="empty">正在读取历史账本；总榜与分榜仍可切换。</div>'}const all=Object.values(archive.submissions),rows=filtered(all.filter(r=>!opId||r.operatorId===opId)).sort((a,b)=>Date.parse(b.submittedAt??b.firstObservedAt)-Date.parse(a.submittedAt??a.firstObservedAt)),heads=['提交时间（北京时间）','队伍','算子','提交人','提交 ID','状态',{label:'最近观测官方分',num:true}];lastExport={name:'已采集提交记录',headers:heads.map(h=>h.label??h),rows:rows.map(r=>[date(r.submittedAt),r.name,r.operator,r.submitter,r.displayId??r.submissionId,r.status,r.score])};return `<div class="card"><div class="card-head"><div><h2>已采集提交记录</h2><small>${all.length} 份 · 自 ${date(archive.startedAt)} 开始 · 同队同算子同提交 ID 合并评测更新</small></div>${buttons()}</div>${filters(`<select id="record-operator"><option value="">全部算子</option>${data.operators.map(o=>`<option value="${o.id}" ${o.id===opId?'selected':''}>${esc(o.title)}</option>`).join('')}</select>`)}${pagination(rows,slice=>table(heads,slice.map(r=>`<tr><td>${date(r.submittedAt)}<small>首次采集 ${date(r.firstObservedAt)}</small></td><td class="name">${teamCell(r)}</td><td>${esc(r.operator)}</td><td>${esc(r.submitter)}</td><td><button class="link mono" data-submission="${r.submissionId}" data-operator="${r.operatorId}">${esc(r.displayId??r.submissionId)}</button></td><td>${badge(r.status)}</td><td class="num score">${fmt(r.score)}</td></tr>`)))}<div class="note">这是本站实际捕获的提交，无法从当前榜单反查未捕获的历史提交；不会把官方累计提交次数冒充本站记录数。</div></div>`;}
function tbestView(){if(archive&&data.historyRevision&&archive.historyRevision!==data.historyRevision&&!archivePromise)loadArchive().then(a=>{if(view==='tbest'&&a.historyRevision===data.historyRevision)render()}).catch(()=>{});if(!archive){loadArchive().then(()=>{if(view==='tbest')render()}).catch(e=>$('#notice').textContent=e.message);return '<div class="empty">正在读取 TBest 变化…</div>'}const o=op(),visible=o.cases.filter(c=>!c.hidden),c=visible.find(c=>c.id===caseId)??visible[0];if(!c)return '<div class="empty">此算子尚无公开点</div>';const events=archive.events.filter(e=>e.operatorId===o.id&&e.caseId===c.id),values=events.map(e=>e.after),max=Math.max(...values,1),min=Math.min(...values,0),x=i=>30+i/Math.max(1,events.length-1)*940,y=v=>180-(v-min)/(max-min||1)*150,points=events.map((e,i)=>`${x(i)},${y(e.after)}`).join(' ');lastExport={name:o.title+'TBest变化',headers:['采集时间UTC','公开点','之前us','之后us','类型','匹配队伍（非官方证明）'],rows:events.map(e=>[e.at,e.index,e.before,e.after,e.kind,e.holders.map(r=>r.name).join('、')])};return `<div class="card"><div class="card-head"><div><h2>TBest 变化与线索</h2><small>只追踪公开点；图上点击采集点查看当时匹配队伍。</small></div><select id="operator">${options()}</select><select id="tbest-case">${visible.map(v=>`<option value="${v.id}" ${c.id===v.id?'selected':''}>公开点 ${v.index}</option>`).join('')}</select>${buttons()}</div><div class="plot"><svg viewBox="0 0 1000 220" role="img" aria-label="公开点TBest随采集时间变化"><path d="M30 20V185H980" fill="none" stroke="var(--line)"/><polyline points="${points}" fill="none" stroke="var(--blue)" stroke-width="3"/>${events.map((e,i)=>`<circle data-event="${archive.events.indexOf(e)}" tabindex="0" role="button" aria-label="${esc(date(e.at)+' '+time(e.after))}" cx="${x(i)}" cy="${y(e.after)}" r="5" fill="var(--blue)"><title>${esc(date(e.at)+' · '+time(e.after)+' · '+e.holders.map(h=>h.name).join('、'))}</title></circle>`).join('')}<text x="30" y="210" class="spark-label">${date(events[0]?.at)}</text><text x="980" y="210" text-anchor="end" class="spark-label">${date(events.at(-1)?.at)}</text></svg></div>${pagination([...events].reverse(),slice=>table(['采集时间','变化','TBest','归属线索（耗时匹配）'],slice.map(e=>`<tr><td>${date(e.at)}</td><td>${e.kind}</td><td>${time(e.before)} → <b class="best">${time(e.after)}</b></td><td class="name">${esc(e.holders.map(h=>h.name).join('、')||'当时榜单未匹配到归属')}</td></tr>`)))}<div class="note">TBest 回退如实记录。耗时匹配只能提供线索，不证明官方归属、违规或清除原因，也不会据此擅自清除历史成绩。</div></div>`;}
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
  const search=nextView===view&&document.activeElement===content.querySelector('#search')?document.activeElement:null;
  view=nextView;
  document.querySelectorAll('#nav a').forEach(a=>a.classList.toggle('active',a.hash==='#'+view));
  metrics();
  syncMyTeam();
  lastExport=null;
  const markup=view==='operators'?operatorCards():view==='operator'?operatorView():view==='teams'?teamView():view==='submissions'?submissionsView():view==='tbest'?tbestView():overview();
  if(search){
    const draft=document.createElement('template');
    draft.innerHTML=markup;
    const replacement=draft.content.querySelector('#search');
    if(replacement){
      // Keep the focused node mounted so selection and IME state survive snapshot updates.
      replaceSiblings(search,replacement);
      replaceSiblings(search.parentElement,replacement.parentElement);
    }else content.innerHTML=markup;
  }else content.innerHTML=markup;
  freshness();
}
function navigate(to){page=0;query='';status='';caseId='';location.hash=to;if(view===to)render()}
async function refresh(){if(busy)return;busy=true;$('#refresh').disabled=true;try{const next=await latestSnapshot(data);if(!data||next.capturedAt!==data.capturedAt||next.revision!==data.revision){data=next;if(!next.historyRevision)archive=null;render()}else{data=next;freshness()}}catch(e){$('#notice').textContent='更新失败，保留当前已读数据。'+e.message;$('#notice').classList.add('warning')}finally{busy=false;$('#refresh').disabled=false}}

function download(content,type,filename){const url=URL.createObjectURL(new Blob([content],{type})),a=document.createElement('a');a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),10000)}
async function image(target,copy=false){const {toBlob}=await import('./lib/html-to-image.mjs');const buttons=target.querySelectorAll('button');try{const blob=await toBlob(target,{pixelRatio:1.5,backgroundColor:getComputedStyle(document.documentElement).getPropertyValue('--panel').trim(),filter:n=>!n.matches?.('.tools,.filters,.pager')});if(!blob)throw Error('生成失败');if(copy&&navigator.clipboard?.write&&globalThis.ClipboardItem){await navigator.clipboard.write([new ClipboardItem({'image/png':blob})]);alert('图片已复制')}else download(blob,'image/png','ICT-'+view+'.png')}catch(e){alert('图片导出失败：'+e.message)}}
document.addEventListener('click',async e=>{const b=e.target.closest('button,[data-op],circle');if(!b)return;if(b.dataset.star){favorites.has(b.dataset.star)?favorites.delete(b.dataset.star):favorites.add(b.dataset.star);save('favorites',[...favorites]);render()}else if(b.dataset.team){teamId=b.dataset.team;navigate('teams')}else if(b.dataset.op){opId=b.dataset.op;navigate('operator')}else if(b.dataset.page){page+=Number(b.dataset.page);render()}else if(b.hasAttribute('data-export')&&lastExport)download(csv(lastExport.headers,lastExport.rows),'text/csv;charset=utf-8',lastExport.name+'.csv');else if(b.hasAttribute('data-image')||b.hasAttribute('data-copy-image'))image(b.closest('.card'),b.hasAttribute('data-copy-image'));else if(b.dataset.event){const event=archive.events[Number(b.dataset.event)];$('#detail-content').innerHTML=`<h2>${esc(event.operator)} · 公开点 ${event.index}</h2><p>${date(event.at)} · ${time(event.before)} → ${time(event.after)}</p><p>${esc(event.holders.map(h=>h.name+' · 提交 '+h.submissionId).join('；')||'未采集到匹配归属')}</p><p class="subtext">${esc(event.attribution)}</p>`;$('#detail').showModal()}else if(b.dataset.submission){const o=data.operators.find(o=>o.id===b.dataset.operator),row=o.rows.find(r=>r.submissionId===b.dataset.submission)??(await loadArchive()).submissions[Object.keys(archive.submissions).find(k=>k.startsWith(o.id+':')&&k.endsWith(':'+b.dataset.submission))];if(!row)return;$('#detail-content').innerHTML=`<h2>${esc(row.name)} · ${esc(o.title)}</h2><p>${esc(row.displayId??row.submissionId)} · ${esc(row.submitter)} · ${date(row.submittedAt)} · 官方分 ${fmt(row.score)}</p>${table(['测试点','状态','公开耗时','当前参考'],o.cases.map(c=>`<tr><td>点 ${c.index}</td><td>${esc(row.statuses[c.index-1])}</td><td>${c.hidden?'隐藏':time(row.times[c.index-1])}</td><td>${c.hidden?'隐藏':time(c.tbest)}</td></tr>`))}<a href="https://cannjudge.cn/public/ictcompetition/${encodeURIComponent(o.name)}/submission/${encodeURIComponent(row.submissionId)}" target="_blank" rel="noopener">官方提交详情 ↗</a>`;$('#detail').showModal()}});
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

$('#my-team').addEventListener('click',()=>{
  if(!data)return;
  pickerSearch.value='';
  pickerComposing=false;
  $('#clear-my-team').hidden=!myTeam;
  renderTeamPicker();
  teamPicker.showModal();
  pickerSearch.focus();
});
teamPicker.addEventListener('click',e=>{
  const action=e.target.closest('button');
  if(action?.id==='close-team-picker')teamPicker.close();
  else if(action?.id==='clear-my-team')selectMyTeam(null);
  else if(action?.dataset.pickTeam){
    const team=availableTeams().find(entry=>entry.id===action.dataset.pickTeam);
    if(team)selectMyTeam(team);
  }
});
document.addEventListener('change',e=>{if(!e.target.closest('#content'))return;const id=e.target.id,v=e.target.value;if(e.target.matches('[data-page-size]')){pageSize=Number(v);save('page-size',pageSize);page=0;render();return}if(e.target.matches('[data-page-index]')){page=Number(v);render();return}page=0;if(id==='only-favorite')favoriteOnly=e.target.checked;else if(id==='operator'){opId=v;caseId='';status=''}else if(id==='record-operator')opId=v;else if(id==='status')status=v;else if(id==='case-rank'||id==='tbest-case')caseId=v;else if(id==='team')teamId=v;else if(id==='compare'){if(v&&compare.size<4)compare.add(v)}else return;render()});
document.addEventListener('keydown',e=>{if(e.target.matches('circle[data-event]')&&(e.key==='Enter'||e.key===' ')){e.preventDefault();e.target.dispatchEvent(new MouseEvent('click',{bubbles:true}))}});
document.addEventListener('click',e=>{if(e.target.id==='clear-compare'){compare.clear();render()}});$('#close-detail').onclick=()=>$('#detail').close();$('#theme').onclick=()=>{const t=document.documentElement.dataset.theme==='dark'?'light':'dark';document.documentElement.dataset.theme=t;save('theme',t)};$('#refresh').onclick=refresh;window.addEventListener('hashchange',()=>{
  clearTimeout(searchTimer);
  composingSearch=null;
  page=0;
  query='';
  status='';
  caseId='';
  render();
});setInterval(()=>{if(!document.hidden)refresh()},60000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh()});await refresh();


