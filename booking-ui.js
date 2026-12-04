/* HUB MIND booking interface — all authorization and capacity enforced by RPC. */
window.BookingUI = (() => {
 const staffRoles = ['master_admin','admin','coach'];
 const dateKey = () => new Intl.DateTimeFormat('en-CA',{timeZone:'America/Mexico_City',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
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
  const list=node('div',null,root);let generation=0;let busy=false;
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
      button(card,'Ver reservas',async()=>{try{const roster=await rpc('booking_roster',{p_session:s.session_id});const box=node('div',null,card);for(const b of roster){const row=node('div',null,box);node('p',(b.guest_name||b.user_id)+' · '+(b.guest_channel||'Socio')+' · '+b.status,row);if(b.status==='confirmed'){for(const [v,t] of [['cancelled','Cancelar'],['attended','Asistió'],['no_show','No-show']]){const a=button(row,t,()=>run(()=>rpc('booking_set_status',{p_booking:b.id,p_status:v})));a.disabled=v==='attended'?remaining>0:v==='no_show'?new Date(s.ends_at)>Date.now():false;}}}}catch(e){status.textContent=e.message;}});
     }
    }
   }catch(e){if(g===generation)status.textContent=e.message||'Reservas no disponibles';}
  }
  day.addEventListener('change',load);service.addEventListener('change',load);await load();
 }
 return {render};
})();
