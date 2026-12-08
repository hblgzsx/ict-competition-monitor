export function needsRelay({mainHealthy=false,now=Date.now(),deadline=Date.parse('2027-03-04T16:05:00Z')}={}){return !mainHealthy&&now<deadline}
