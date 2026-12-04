/* HUB MIND booking interface — all authorization and capacity enforced by RPC. */
window.BookingUI = (() => {
 const staffRoles = ['master_admin','admin','coach'];
 const dateKey = () => {const p=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'America/Mexico_City',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date()).map(x=>[x.type,x.value]));return p.year+'-'+p.month+'-'+p.day;};
 const time = v => new Intl.DateTimeFormat('es-MX',{timeZone:'America/Mexico_City',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(v));
 const rpc = (name,body={}) => sbReq('POST','rpc/'+name,body);
 function node(tag,text,parent){const n=document.createElement(tag);if(text!=null)n.textContent=text;if(parent)parent.append(n);return n;}
 function button(parent,label,action){const b=node('button',label,parent);b.type='button';b.className='btn btn-primary';b.addEventListener('click',action);return b;}
 async function render(rootId,staff=false){
  const root=document.getElementById(rootId);if(!root)return;
  root.replaceChildren();node('h2','Reservas',root);
  const controls=node('div',null,root);controls.className='booking-controls';
  const day=node('input',null,controls);day.type='date';day.value=dateKey();day.min=dateKey();
  const service=node('select',null,controls);for(const [v,t] of [['openbox','Open Box'],['strength','Strength Lab']]){const o=node('option',t,service);o.value=v;}
  const status=node('p','',root);status.setAttribute('role','status');
  const list=node('div',null,root);
  if(staff)button(controls,'Editar horarios',async()=>{try{const org=await rpc('current_organization_id');const schedules=await rpc('booking_staff_schedules',{p_org:org});list.replaceChildren();for(const s of schedules.filter(x=>x.service===service.value)){const row=node('article',null,list);row.className='booking-slot';node('h3',['Domingo','Lunes','Martes','Miércoles','Jueves','Viernes','Sábado'][s.weekday]+' · '+s.start_time.slice(0,5),row);const start=node('input',null,row);start.type='time';start.value=s.start_time.slice(0,5);const end=node('input',null,row);end.type='time';end.value=s.end_time.slice(0,5);const enabled=node('input',null,row);enabled.type='checkbox';enabled.checked=s.enabled;node('span',' Habilitado ',row);button(row,'Guardar',async()=>{try{await rpc('booking_edit_schedule',{p_id:s.id,p_start:start.value,p_end:end.value,p_enabled:enabled.checked});status.textContent='Horario guardado. Las sesiones existentes conservan su horario.';}catch(e){status.textContent=e.message;}});}button(list,'Volver a reservas',load);}catch(e){status.textContent=e.message;}});let generation=0;let busy=false;
  async function load(){
   const g=++generation;list.replaceChildren();status.textContent='Cargando…';
   try{
    const org=await rpc('current_organization_id');
    const rows=await rpc('booking_list',{p_org:org,p_day:day.value});
    if(g!==generation)return;status.textContent='';
    const filtered=rows.filter(x=>x.service===service.value);
    if(!filtered.length)node('p','No hay horarios programados.',list);
    for(const s of filtered){
     const card=node('article',null,list);card.className='booking-slot';
     node('h3',time(s.starts_at)+' – '+time(s.ends_at),card);
     node('p',s.blocked?'Horario bloqueado':s.member_available+' plazas socios'+(staff?' · '+s.external_available+' externas':''),card);
     const remaining=new Date(s.starts_at)-Date.now();
     const run=async(fn)=>{if(busy)return;busy=true;try{await fn();await load();}catch(e){status.textContent=e.message||'No se pudo completar la operación';}finally{busy=false;}};
     if(!staff){
      if(s.my_booking){const b=button(card,'Cancelar reserva',()=>run(()=>rpc('booking_set_status',{p_booking:s.my_booking,p_status:'cancelled'})));b.disabled=remaining<7200000;node('p','Reserva confirmada',card);}
      else {const b=button(card,'Reservar',()=>run(()=>rpc('booking_reserve',{p_session:s.session_id})));b.disabled=s.blocked||s.member_available<=0||remaining<=0||remaining>86400000;}
     }else{
      if(s.service==='strength'){const b=button(card,'Agregar visitante',()=>{const name=prompt('Nombre del visitante');if(!name?.trim())return;const channel=prompt('Aplicación (TotalPass, Fitpass, etc.)');if(!channel?.trim())return;run(()=>rpc('booking_reserve',{p_session:s.session_id,p_guest_name:name.trim(),p_guest_channel:channel.trim()}));});b.disabled=s.blocked||s.external_available<=0||remaining<=0||remaining>86400000;}
      button(card,'Editar cupo',()=>{const raw=prompt('Capacidad total (máximo '+(s.service==='openbox'?7:5)+')',String(s.capacity));if(raw===null)return;const ext=s.service==='strength'?prompt('Plazas externas (0–2)','2'):'0';if(ext===null)return;const cap=Number(raw),quota=Number(ext);if(!raw.trim()||!ext.trim()||!Number.isInteger(cap)||!Number.isInteger(quota)){status.textContent='Capacidad inválida';return;}run(()=>rpc('booking_capacity',{p_session:s.session_id,p_capacity:cap,p_external:quota}));});
      button(card,s.blocked?'Desbloquear':'Bloquear',()=>run(()=>rpc('booking_block',{p_session:s.session_id,p_blocked:!s.blocked}))); 
      button(card,'Ver reservas',async()=>{try{const roster=await rpc('booking_roster_named',{p_session:s.session_id});const box=node('div',null,card);for(const b of roster){const row=node('div',null,box);node('p',b.display_name+' · '+(b.guest_channel||'Socio')+' · '+b.status,row);if(b.status==='confirmed'){for(const [v,t] of [['cancelled','Cancelar'],['attended','Asistió'],['no_show','No-show']]){const a=button(row,t,()=>run(()=>rpc('booking_set_status',{p_booking:b.id,p_status:v})));a.disabled=v==='attended'?remaining>0:v==='no_show'?new Date(s.ends_at)>Date.now():false;}}}}catch(e){status.textContent=e.message;}});
     }
    }
   }catch(e){if(g===generation)status.textContent=e.message||'Reservas no disponibles';}
  }
  day.addEventListener('change',load);service.addEventListener('change',load);await load();
 }
 return {render};
})();
