import {number} from './model.mjs';
import {HOUR_MS} from './race-insights.mjs';

export function scorePoints(submissions, teamId, operatorId, {period = 'all', passed = false, now = Date.now()} = {}) {
  const cutoff = period === 'day' ? now - 24 * HOUR_MS :
    period === 'week' ? now - 168 * HOUR_MS : -Infinity;
  return submissions.flatMap(row => {
    if (row.id !== teamId || row.operatorId !== operatorId || !number(row.score)) return [];
    if (passed && !/^pass$/i.test(row.status ?? '')) return [];
    const timestamp = Date.parse(row.submittedAt);
    if (!number(timestamp) || timestamp < cutoff || timestamp > now) return [];
    return [{row, timestamp, value:row.score}];
  }).sort((a,b) => a.timestamp - b.timestamp ||
    String(a.row.submissionId).localeCompare(String(b.row.submissionId)));
}

export function chartAxes(points) {
  const start = points[0].timestamp;
  const end = points.at(-1).timestamp;
  const values = points.map(point => point.value);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const padding = high === low ? Math.max(Math.abs(high) * 0.08, 0.001) : (high - low) * 0.12;
  const floor = low >= 0 ? Math.max(0, low - padding) : low - padding;
  const ceiling = high + padding;
  return {
    start,end,floor,ceiling,
    x:timestamp => end === start ? 0.5 : (timestamp - start) / (end - start),
    y:value => (ceiling - value) / (ceiling - floor),
  };
}
