import {chartAxes} from './score-trend.mjs?v=20261216-sync';

const shortDate = new Intl.DateTimeFormat('zh-CN',{
  timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
});

function lineImage(points, axes, step) {
  const canvas = document.createElement('canvas');
  canvas.width = 960;
  canvas.height = 260;
  const ctx = canvas.getContext('2d');
  const colors = getComputedStyle(document.documentElement);
  ctx.lineWidth = 2;
  ctx.strokeStyle = colors.getPropertyValue('--line').trim();
  for (let index = 0; index < 5; index++) {
    const y = index * (canvas.height - 2) / 4 + 1;
    ctx.beginPath();
    ctx.moveTo(0,y);
    ctx.lineTo(canvas.width,y);
    ctx.stroke();
  }
  ctx.strokeStyle = colors.getPropertyValue('--blue').trim();
  ctx.lineWidth = 3;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  let previousY;
  points.forEach((point,index) => {
    const x = axes.x(point.timestamp) * canvas.width;
    const y = axes.y(point.value) * canvas.height;
    if (!index) ctx.moveTo(x,y);
    else {
      if (step) ctx.lineTo(x,previousY);
      ctx.lineTo(x,y);
    }
    previousY = y;
  });
  ctx.stroke();
  return canvas.toDataURL();
}

export function timeChart(points, {escape, format, label, marker, step = false}) {
  if (!points.length) return '<p class="chart-empty">当前范围内暂无可绘制的记录</p>';
  const axes = chartAxes(points);
  const ticks = Array.from({length:5},(_,index) => format(axes.ceiling - (axes.ceiling - axes.floor) * index / 4));
  const times = axes.start === axes.end ? [axes.start] :
    [axes.start, (axes.start + axes.end) / 2, axes.end];
  return `<div class="time-chart" role="group" aria-label="${escape(label)}">
    <div class="time-chart-scale" aria-hidden="true">${ticks.map(tick=>`<span>${escape(tick)}</span>`).join('')}</div>
    <div class="time-chart-line">
      <img src="${lineImage(points,axes,step)}" alt="" draggable="false">
      ${points.map((point,index)=>`<span class="time-marker" style="--x:${(100*axes.x(point.timestamp)).toFixed(4)}%;--y:${(100*axes.y(point.value)).toFixed(4)}%">${marker(point,index)}</span>`).join('')}
    </div>
    <div class="time-chart-dates" aria-hidden="true">${times.map(at=>`<span>${shortDate.format(at)}</span>`).join('')}</div>
  </div>`;
}
