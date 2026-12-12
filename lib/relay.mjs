export function needsRelay({now=Date.now(),deadline=Date.parse('2027-03-04T16:05:00Z')}={}){
  // Keep checking even after recovery. A schedule alone may not run in time.
  return now<deadline;
}
