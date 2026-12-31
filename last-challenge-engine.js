/* Pure race math; server owns the clock and score writes. */
(function(g){
'use strict';
const ROUND=420000,TOTAL=7*ROUND,LETTERS='HUBMIND';
const station=(start,round)=>1+((start+round-2)%7);
const visit=(start,s)=>1+((s-start+7)%7);
function phase(heat,now){
 if(heat.cancelled_at)return {status:'cancelled',round:0,remaining:0,passed:0};
 if(!heat.started_at)return {status:'ready',round:0,remaining:ROUND,passed:0};
 const el=now-Date.parse(heat.started_at);
 if(el<0)return {status:'countdown',round:0,remaining:-el,passed:0};
 if(el>=TOTAL)return {status:'finished',round:0,remaining:0,passed:7};
 const passed=Math.floor(el/ROUND);
 return {status:'running',round:passed+1,remaining:ROUND-(el%ROUND),passed};
}
function rank(teams,scores,p){
 return teams.map(t=>{
  const rows=Array.from({length:7},(_,i)=>{
   const s=i+1,r=visit(t.start_station,s),record=scores.find(x=>x.team_id===t.id&&x.station===s);
   const ms=record?Number(record.elapsed_ms):r<=p.passed?ROUND:null;
   return {station:s,round:r,ms,letter:LETTERS[i],won:ms!==null&&ms<ROUND};
  });
  const won=rows.filter(x=>x.won).length, total=rows.reduce((a,x)=>a+(x.ms??0),0);
  return {...t,rows,won,total,recorded:rows.filter(x=>x.ms!==null).length};
 }).sort((a,b)=>b.won-a.won||a.total-b.total||a.start_station-b.start_station);
}
function fmt(ms,tenths=false){const n=Math.max(0,Math.floor(ms/1000));return String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0')+(tenths?'.'+Math.floor(ms%1000/100):'');}
const api={ROUND,TOTAL,LETTERS,station,visit,phase,rank,fmt};
if(typeof module!=='undefined')module.exports=api;
g.LastChallengeEngine=api;
})(typeof window==='undefined'?globalThis:window);
