// Member retention: separate from prospect CRM, internal contact tasks only.
const RetentionTasksUI = (() => {
  const reasons={renew_7:'Renovación · 7 días',expires_today:'Vencimiento',recovery_3:'Recuperar membresía vencida',pack_empty:'Paquete agotado',no_visit_14:'Sin visitas 14 días',no_history:'Sin historial de visitas',attendance_drop:'Disminución de asistencia'};
  const results={no_answer:'No respondió',interested:'Interesado',promised_payment:'Prometió pago',follow_up:'Dar seguimiento',declined:'No interesado',resolved:'Resuelto',renewed:'Renovación confirmada',automatic_resolution:'Resuelto por el sistema',milestone_advanced:'Siguiente etapa automática'};
  const needsNext=outcome=>['no_answer','interested','promised_payment','follow_up'].includes(outcome);
  const safe=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmt=v=>v?new Date(v).toLocaleString('es-MX',{timeZone:'America/Mexico_City',dateStyle:'short',timeStyle:'short'}):'—';
  const localInput=d=>new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
  function nextAction(outcome,value,now=Date.now()){
    if(!needsNext(outcome))return null;
    const ts=new Date(value).getTime();
    if(!value||!Number.isFinite(ts)||ts<=now||ts>now+90*86400000)throw new Error('Selecciona una fecha futura en los próximos 90 días.');
    return new Date(ts).toISOString();
  }
  function filterTasks(tasks,mode,query,now=Date.now()){
    const q=query.trim().toLowerCase();
    return tasks.filter(t=>{
      const pending=t.status==='pending';
      const match=mode==='all'||(mode==='pending'&&pending)||(mode==='overdue'&&pending&&Date.parse(t.due_at)<now)||(mode==='history'&&!pending);
      return match&&(!q||[t.member_name,reasons[t.reason],t.note,results[t.outcome]].join(' ').toLowerCase().includes(q));
    });
  }
  const generations=new WeakMap();
  let activeDialog=null;
  async function mount(host=document.getElementById('crm-member-retention')){
    if(!host||!['master_admin','admin','sales'].includes(state.role))return;
    const gen=Symbol();generations.set(host,gen);
    host.innerHTML='<section class="renewal-shell"><p>Cargando tareas de retención…</p></section>';
    try{
      const run=await sbReq('POST','rpc/member_retention_run_v1',{});
      const data=await sbReq('POST','rpc/member_retention_dashboard_v1',{});
      if(gen!==generations.get(host))return;
      if(!data||!Array.isArray(data.tasks)||!data.metrics||!run)throw new Error('Respuesta incompleta del sistema de retención');
      render(host,data);
    }catch(err){
      if(gen!==generations.get(host))return;
      host.innerHTML='<section class="renewal-shell"><h3>Retention Autopilot</h3><p role="alert">'+safe(err.message||'Error cargando tareas')+'</p><button type="button" class="btn-secondary" data-retention-retry>Reintentar</button></section>';
      host.querySelector('[data-retention-retry]').onclick=()=>mount(host);
    }
  }
  function render(host,data){
    const staff=Array.isArray(data.staff)?data.staff:[];
    const metrics=data.metrics;
    const owner=staff.find(s=>s.id===data.owner_id);
    host.innerHTML=`<section class="renewal-shell retention-task-shell">
      <header class="renewal-head"><div><div class="renewal-kicker">HUB MIND / RETENCIÓN ACTIVA</div><h3>Retention Autopilot</h3><p>Tareas de clientes existentes · renovaciones, paquetes y asistencia</p></div><button type="button" data-retention-refresh class="btn-secondary"><i class="ti ti-refresh"></i> Actualizar</button></header>
      ${data.can_configure?`<div class="retention-owner"><label for="retention-owner-select">Responsable comercial</label><select class="field-input" id="retention-owner-select"><option value="">Selecciona responsable</option>${staff.map(s=>`<option value="${safe(s.id)}" ${s.id===data.owner_id?'selected':''}>${safe(s.name||'Sin nombre')} · ${safe(s.role==='sales'?'Ventas':s.role==='master_admin'?'Admin Maestro':'Admin')}</option>`).join('')}</select><button type="button" class="save-btn" data-retention-owner-save>Guardar</button><span class="retention-owner-state">${data.configured?'Asignación activa'+(owner?.name?' · '+safe(owner.name):''):'Sin asignar: el motor no generará tareas hasta elegir responsable.'}</span></div>`:!data.configured?'<p>Administración debe asignar primero al responsable comercial.</p>':''}
      <div class="retention-task-kpis">${[['pending','Pendientes','pending'],['overdue','Vencidas','overdue'],['completed_7d','Completadas · 7d','history']].map(([k,title,f])=>`<button type="button" class="renewal-kpi" data-retention-mode="${f}"><small>${title}</small><strong>${Number(metrics[k]||0)}</strong></button>`).join('')}</div>
      <div class="renewal-filters"><input type="search" class="field-input" data-retention-search placeholder="Buscar atleta o seguimiento" aria-label="Buscar seguimiento"><select data-retention-filter class="field-input" aria-label="Filtrar seguimientos"><option value="pending">Pendientes</option><option value="overdue">Vencidas</option><option value="history">Historial · 90 días</option><option value="all">Todas</option></select></div>
      <div class="renewal-list retention-task-list" data-retention-list></div><small class="renewal-count" data-retention-count></small>
    </section>`;
    const select=host.querySelector('[data-retention-filter]'),search=host.querySelector('[data-retention-search]'),list=host.querySelector('[data-retention-list]');
    function paint(){
      const rows=filterTasks(data.tasks,select.value,search.value);
      list.innerHTML=rows.length?rows.map(t=>{
        const overdue=t.status==='pending'&&Date.parse(t.due_at)<Date.now();
        const status=t.status==='pending'?(overdue?'Vencida':'Pendiente'):t.status==='completed'?'Completada':'Resuelta';
        return `<article class="renewal-row"><div class="renewal-person"><strong>${safe(t.member_name||'Atleta')}</strong><small>${safe(reasons[t.reason]||t.reason)} · ${safe(fmt(t.due_at))} (CDMX)</small>${t.outcome?`<small>Resultado: ${safe(results[t.outcome]||t.outcome)}${t.channel?' · '+safe(t.channel):''}</small>`:''}${t.note?`<small class="retention-task-note">${safe(t.note)}</small>`:''}${t.next_action_at?`<small>Próximo contacto: ${safe(fmt(t.next_action_at))}</small>`:''}</div><div class="renewal-action"><span class="renewal-badge ${overdue?'urgent':''}">${status}</span>${t.status==='pending'?`<button type="button" class="btn-secondary" data-retention-open-renewal="${safe(t.id)}">Ver renovación</button><button type="button" class="save-btn" data-retention-complete="${safe(t.id)}"><i class="ti ti-check"></i> Registrar contacto</button>`:''}</div></article>`;
      }).join(''):'<div class="renewal-empty">No hay seguimientos para este filtro.</div>';
      host.querySelector('[data-retention-count]').textContent=rows.length+' seguimientos';
      list.querySelectorAll('[data-retention-complete]').forEach(btn=>btn.onclick=()=>{const task=data.tasks.find(t=>t.id===btn.dataset.retentionComplete);if(task)open(task,host);});
      list.querySelectorAll('[data-retention-open-renewal]').forEach(btn=>btn.onclick=()=>{
        const task=data.tasks.find(t=>t.id===btn.dataset.retentionOpenRenewal),target=document.getElementById('crm-membership-renewal');
        const q=target?.querySelector('[data-renew-search]'),f=target?.querySelector('[data-renew-filter]');
        if(q&&f&&task){f.value='all';q.value=task.member_name||'';q.dispatchEvent(new Event('input'));q.focus({preventScroll:true});}
        target?.scrollIntoView({behavior:'smooth',block:'start'});
      });
    }
    host.querySelector('[data-retention-refresh]').onclick=()=>mount(host);
    select.onchange=paint;search.oninput=paint;
    host.querySelectorAll('[data-retention-mode]').forEach(btn=>btn.onclick=()=>{select.value=btn.dataset.retentionMode;paint();});
    const ownerButton=host.querySelector('[data-retention-owner-save]');
    if(ownerButton){
      ownerButton.onclick=async ()=>{
        const next=host.querySelector('#retention-owner-select').value;
        if(!next){showToast('Selecciona responsable');return;}
        if(next===data.owner_id&&data.configured)return;
        if(data.configured&&!confirm('¿Cambiar el responsable de todas las tareas pendientes de retención?'))return;
        ownerButton.disabled=true;
        try{const r=await sbReq('POST','rpc/member_retention_set_owner_v1',{p_owner:next});if(!r?.ok)throw new Error('No se pudo asignar');showToast('✓ Responsable guardado');await mount(host);}
        catch(err){showToast(err.message||'Error al asignar',4000);ownerButton.disabled=false;}
      };
    }
    paint();
  }
  function open(task,host){
    if(activeDialog||task.status!=='pending')return;
    const d=document.createElement('dialog');d.className='renewal-dialog';d.setAttribute('aria-label','Registrar contacto de retención');
    d.innerHTML=`<form><h3>Registrar contacto</h3><p>${safe(task.member_name||'Atleta')} · ${safe(reasons[task.reason]||task.reason)}</p><label>Canal<select class="field-input" name="channel" required><option value="whatsapp">WhatsApp</option><option value="call">Llamada</option><option value="email">Email</option><option value="visit">Visita</option><option value="note">Nota</option></select></label><label>Resultado<select class="field-input" name="outcome" required><option value="">Selecciona resultado</option>${Object.entries(results).filter(([k])=>!['automatic_resolution','milestone_advanced'].includes(k)).map(([k,v])=>`<option value="${k}">${safe(v)}</option>`).join('')}</select></label><label data-retention-next-group hidden>Próximo contacto · hora de tu dispositivo<input class="field-input" name="next" type="datetime-local"><small>Sugerido: 48 horas, editable.</small></label><label>Nota (opcional)<textarea class="field-input" name="note" maxlength="3000" rows="3"></textarea></label><div class="renewal-error" role="alert" hidden></div><div class="modal-actions"><button type="button" data-retention-cancel class="btn-secondary">Cancelar</button><button type="submit" class="save-btn">Guardar contacto</button></div></form>`;
    activeDialog=d;document.body.append(d);
    const form=d.querySelector('form'),save=form.querySelector('[type=submit]'),cancel=form.querySelector('[data-retention-cancel]'),error=form.querySelector('[role=alert]'),next=form.elements.next;
    let busy=false;
    function sync(){
      const need=needsNext(form.elements.outcome.value);
      form.querySelector('[data-retention-next-group]').hidden=!need;next.disabled=!need;next.required=need;
      if(need&&!next.value)next.value=localInput(new Date(Date.now()+48*3600000));
      next.min=localInput(new Date());
    }
    form.elements.outcome.onchange=sync;sync();
    cancel.onclick=()=>{if(!busy)d.close();};
    d.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
    d.addEventListener('close',()=>{activeDialog=null;d.remove();});
    form.onsubmit=async e=>{
      e.preventDefault();if(busy||!form.reportValidity())return;
      let date;
      try{date=nextAction(form.elements.outcome.value,next.value);}catch(err){error.textContent=err.message;error.hidden=false;return;}
      const payload={p_task:task.id,p_channel:form.elements.channel.value,p_outcome:form.elements.outcome.value,p_note:form.elements.note.value.trim()||null,p_next_at:date};
      busy=true;save.disabled=true;cancel.disabled=true;save.textContent='Guardando…';error.hidden=true;
      for(const field of form.elements)field.disabled=true;
      try{
        const r=await sbReq('POST','rpc/member_retention_complete_v1',payload);
        if(!r?.ok)throw new Error('No se pudo guardar contacto');
        d.close();showToast(r.already_closed?'La tarea ya estaba cerrada':'✓ Contacto registrado');await mount(host);
      }catch(err){error.textContent=err.message||'Error al guardar';error.hidden=false;}
      finally{busy=false;for(const field of form.elements)field.disabled=false;save.textContent='Guardar contacto';sync();}
    };
    d.showModal();
  }
  return {mount,needsNext,nextAction,filterTasks};
})();
if(typeof module!=='undefined')module.exports=RetentionTasksUI;
