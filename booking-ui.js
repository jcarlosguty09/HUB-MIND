/* HUB MIND booking interface — all authorization and capacity enforced by RPC. */
window.BookingUI = (() => {
 const css = `
.booking-shell{--bk-accent:#2563eb;--bk-muted:#64748b;color:inherit}
.booking-shell .booking-controls{align-items:center;gap:10px;margin:18px 0}
.booking-shell button,.booking-shell input,.booking-shell select{font:inherit;border:1px solid var(--border,#d1d5db);border-radius:9px;padding:10px 14px;background:var(--surface,#fff);color:inherit;box-sizing:border-box}
.booking-shell button{cursor:pointer;font-weight:600;font-size:13px;transition:opacity .15s}
.booking-shell button:hover:not(:disabled){border-color:var(--bk-accent)}
.booking-shell button:disabled{opacity:.45;cursor:not-allowed}
.booking-shell button.bk-primary,.booking-shell button[aria-pressed=true]{background:var(--bk-accent);color:white;border-color:var(--bk-accent)}
.booking-shell .bk-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,290px),1fr));gap:12px;align-items:start}
.booking-shell .booking-slot{margin:0;padding:18px;min-width:0}
.booking-shell .booking-slot h3{font-size:19px;margin:0 0 12px;font-variant-numeric:tabular-nums}
.booking-shell .bk-state{font-size:12px;font-weight:700;display:inline-block;margin-bottom:10px;color:var(--bk-muted)}
.booking-shell .bk-state[data-state=available]{color:#15803d}
.booking-shell .bk-state[data-state=blocked],.booking-shell .bk-state[data-state=full]{color:#b45309}
.booking-shell .bk-actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:12px}
.booking-shell .bk-actions button{margin:0}
.booking-shell .bk-tabs{display:flex;gap:6px;flex-wrap:wrap}
.booking-shell .bk-status{font-size:14px;min-height:20px}
.booking-shell dialog{border:1px solid var(--border,#ddd);border-radius:16px;padding:24px;width:min(420px,90vw);background:var(--surface,#fff);color:inherit;box-shadow:0 20px 70px #0003}
.booking-shell dialog::backdrop{background:#0008}
.booking-shell dialog label{display:grid;gap:6px;margin:14px 0;font-size:14px}
.booking-shell dialog input{width:100%}
.booking-shell .bk-roster{border-top:1px solid var(--border,#ddd);margin-top:14px;padding-top:8px}
.booking-shell .bk-roster>div{padding:8px 0;border-bottom:1px solid var(--border,#ddd)}
@media(max-width:600px){.booking-shell .booking-controls{gap:8px}.booking-shell .bk-tabs{width:100%}.booking-shell .bk-tabs button{flex:1}.booking-shell .bk-grid{grid-template-columns:1fr}.booking-shell button{min-height:42px}}
`;
 function modal(root,title,fields,submit){const d=node('dialog',null,root);node('h3',title,d);const form=node('form',null,d);const inputs=fields.map(f=>{const l=node('label',f.label,form);const i=node('input',null,l);i.type=f.type||'text';i.value=f.value??'';i.required=true;if(f.min!=null)i.min=f.min;if(f.max!=null)i.max=f.max;return i;});const a=node('div',null,form);a.className='bk-actions';button(a,'Cerrar',()=>d.close());const b=node('button','Guardar',a);b.type='submit';b.className='bk-primary';form.addEventListener('submit',e=>{e.preventDefault();const vals=inputs.map(i=>i.value.trim());if(vals.some(v=>!v))return;d.close();submit(vals);});d.addEventListener('close',()=>d.remove(),{once:true});d.showModal();}

 const dateKey = () => {const p=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'America/Mexico_City',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date()).map(x=>[x.type,x.value]));return p.year+'-'+p.month+'-'+p.day;};
 const time = v => new Intl.DateTimeFormat('es-MX',{timeZone:'America/Mexico_City',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(v));
 const rpc = (name,body={}) => sbReq('POST','rpc/'+name,body);
 function node(tag,text,parent){const n=document.createElement(tag);if(text!=null)n.textContent=text;if(parent)parent.append(n);return n;}
 function button(parent,label,action){const b=node('button',label,parent);b.type='button';b.className='btn btn-primary';b.addEventListener('click',action);return b;}
 async function render(rootId,staff=false){
  const root=document.getElementById(rootId);if(!root)return;
  root.replaceChildren();root.classList.add('booking-shell');if(!document.getElementById('booking-polish-css')){const style=node('style',css,document.head);style.id='booking-polish-css';}node('h2','Reservas',root);node('p',staff?'Administra horarios, disponibilidad y asistencia.':'Elige tu sesión y reserva tu lugar.',root);
  const controls=node('div',null,root);controls.className='booking-controls';
  const day=node('input',null,controls);day.type='date';day.value=dateKey();day.min=dateKey();const shift=(n)=>{const d=new Date(day.value+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);};day.max=shift(7);day.setAttribute('aria-label','Fecha de reserva');button(controls,'‹',()=>{if(day.value>day.min){day.value=shift(-1);load();}}).setAttribute('aria-label','Día anterior');button(controls,'Hoy',()=>{day.value=dateKey();load();});button(controls,'›',()=>{if(day.value<day.max){day.value=shift(1);load();}}).setAttribute('aria-label','Día siguiente');
  const service={value:'openbox'};const tabs=node('div',null,controls);tabs.className='bk-tabs';for(const [v,t] of [['openbox','Open Gym'],['strength','Strength Lab']]){const b=button(tabs,t,()=>{service.value=v;for(const x of tabs.children)x.setAttribute('aria-pressed',String(x===b));load();});b.setAttribute('aria-pressed',String(v===service.value));}
  node('p','Horario publicado de Open Gym: 11:40–16:30. Los bloques de reserva de dos horas se mantienen disponibles según el calendario.',root);
  const status=node('p','',root);status.setAttribute('role','status');status.className='bk-status';
  const list=node('div',null,root);list.className='bk-grid';
  if(staff)button(controls,'Editar horarios',async()=>{try{const org=await rpc('current_organization_id');const schedules=await rpc('booking_staff_schedules',{p_org:org});list.replaceChildren();for(const s of schedules.filter(x=>x.service===service.value)){const row=node('article',null,list);row.className='booking-slot';node('h3',['Domingo','Lunes','Martes','Miércoles','Jueves','Viernes','Sábado'][s.weekday]+' · '+s.start_time.slice(0,5),row);const start=node('input',null,row);start.type='time';start.value=s.start_time.slice(0,5);const end=node('input',null,row);end.type='time';end.value=s.end_time.slice(0,5);const enabled=node('input',null,row);enabled.type='checkbox';enabled.checked=s.enabled;node('span',' Habilitado ',row);button(row,'Guardar',async()=>{try{await rpc('booking_edit_schedule',{p_id:s.id,p_start:start.value,p_end:end.value,p_enabled:enabled.checked});status.textContent='Horario guardado. Las sesiones existentes conservan su horario.';}catch(e){status.textContent=e.message;}});}button(list,'Volver a reservas',load);}catch(e){status.textContent=e.message;}});let generation=0;let busy=false;const expandedRosters=new Set();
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
     const remaining=new Date(s.starts_at)-Date.now();const state=s.blocked?'blocked':remaining<=0?'past':s.member_available<=0?'full':remaining>86400000?'future':'available';const badge=node('span',({blocked:'Bloqueado',past:'Sesión iniciada',full:'Sin plazas para socios',future:'Reserva aún no abierta',available:'Disponible'})[state],card);badge.className='bk-state';badge.dataset.state=state;node('p',s.member_available+' plazas para socios'+(staff&&s.service==='strength'?' · '+s.external_available+' externas':''),card);node('p','Capacidad total: '+s.capacity,card);const actions=node('div',null,card);actions.className='bk-actions';
     const run=async(fn)=>{if(busy)return;busy=true;try{await fn();await load();}catch(e){status.textContent=e.message||'No se pudo completar la operación';}finally{busy=false;}};
     if(!staff){
      if(s.my_booking){const b=button(actions,'Cancelar reserva',()=>run(()=>rpc('booking_set_status',{p_booking:s.my_booking,p_status:'cancelled'})));b.disabled=remaining<7200000;node('p','Reserva confirmada',card);}
      else {const b=button(actions,'Reservar',()=>run(()=>rpc('booking_reserve',{p_session:s.session_id})));b.className='bk-primary';b.disabled=s.blocked||s.member_available<=0||remaining<=0||remaining>86400000;}
     }else{
      if(s.service==='strength'){const b=button(actions,'Agregar visitante',()=>{modal(root,'Agregar visitante',[{label:'Nombre del visitante'},{label:'Aplicación (TotalPass, Fitpass, etc.)'}],([name,channel])=>run(()=>rpc('booking_reserve',{p_session:s.session_id,p_guest_name:name,p_guest_channel:channel})));});b.disabled=s.blocked||s.external_available<=0||remaining<=0||remaining>86400000;}
      button(actions,'Editar cupo',()=>{const fields=[{label:'Capacidad total',type:'number',min:1,max:s.service==='openbox'?7:5,value:s.capacity}];if(s.service==='strength')fields.push({label:'Plazas externas (0–2)',type:'number',min:0,max:2,value:2});modal(root,'Editar capacidad',fields,([cap,quota='0'])=>run(()=>rpc('booking_capacity',{p_session:s.session_id,p_capacity:Number(cap),p_external:Number(quota)})));});
      button(actions,s.blocked?'Desbloquear':'Bloquear',()=>run(()=>rpc('booking_block',{p_session:s.session_id,p_blocked:!s.blocked}))); 
      async function showRoster(){
       try{
        const roster=await rpc('booking_roster_attendance',{p_session:s.session_id});
        if(!card.isConnected||!expandedRosters.has(s.session_id))return;
        const ids=[...new Set(roster.filter(b=>b.status!=='cancelled'&&b.user_id).map(b=>b.user_id))];
        const injuries=window.Athlete360?await Athlete360.list(ids).catch(()=>null):null;
        if(!card.isConnected||!expandedRosters.has(s.session_id))return;
        card.querySelector('.bk-roster')?.remove();
        const box=node('div',null,card);box.className='bk-roster';node('h4','Reservas · '+roster.filter(b=>b.status!=='cancelled').length+'/'+s.capacity,box);
        if(!roster.length)node('p','Sin reservas',box);
        const labels={confirmed:'Confirmada',attended:'Asistió',cancelled:'Cancelada',no_show:'No asistió'};
        for(const b of roster){
         const row=node('div',null,box);
         node('p',b.display_name+' · '+(b.guest_channel||'Socio')+' · '+(labels[b.status]||b.status),row);
         if(b.status==='attended'){
          const msg=b.checkin_id
           ? b.credit_action==='credit_consumed'?'Check-in vinculado · 1 clase consumida'
             : b.credit_reason==='class_pack_empty'?'Check-in vinculado · sin créditos disponibles'
             : b.credit_action==='warning'?'Check-in vinculado · revisar membresía'
             : b.credit_action==='already_processed'?'Check-in vinculado · crédito ya registrado':'Check-in vinculado'
           :'Asistencia anterior sin check-in vinculado';
          node('p',msg,row);
         }
         if(b.user_id&&b.status!=='cancelled'&&window.Athlete360)Athlete360.attach(row,b.user_id,b.display_name,injuries,showRoster);
         if(b.status==='confirmed'){for(const [v,t] of [['cancelled','Cancelar'],['attended','Asistió'],['no_show','No-show']]){
          const a=button(row,t,()=>run(()=>rpc('booking_set_status',{p_booking:b.id,p_status:v})));
          a.disabled=v==='attended'?new Date(s.starts_at)>Date.now():v==='no_show'?new Date(s.ends_at)>Date.now():false;
         }}
        }
       }catch(e){status.textContent=e.message||'No se pudo consultar la lista';}
      }
      button(actions,'Ver reservas',()=>{if(expandedRosters.has(s.session_id)){expandedRosters.delete(s.session_id);card.querySelector('.bk-roster')?.remove();}else{expandedRosters.add(s.session_id);showRoster();}});
      if(expandedRosters.has(s.session_id))showRoster();
     }
    }
   }catch(e){if(g===generation)status.textContent=e.message||'Reservas no disponibles';}
  }
  day.addEventListener('change',load);await load();
 }
 return {render};
})();
