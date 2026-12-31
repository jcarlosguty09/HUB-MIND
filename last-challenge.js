/* Last Challenge · Dec 31 2026. Isolated from existing Competitions. */
(function(){
'use strict';
const E=window.LastChallengeEngine;
const WODS={
 crossfit:[
 ['600 m Row c/u (×4 simult.)','31 Devil Press (×2) Syn'],
 ['120 m Team Sled Push (×4 juntos)'],
 ['600 m SkiErg c/u (×4)','62 D-ball Pass total (×2 AC, sin Syn)'],
 ['31 Worm Squats (×4)','31 Worm Shoulder to Overhead (×4)','Principiantes: 1 ronda · Intermedios/avanzados: 2'],
 ['31 Cal Bike c/u (×4 simult.)','62 Sandbag Squats total (×2 Syn)'],
 ['240 m Heavy Farmer Carry (×2) Syn','62 KB Swings (×2) Syn'],
 ['62 Synchro Box Jump Overs (×2)','31 Wall Balls (×2) Syn']
 ],
 hyrox:[
 ['600 m Row c/u (×4 simult.)','62 DB Push Press (×2) Syn'],
 ['120 m Team Sled Push (×4 juntos)'],
 ['600 m SkiErg c/u (×4)','62 DB Lunges (×2) Syn'],
 ['62 Wall Balls (×2) Syn','31 Box Jumps (×2) Syn'],
 ['31 Cal Bike c/u (×4 simult.)','62 Sandbag Squats total (×2 Syn)'],
 ['240 m Heavy Farmer Carry (×2) Syn','62 KB Swings (×2) Syn'],
 ['31 Burpees Over the Worm (×4 Syn)','62 Worm Sit-ups (×4) · tocar el Worm']
 ]};
const COLORS=['#48baff','#fb547b','#34d7b0','#b18aff','#f2ce58','#f79048','#a6d96a'];
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const rpc=(name,args={})=>sbReq('POST','rpc/lc_'+name,args);
const btn=(label,act,cls='',extra='')=>'<button type="button" class="lc-btn '+cls+'" data-lc="'+act+'" '+extra+'>'+esc(label)+'</button>';
const opt=(val,label,selected=false)=>'<option value="'+esc(val)+'"'+(selected?' selected':'')+'>'+esc(label)+'</option>';
let audio=null,soundOn=false,soundKey='';
let root,model,heats=[],heatId,staff=false,mode='captain',poll,clock,epoch=0,syncAt=0,offset=0,lastKey='',busy=false,editing=null,requesting=false,err='',lastFetch=0;
const now=()=>performance.now()+offset;
const fresh=()=>performance.now()-syncAt<6500;
const visible=()=>root?.isConnected&&root.getClientRects().length>0;
const q=s=>root.querySelector(s);
function stop(){epoch++;clearInterval(poll);clearInterval(clock);poll=clock=null;requesting=false;root?.classList.remove('lc-full');document.body.classList.remove('lc-arena-open');}
function unlockSound(){
 try{const A=window.AudioContext||window.webkitAudioContext;if(!A)return;audio=audio||new A();audio.resume().catch(()=>{});soundOn=true;const p=model?E.phase(model.heat,now()):null;soundKey=p?model.heat.id+':'+p.status+':'+p.round:'';}catch(_){}
}
function bell(p){
 const key=model.heat.id+':'+p.status+':'+p.round;
 if(!soundOn||!audio||mode!=='arena'||!fresh()){soundKey=key;return;}
 if(key===soundKey)return;soundKey=key;
 if(p.status!=='running'&&p.status!=='finished')return;
 try{for(let i=0;i<(p.status==='finished'?3:2);i++){const osc=audio.createOscillator(),gain=audio.createGain(),at=audio.currentTime+i*.24;osc.frequency.value=p.status==='finished'?660:880;gain.gain.setValueAtTime(.15,at);gain.gain.exponentialRampToValueAtTime(.001,at+.2);osc.connect(gain);gain.connect(audio.destination);osc.start(at);osc.stop(at+.21);}}catch(_){}
}
function setError(msg){err=msg||'';const e=root?.querySelector('[data-lc-error]');if(e)e.textContent=err;}
function letters(row){
 return '<div class="lc-letters">'+row.rows.map(x=>'<span class="'+(x.won?'won':x.ms===E.ROUND?'cap':'')+'" title="'+esc(x.ms===null?'Pendiente':x.won?E.fmt(x.ms,true):'CAP 7:00')+'">'+x.letter+'</span>').join('')+'</div>';
}
function roster(t){return t.members?.map(esc).join(' · ')||'';}
function teamLabel(t){return '<span class="lc-team" style="--team:'+COLORS[t.start_station-1]+'"><i></i>'+esc(t.name)+'</span>';}
function clockInfo(p){return p.status==='countdown'?'PREPÁRATE':p.status==='running'?'RONDA '+p.round+' / 7':p.status==='finished'?'FINALIZADO':p.status==='cancelled'?'CANCELADO':'LISTOS';}
function heatLabel(h){return (h.practice?'PRUEBA · ':'')+h.name+' · '+h.discipline.toUpperCase();}
function choose(list){
 return list.find(h=>h.mine&&h.started_at&&!h.cancelled_at&&Date.parse(h.started_at)+E.TOTAL>Date.now())||list.find(h=>h.mine&&!h.cancelled_at)||list.find(h=>h.started_at&&!h.cancelled_at&&Date.parse(h.started_at)+E.TOTAL>Date.now())||list.find(h=>!h.cancelled_at)||list[0];
}
async function loadList(){
 const g=epoch,x=await rpc('list');if(g!==epoch)return;
 staff=x.staff;heats=x.heats||[];
 if(!heats.some(h=>h.id===heatId))heatId=choose(heats)?.id||null;
 if(!heatId){model=null;draw();return;}
 await snapshot(true);
}
async function snapshot(force=false){
 if(!heatId||requesting)return;
 const id=heatId,g=epoch,t0=performance.now();
 requesting=true;
 try{
  const x=await rpc('snapshot',{p_heat_id:id});const t1=performance.now();
  if(g!==epoch||heatId!==id||(busy&&!force))return;
  offset=Date.parse(x.server_now)-(t0+t1)/2;syncAt=t1;lastFetch=t1;
  model=x;staff=x.staff;
  const h=heats.find(z=>z.id===id);if(h)Object.assign(h,x.heat);
  if(err==='Sin conexión con el reloj. Reintentando…')setError('');
  renderIfChanged(force);
 }finally{if(g===epoch)requesting=false;}
}
function failed(e){if(e?.code==='PGRST202'||e?.code==='42883')setError('Falta instalar la migración Last Challenge en Supabase. El portal anterior sigue disponible.');else setError(e?.message||'Sin conexión con el reloj. Reintentando…');}
function renderIfChanged(force=false){
 if(!model)return;
 const p=E.phase(model.heat,now());
 const key=JSON.stringify([model.heat,model.teams,model.scores,p.status,p.round,mode]);
 if((force||key!==lastKey)&&!editing){lastKey=key;draw();}
}
function floor(mode,p,rows){
 const topLeft=mode==='crossfit'?4:7,topRight=mode==='crossfit'?7:4;
 const cells=[[topLeft,'northwest'],[topRight,'northeast'],[5,'west'],[3,'center'],[1,'east'],[6,'lane6'],[2,'lane2']];
 return '<div class="lc-floor"><div class="lc-column">COLUMNA</div><div class="lc-void"></div>'+cells.map(([n,pos])=>{
  const occupant=rows.find(t=>E.station(t.start_station,p.round||1)===n&&p.status!=='finished'&&p.status!=='cancelled');
  const row=occupant?.rows[n-1];const status=row?.won?'DONE · '+E.fmt(row.ms,true):row?.ms===E.ROUND?'CAP':p.status==='running'?(occupant?'WORK':'LIBRE'):'';
  return '<article class="lc-station '+pos+' '+(row?.won?'completed':'')+'" style="--station:'+COLORS[n-1]+'"><header><div class="lc-station-number">'+n+'</div><b>'+E.LETTERS[n-1]+'</b>'+(occupant?teamLabel(occupant):'')+'</header><div class="lc-moves">'+WODS[mode][n-1].map(m=>'<div>'+esc(m)+'</div>').join('')+'</div><small>'+esc(status)+'</small></article>';
 }).join('')+'<div class="lc-screen-label">PANTALLAS · SUR</div></div>';
}
function leaderboard(rows,p){
 return '<div class="lc-board"><h3>'+(p.status==='finished'?'RESULTADOS FINALES':'LEADERBOARD EN VIVO')+'</h3>'+(!rows.length?'<p>Sin equipos.</p>':rows.map((t,i)=>'<div class="lc-rank"><strong>'+String(1+rows.findIndex(x=>x.won===t.won&&x.total===t.total)).padStart(2,'0')+'</strong>'+teamLabel(t)+letters(t)+'<b>'+t.won+'/7</b><b class="lc-total">'+E.fmt(t.total,true)+'</b></div>').join(''))+'<small>Primero letras obtenidas, después menor tiempo. CAP = 7:00. Pendientes no suman hasta cerrar su ronda.</small></div>';
}
function captain(t,p){
 if(!t)return '<div class="lc-card"><h3>Captain Mode</h3><p>El coach debe asignarte como capitán de un equipo de cuatro. Si ya te asignaron, selecciona tu heat.</p></div>';
 const n=E.station(t.start_station,p.round||1),r=t.rows[n-1];
 if(p.status==='finished'||p.status==='cancelled')return '<div class="lc-card"><h2>'+esc(t.name)+'</h2>'+letters(t)+'<h2>'+t.won+'/7 · '+E.fmt(t.total,true)+'</h2></div>';
 return '<div class="lc-captain">'+teamLabel(t)+'<div class="lc-caption">'+esc(roster(t))+'</div>'+letters(t)+'<div class="lc-current"><span>ESTACIÓN '+n+'</span><b>'+E.LETTERS[n-1]+'</b><div class="lc-moves">'+WODS[model.heat.discipline][n-1].map(m=>'<div>'+esc(m)+'</div>').join('')+'</div></div>'+
 (r.won?'<div class="lc-confirm">✓ ESTACIÓN COMPLETADA <strong>'+E.fmt(r.ms,true)+'</strong><small>Usa el tiempo restante para descansar y preparar el cambio. No invadas otra estación.</small></div>':r.ms===E.ROUND?'<div class="lc-confirm cap">CAP · 7:00</div>':p.status==='running'?btn('TERMINÉ ESTACIÓN '+n,'finish','lc-finish','data-team="'+t.id+'" data-round="'+p.round+'" data-station="'+n+'" '+(!fresh()||busy?'disabled':'')):'<div class="lc-caption">Esperando el inicio del heat.</div>')+
 '<div class="lc-next">Siguiente: ESTACIÓN '+(n===7?1:n+1)+' · '+E.LETTERS[n%7]+'</div></div>';
}
function control(rows,p){
 const h=model.heat,ready=p.status==='ready';
 return '<div class="lc-card"><h3>RACE CONTROL</h3><div class="lc-actions">'+(ready?btn('Añadir equipo','team-new','primary')+btn('INICIAR HEAT (3 s)','start','primary',rows.length?'':'disabled'):'')+(p.status!=='cancelled'&&p.status!=='finished'?btn('Cancelar heat','cancel','danger'):'')+btn('Proyectar arena','arena','primary')+'</div><div data-lc-form></div>'+
 rows.map(t=>'<div class="lc-team-card"><div>'+teamLabel(t)+'<span> · Salida '+t.start_station+'</span><p>'+esc(roster(t))+'</p>'+letters(t)+'</div>'+(ready?'<div>'+btn('Editar','team-edit:'+t.id)+btn('Quitar','team-remove:'+t.id,'danger')+'</div>':p.status!=='cancelled'?'<div class="lc-corrections">'+t.rows.filter(r=>r.round<=p.passed||(p.status==='running'&&r.round===p.round)).map(r=>btn(r.letter+' '+(r.ms===null?'—':E.fmt(r.ms,true)),'correct:'+t.id+':'+r.station)).join('')+'</div>':'')+'</div>').join('')+'</div>';
}
function draw(){
 if(!root)return;
 const p=model?E.phase(model.heat,now()):null,rows=model?E.rank(model.teams,model.scores,p):[];
 const title='<div class="lc-brand"><div><small>31 DICIEMBRE 2026 · HUB MIND</small><h2>THE LAST CHALLENGE</h2></div><b>H U B M I N D</b></div>';
 const head='<div class="lc-toolbar"><select data-lc-heat aria-label="Seleccionar heat">'+opt('','Seleccionar heat',!heatId)+heats.map(h=>opt(h.id,heatLabel(h),h.id===heatId)).join('')+'</select>'+btn('Actualizar','refresh')+(staff?btn('Nuevo heat','heat-new','primary'):'')+'</div>';
 const nav=model?'<nav class="lc-tabs">'+[['captain','Capitán'],['arena','Arena / TV'],['board','Leaderboard'],...(staff?[['control','Race Control']]:[])].map(([m,l])=>btn(l,'mode:'+m,mode===m?'selected':'')).join('')+'</nav>':'';
 const timer=p?'<div class="lc-timer"><div><span data-lc-phase>'+clockInfo(p)+'</span><small>'+esc(model.heat.name)+' · '+model.heat.discipline.toUpperCase()+(model.heat.practice?' · PRUEBA':'')+'</small></div><strong data-lc-clock>'+E.fmt(Math.ceil(p.remaining/1000)*1000)+'</strong><div><span>7 × 7:00</span><small>Sin transición adicional</small><small data-lc-sync>Sincronizando…</small></div></div>':'';
 const exit=root.classList.contains('lc-full')&&mode!=='arena'?'<div class="lc-arena-tools">'+btn('Salir de pantalla completa','fullscreen')+'</div>':'';
 const body=!model?'<div class="lc-card"><h3>Evento del 31 de diciembre</h3><p>Selecciona un heat o pide al coach que cree uno.</p><div data-lc-form></div></div>':mode==='arena'?'<div class="lc-arena-tools">'+btn(root.classList.contains('lc-full')?'Salir de pantalla completa':'Pantalla completa','fullscreen')+btn('Leaderboard','mode:board')+btn(soundOn?'Silenciar señal':'Activar señal','sound')+'</div>'+floor(model.heat.discipline,p,rows):mode==='board'?leaderboard(rows,p):mode==='control'&&staff?control(rows,p):captain(rows.find(t=>t.mine),p);
 root.innerHTML='<section class="lc-shell" data-mode="'+mode+'">'+title+head+nav+'<div data-lc-error role="alert" class="lc-error">'+esc(err)+'</div>'+timer+exit+body+'</section>';
 tick();
}
function tick(){
 if(!visible()&&!root?.classList.contains('lc-full')){stop();return;}
 if(!model)return;
 const p=E.phase(model.heat,now());bell(p);const e=q('[data-lc-clock]'),ph=q('[data-lc-phase]'),sy=q('[data-lc-sync]');
 if(e)e.textContent=E.fmt(Math.ceil(p.remaining/1000)*1000);
 if(ph)ph.textContent=clockInfo(p);
 if(sy){sy.textContent=fresh()?'● Reloj conectado':'● Sin conexión · consulta al coach';sy.classList.toggle('stale',!fresh());}
 const f=q('[data-lc^="finish"]');if(f)f.disabled=busy||!fresh()||p.status!=='running'||Number(f.dataset.round)!==p.round;
 renderIfChanged(false);
}
function openForm(type,t){
 editing=type;
 let el=q('[data-lc-form]');
 if(!el){root.querySelector('.lc-shell').insertAdjacentHTML('beforeend','<div data-lc-form></div>');el=q('[data-lc-form]');}
 if(type==='heat'){
  el.innerHTML='<form class="lc-card lc-form" data-lc-submit="heat"><h3>Crear heat</h3><label>Modalidad<select name="discipline">'+opt('crossfit','CrossFit')+opt('hyrox','HYROX')+'</select></label><label>Nombre<input name="name" required maxlength="80" placeholder="Heat 1 · 07:00"></label><label class="lc-check"><input type="checkbox" name="practice"> Heat de prueba</label><button class="lc-btn primary" type="submit">Crear heat</button>'+btn('Cancelar','form-cancel')+'</form>';
 }else{
  const stations=Array.from({length:7},(_,i)=>i+1).filter(i=>!model.teams.some(z=>z.start_station===i&&z.id!==t?.id));
  el.innerHTML='<form class="lc-card lc-form" data-lc-submit="team" data-team-id="'+esc(t?.id||'')+'"><h3>'+ (t?'Editar equipo':'Nuevo equipo')+'</h3><label>Nombre del equipo<input name="name" required maxlength="60" value="'+esc(t?.name||'')+'"></label><label>Estación inicial<select name="start">'+stations.map(i=>opt(i,'Estación '+i+' · '+E.LETTERS[i-1],i===t?.start_station)).join('')+'</select></label><label>Buscar capitán por nombre<div class="lc-actions"><input name="search" placeholder="Nombre">'+btn('Buscar','search-member')+'</div></label><label>Capitán (cuenta Hub Mind)<select name="captain" required>'+opt('','Busca y selecciona')+(t?.captain_id?opt(t.captain_id,t.members[0],true):'')+'</select></label>'+[1,2,3].map(i=>'<label>Atleta '+(i+1)+'<input name="member'+i+'" required maxlength="100" value="'+esc(t?.members?.[i]||'')+'"></label>').join('')+'<button class="lc-btn primary" type="submit">Guardar equipo</button>'+btn('Cancelar','form-cancel')+'</form>';
 }
 el.scrollIntoView({block:'nearest'});
}
function closeForm(){editing=null;draw();}
async function submit(form){
 const v=new FormData(form);
 if(form.dataset.lcSubmit==='heat'){
  heatId=await rpc('create_heat',{p_discipline:v.get('discipline'),p_name:v.get('name'),p_practice:v.has('practice')});editing=null;mode='control';model=null;await loadList();
 }else{
  await rpc('save_team',{p_heat_id:heatId,p_team_id:form.dataset.teamId||null,p_name:v.get('name'),p_captain_id:v.get('captain'),p_members:[v.get('member1'),v.get('member2'),v.get('member3')],p_start:Number(v.get('start'))});editing=null;await snapshot(true);
 }
}
async function action(b){
 const [a,id,s]=b.dataset.lc.split(':');
 if(a==='mode'){editing=null;mode=id;if(id==='arena')unlockSound();draw();return;}
 if(a==='refresh'){editing=null;await loadList();return;}
 if(a==='heat-new'){openForm('heat');return;}
 if(a==='team-new'){openForm('team');return;}
 if(a==='team-edit'){openForm('team',model.teams.find(t=>t.id===id));return;}
 if(a==='form-cancel'){closeForm();return;}
 if(a==='search-member'){
  const form=q('[data-lc-submit="team"]'),items=await rpc('members',{p_query:form.elements.search.value}),sel=form.elements.captain,old=sel.value;
  sel.innerHTML=opt('','Selecciona capitán')+items.map(t=>opt(t.id,t.full_name,t.id===old)).join('');if(old&&!items.some(t=>t.id===old))sel.value='';return;
 }
 if(a==='team-remove'){if(confirm('¿Quitar el equipo del heat?')){await rpc('remove_team',{p_heat_id:heatId,p_team_id:id});await snapshot(true);}return;}
 if(a==='start'){if(confirm('Iniciar reloj oficial en 3 segundos. No se puede pausar.')){await rpc('start_heat',{p_heat_id:heatId});await snapshot(true);}return;}
 if(a==='cancel'){const reason=prompt('Motivo de cancelación del heat');if(reason?.trim()&&confirm('Cancelar heat. Los resultados se conservarán como cancelados.')){await rpc('cancel_heat',{p_heat_id:heatId,p_reason:reason});await loadList();}return;}
 if(a==='arena'){mode='arena';unlockSound();draw();return;}
 if(a==='sound'){if(soundOn)soundOn=false;else unlockSound();draw();return;}
 if(a==='fullscreen'){if(!soundOn)unlockSound();if(root.classList.contains('lc-full')){root.classList.remove('lc-full');document.body.classList.remove('lc-arena-open');if(document.fullscreenElement)document.exitFullscreen?.().catch(()=>{});}else{root.classList.add('lc-full');document.body.classList.add('lc-arena-open');root.requestFullscreen?.().catch(()=>{});navigator.wakeLock?.request('screen').catch(()=>{});}draw();return;}
 if(a==='finish'){
  if(!fresh())throw Error('Sin conexión con el reloj. Pide al coach registrar tu tiempo.');
  const p=E.phase(model.heat,now());if(p.status!=='running'||p.round!==Number(b.dataset.round))throw Error('La ronda cambió. Pide al coach registrar tu tiempo.');
  const result=await rpc('finish',{p_heat_id:heatId,p_team_id:b.dataset.team,p_round:Number(b.dataset.round),p_station:Number(b.dataset.station)});
  // Immediate confirmation even if the next snapshot is delayed.
  if(!model.scores.some(x=>x.team_id===b.dataset.team&&x.station===result.station))model.scores.push({team_id:b.dataset.team,station:result.station,elapsed_ms:result.elapsed_ms});
  draw();await snapshot(true);return;
 }
 if(a==='correct'){
  const r=model.scores.find(x=>x.team_id===id&&x.station===Number(s));const raw=prompt('Tiempo oficial (m:ss o m:ss.s). 7:00 = CAP.',r?E.fmt(r.elapsed_ms,true):'7:00');
  if(raw===null)return;const m=/^([0-7]):([0-5]\d)(?:\.(\d{1,3}))?$/.exec(raw.trim());if(!m)throw Error('Formato inválido. Ejemplo: 4:35.2');
  const ms=(Number(m[1])*60+Number(m[2]))*1000+Number((m[3]||'').padEnd(3,'0'));if(ms>420000)throw Error('Máximo 7:00');
  const why=prompt('Motivo de la corrección');if(!why?.trim())return;
  await rpc('correct',{p_heat_id:heatId,p_team_id:id,p_station:Number(s),p_elapsed_ms:ms,p_reason:why});await snapshot(true);
 }
}
function mount(el,staffView){
 stop();root=el;model=null;heatId=null;heats=[];lastKey='';editing=null;err='';busy=false;staff=staffView;mode=staffView?'control':'captain';syncAt=0;offset=0;draw();
 root.onclick=async ev=>{const b=ev.target.closest('[data-lc]');if(!b||busy)return;busy=true;b.disabled=true;try{setError('');await action(b);}catch(e){failed(e);}finally{busy=false;if(b.isConnected)b.disabled=false;tick();}};
 root.onsubmit=async ev=>{const f=ev.target.closest('[data-lc-submit]');if(!f)return;ev.preventDefault();if(busy)return;busy=true;const b=f.querySelector('[type=submit]');b.disabled=true;try{setError('');await submit(f);}catch(e){failed(e);}finally{busy=false;if(b.isConnected)b.disabled=false;tick();}};
 root.onchange=async ev=>{if(!ev.target.matches('[data-lc-heat]')||busy)return;heatId=ev.target.value||null;model=null;editing=null;lastKey='';setError('');draw();try{await snapshot(true);}catch(e){failed(e);}};
 loadList().catch(failed);
 poll=setInterval(()=>{if(!visible()&&!root?.classList.contains('lc-full')){stop();return;}if(!busy){if(heatId)snapshot().catch(e=>{if(!fresh())setError('Sin conexión con el reloj. Reintentando…');});else if(!editing)loadList().catch(failed);}},1600);
 clock=setInterval(tick,200);
}
document.addEventListener('fullscreenchange',()=>{if(!document.fullscreenElement&&root?.classList.contains('lc-full')){root.classList.remove('lc-full');document.body.classList.remove('lc-arena-open');}});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&root?.classList.contains('lc-full')){root.classList.remove('lc-full');document.body.classList.remove('lc-arena-open');}});
const original=window.CompetitionControl.render.bind(window.CompetitionControl);
window.CompetitionControl.render=function(id){
 stop();const host=document.getElementById(id);if(!host)return;
 const isStaff=id==='competition-admin',inner=id+'-lc-content';
 host.innerHTML='<div class="lc-entry"><button type="button" data-lc-entry="challenge" class="selected">31 DIC · LAST CHALLENGE</button><button type="button" data-lc-entry="legacy">Otras competencias</button></div><div id="'+inner+'"></div>';
 const pane=document.getElementById(inner);
 const show=legacy=>{stop();pane.replaceChildren();const child=document.createElement('div');child.id=inner+(legacy?'-legacy':'-challenge');pane.appendChild(child);if(legacy)original(child.id);else mount(child,isStaff);};
 host.querySelector('.lc-entry').onclick=e=>{const b=e.target.closest('[data-lc-entry]');if(!b)return;host.querySelectorAll('[data-lc-entry]').forEach(x=>x.classList.toggle('selected',x===b));show(b.dataset.lcEntry==='legacy');};
 show(false);
};
})();
