const E=require('./last-challenge-engine.js'), assert=require('node:assert/strict');
const start=Date.parse('2026-12-31T12:00:00Z'), h={started_at:new Date(start).toISOString()};
for(let s=1;s<=7;s++){let visited=Array.from({length:7},(_,i)=>E.station(s,i+1));assert.equal(new Set(visited).size,7);visited.forEach((x,i)=>assert.equal(E.visit(s,x),i+1));}
assert.equal(E.station(7,2),1);
assert.equal(E.phase(h,start-1).status,'countdown');
assert.equal(E.phase(h,start).round,1);
assert.equal(E.phase(h,start+419999).round,1);
assert.equal(E.phase(h,start+420000).round,2);
assert.equal(E.phase(h,start+2940000).status,'finished');
const teams=[{id:'a',start_station:7},{id:'b',start_station:2}];
const scores=[{team_id:'a',station:7,elapsed_ms:216000},{team_id:'b',station:2,elapsed_ms:420000}];
let ranked=E.rank(teams,scores,E.phase(h,start+840000));
assert.equal(ranked[0].id,'a');assert.equal(ranked[0].rows[6].won,true);assert.equal(ranked[0].rows[0].ms,420000);
assert.equal(ranked[1].won,0);assert.equal(ranked[1].total,840000);
assert.equal(E.rank(teams,scores,E.phase(h,start+2940000))[0].total,216000+6*420000);
console.log('PASS: wrap, 7-min boundaries, 49-min heat, CAP, leaderboard');
