import {readFile,writeFile} from 'node:fs/promises';
import {supabaseEndpoint} from '../lib/supabase-config.mjs';

// Show the last published leaders before the browser has loaded any modules or API data.
const [template,css,raw]=await Promise.all(['index.html','style.css','data/latest.json']
  .map(path=>readFile(path,'utf8')));
const {total,boardTimes,capturedAt}=JSON.parse(raw);
const time=new Date(boardTimes?.total??capturedAt).toLocaleString('zh-CN',{
  timeZone:'Asia/Shanghai',hourCycle:'h23',
});
const escape=value=>String(value??'—').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const rows=total.slice(0,10).map(team=>`<li>
  <b class="position">${escape(team.rank)}</b><span>${escape(team.name)}</span>
  <strong>${Number.isFinite(team.score)?team.score.toFixed(2):'—'}</strong>
</li>`).join('');
const preview=`<section class="card preview">
  <div class="card-head"><h2>总榜前十</h2><small>备份快照 · ${time} 北京时间</small></div>
  <ol>${rows}</ol>
</section>`;

// Let the browser request the module graph together instead of in successive network trips.
const entry=template.match(/<script type="module" src="([^"]+)"/)[1];
const modules=new Set([entry]);
for(const path of modules){
  const file=new URL(path,'https://local/');
  const source=await readFile(file.pathname.slice(1),'utf8');
  for(const match of source.matchAll(/^import .* from '(.+?)';/gm)){
    const dependency=new URL(match[1],file);
    modules.add(dependency.pathname.slice(1)+dependency.search);
  }
}
const hints=[...modules].map(url=>`<link rel="modulepreload" href="${url}">`).join('\n');
const origin=new URL(supabaseEndpoint).origin;
const head=`<meta name="snapshot-time" content="${new Date(boardTimes?.total??capturedAt).toISOString()}">
  <link rel="preconnect" href="${origin}" crossorigin>
  ${hints}
  <style>${css}</style>`;
const page=template
  .replace(/<link rel="stylesheet"[^>]*>\s*<link rel="modulepreload"[^>]*>/,()=>head)
  .replace('<div class="skeleton" aria-label="正在加载榜单"></div>',()=>preview);
if(!page.includes(preview)||!page.includes(head))throw Error('首页预览模板已变化');
await writeFile(process.argv[2]??'_site/index.html',page);
