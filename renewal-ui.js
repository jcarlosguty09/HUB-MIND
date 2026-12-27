// Renewal Command Center V1 — protected, atomic payment confirmation.
const RenewalUI = (() => {
  const labels = {expires_today:'Vence hoy',pack_empty:'Paquete agotado',expired:'Vencida',renew_7:'Próximos 7 días',renew_30:'Próximos 30 días',scheduled:'Programada',active:'Vigente',external:'Convenio externo',review:'Revisar acceso',no_membership:'Sin membresía',cancelled:'Cancelada'};
  const risk = {no_history:'Sin historial',no_visit_14:'Sin visita 14+ días',attendance_drop:'Menos visitas'};
  const safe = v => String(v ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmt = v => v ? new Date(v+'T12:00:00').toLocaleDateString('es-MX',{day:'numeric',month:'short',year:'numeric'}):'Sin fecha';
  const addDays = (d,n) => {const x=new Date(d+'T00:00:00Z');x.setUTCDate(x.getUTCDate()+n);return x.toISOString().slice(0,10);};
  const viablePlan = p => p && Number.isInteger(Number(p.duration_days)) && Number(p.duration_days)>0 && Number(p.duration_days)<=3660 && ['unlimited','weekly_frequency','class_pack'].includes(p.access_type) && (p.access_type!=='class_pack'||Number(p.included_classes)>0);
  function canRenew(m) {
    return m.channel==='hubmind' && !m.scheduled_membership_id && ['active','expired','renew_7','renew_30','expires_today','pack_empty'].includes(m.renewal_status) &&
      (!m.currently_valid || Boolean(m.expires_at) || (m.access_type==='class_pack'&&m.credit_balance!=null&&Number(m.credit_balance)<=0));
  }
  function preview(m,p,today) {
    if(!canRenew(m)||!viablePlan(p))return null;
    const exhausted=m.access_type==='class_pack'&&m.credit_balance!=null&&Number(m.credit_balance)<=0;
    const start=m.currently_valid&&!exhausted ? addDays(m.expires_at,1):today;
    return {start,end:addDays(start,Number(p.duration_days)-1)};
  }
  const states=new WeakMap();
  let activeDialog=null;
  const requestKey=(member,plan)=>'hm-renewal:'+Auth.getUser()?.id+':'+member.user_id+':'+(member.membership_id||'none')+':'+plan.id;
  function requestId(key) {
    try {
      let value=sessionStorage.getItem(key);
      if(!value){value=crypto.randomUUID();sessionStorage.setItem(key,value);}
      return value;
    }catch {return crypto.randomUUID();}
  }
  function clearRequest(key){try{sessionStorage.removeItem(key);}catch{}}
  async function mount(host) {
    if(!host||!['master_admin','admin','sales'].includes(state.role))return;
    const generation=Symbol();
    states.set(host,generation);
    host.innerHTML='<div class="renewal-shell"><p>Cargando renovación y retención…</p></div>';
    try{
      const org=await sbReq('POST','rpc/current_organization_id',{});
      if(typeof org!=='string'||!org)throw new Error('Organización no disponible');
      const [data,plans]=await Promise.all([
        sbReq('POST','rpc/membership_recovery_dashboard_v1',{}),
        sbReq('GET','membership_plans?select=id,name,access_type,duration_days,included_classes,default_price&is_active=eq.true&organization_id=eq.'+encodeURIComponent(org)+'&order=name.asc')
      ]);
      if(states.get(host)!==generation)return;
      if(!data||!Array.isArray(data.members)||!data.metrics||!Array.isArray(plans))throw new Error('Respuesta incompleta del motor');
      render(host,data,plans.filter(viablePlan));
    }catch(err){
      if(states.get(host)!==generation)return;
      host.innerHTML='<div class="renewal-shell"><strong>Renewal Command Center</strong><p role="alert">'+safe(err.message||'No se pudo cargar el panel')+'</p><button type="button" class="btn-secondary" data-renew-retry>Reintentar</button></div>';
      host.querySelector('[data-renew-retry]').onclick=()=>mount(host);
    }
  }
  function render(host,data,plans){
    const m=data.metrics;
    const count=k=>Number(m[k]||0);
    host.innerHTML=`<section class="renewal-shell">
      <header class="renewal-head"><div><div class="renewal-kicker">HUB MIND / RETENCIÓN</div><h3>Renewal Command Center</h3><p>Vigencia real · pagos confirmados · riesgo de abandono</p></div><button class="btn-secondary" data-renew-refresh type="button"><i class="ti ti-refresh"></i> Actualizar</button></header>
      <div class="renewal-kpis">${[['expires_today','Vencen hoy'],['renew_7','Renuevan ≤7d'],['expired','Vencidas'],['pack_empty','Sin créditos'],['scheduled','Programadas'],['at_risk','En riesgo']].map(([k,l])=>`<button type="button" data-renew-status="${k}" class="renewal-kpi"><small>${l}</small><strong>${count(k)}</strong></button>`).join('')}</div>
      <div class="renewal-filters"><input type="search" class="field-input" data-renew-search placeholder="Buscar atleta o plan" aria-label="Buscar atleta o plan"/><select data-renew-filter class="field-input" aria-label="Filtrar renovaciones"><option value="attention">Requieren acción</option><option value="all">Todos</option><option value="at_risk">Riesgo de abandono</option>${Object.entries(labels).map(([k,v])=>`<option value="${k}">${safe(v)}</option>`).join('')}</select></div>
      <div class="renewal-list" data-renew-list></div><small data-renew-count class="renewal-count"></small>
    </section>`;
    const filter=host.querySelector('[data-renew-filter]'),search=host.querySelector('[data-renew-search]'),list=host.querySelector('[data-renew-list]');
    function paint(){
      const q=search.value.trim().toLowerCase();
      const rows=data.members.filter(x=>{
        const status=x.renewal_status;
        const attention=['expires_today','pack_empty','expired','renew_7','renew_30','review','no_membership'].includes(status)||(x.channel==='hubmind'&&risk[x.attendance_risk]);
        const ok=filter.value==='all'||(filter.value==='attention'&&attention)||(filter.value==='at_risk'&&x.channel==='hubmind'&&risk[x.attendance_risk])||(filter.value==='renew_7'&&x.channel==='hubmind'&&x.currently_valid&&!x.scheduled_membership_id&&x.days_to_expiry!=null&&x.days_to_expiry>=0&&x.days_to_expiry<=7)||status===filter.value;
        return ok&&(!q||[x.full_name,x.plan_name,x.channel].join(' ').toLowerCase().includes(q));
      });
      list.innerHTML=rows.length?rows.map(x=>`<article class="renewal-row"><div class="renewal-person"><strong>${safe(x.full_name||'Atleta')}</strong><small>${safe(x.plan_name||x.channel||'Sin plan')} · ${x.expires_at?'vence '+safe(fmt(x.expires_at)):'sin vencimiento'}${x.access_type==='class_pack'&&x.credit_balance!=null?' · '+Number(x.credit_balance)+' clases':''}</small>${x.scheduled_starts_at?`<small class="renewal-scheduled">Próximo acceso: ${safe(fmt(x.scheduled_starts_at))}</small>`:''}${risk[x.attendance_risk]?`<small>${safe(risk[x.attendance_risk])}</small>`:''}</div><div class="renewal-action"><span class="renewal-badge ${['expired','expires_today','pack_empty'].includes(x.renewal_status)?'urgent':''}">${safe(labels[x.renewal_status]||'Revisar')}</span>${canRenew(x)&&plans.length?`<button type="button" data-renew-user="${safe(x.user_id)}" class="save-btn"><i class="ti ti-credit-card"></i> Renovar</button>`:''}</div></article>`).join(''):'<div class="renewal-empty">Sin atletas para este filtro.</div>';
      host.querySelector('[data-renew-count]').textContent=rows.length+' atletas';
      list.querySelectorAll('[data-renew-user]').forEach(btn=>btn.onclick=()=>{const row=data.members.find(x=>x.user_id===btn.dataset.renewUser);if(row)openPayment(row,plans,data.as_of,host);});
    }
    search.oninput=paint;filter.onchange=paint;
    host.querySelector('[data-renew-refresh]').onclick=()=>mount(host);
    host.querySelectorAll('[data-renew-status]').forEach(btn=>btn.onclick=()=>{filter.value=btn.dataset.renewStatus;paint();});
    paint();
  }
  function openPayment(member,plans,today,host){
    if(activeDialog||!canRenew(member))return;
    const d=document.createElement('dialog');d.className='renewal-dialog';d.setAttribute('aria-label','Confirmar renovación');
    const preferred=plans.find(p=>p.id===member.plan_id);
    d.innerHTML=`<form><h3>Confirmar renovación</h3><p>${safe(member.full_name||'Atleta')}</p><label>Plan<select required name="plan" class="field-input"><option value="">Selecciona plan</option>${plans.map(p=>`<option value="${safe(p.id)}" ${p.id===preferred?.id?'selected':''}>${safe(p.name)} · ${Number(p.duration_days)} días</option>`).join('')}</select></label><div class="renewal-preview" data-preview></div><label>Monto recibido (MXN)<input required type="number" name="amount" min="0.01" max="99999999" step="0.01" class="field-input" placeholder="0.00"/></label><label>Método<select required name="method" class="field-input"><option value="">Selecciona método</option><option value="cash">Efectivo</option><option value="card">Tarjeta</option><option value="transfer">Transferencia</option><option value="other">Otro</option></select></label><label>Referencia (opcional)<input name="reference" maxlength="250" class="field-input" placeholder="Referencia del pago"/></label><label class="renewal-confirm"><input required type="checkbox" name="received"/> Confirmo que el pago ya fue recibido. Se registrará un ingreso en Finanzas.</label><div class="renewal-error" role="alert" hidden></div><div class="modal-actions"><button type="button" class="btn-secondary" data-cancel>Cancelar</button><button type="submit" class="save-btn">Confirmar pago</button></div></form>`;
    document.body.append(d);activeDialog=d;
    const f=d.querySelector('form'),save=f.querySelector('[type=submit]'),cancel=f.querySelector('[data-cancel]'),error=f.querySelector('[role=alert]');
    let busy=false;
    function dates(){const p=plans.find(x=>x.id===f.elements.plan.value);const period=preview(member,p,today);f.querySelector('[data-preview]').textContent=period?`Vigencia prevista: ${fmt(period.start)} – ${fmt(period.end)}`:'Selecciona un plan con duración definida.';}
    f.elements.plan.onchange=dates;dates();cancel.onclick=()=>{if(!busy)d.close();};d.addEventListener('cancel',e=>{if(busy)e.preventDefault();});d.addEventListener('close',()=>{activeDialog=null;d.remove();});
    f.onsubmit=async e=>{
      e.preventDefault();if(busy||!f.reportValidity())return;
      const plan=plans.find(x=>x.id===f.elements.plan.value),amount=Number(f.elements.amount.value),method=f.elements.method.value;
      if(!preview(member,plan,today)||!Number.isFinite(amount)||amount<=0||!['cash','card','transfer','other'].includes(method)||!f.elements.received.checked)return;
      const key=requestKey(member,plan),id=requestId(key);
      busy=true;save.disabled=true;cancel.disabled=true;save.textContent='Confirmando…';error.hidden=true;
      Array.from(f.elements).filter(x=>x!==save&&x!==cancel).forEach(x=>x.disabled=true);
      try{
        const result=await sbReq('POST','rpc/membership_confirm_renewal_v1',{p_user_id:member.user_id,p_plan_id:plan.id,p_expected_membership_id:member.membership_id||null,p_amount:amount,p_payment_method:method,p_reference:f.elements.reference.value.trim()||null,p_request_id:id});
        if(!result?.ok||!result.transaction_id)throw new Error('No se pudo confirmar la operación. Reintenta con los mismos datos.');
        clearRequest(key);d.close();showToast('✓ Pago registrado · '+fmt(result.starts_at)+' a '+fmt(result.expires_at),4000);
        if(state.view==='members')await renderMembers();else await mount(host);
        await RetentionTasksUI.mount();
      }catch(err){error.textContent=(err.message||'No se pudo confirmar')+' · Si el resultado es incierto, reintenta con los mismos datos.';error.hidden=false;}
      finally{busy=false;save.disabled=false;cancel.disabled=false;save.textContent='Confirmar pago';Array.from(f.elements).filter(x=>x!==save&&x!==cancel).forEach(x=>x.disabled=false);}
    };
    d.showModal();
  }
  return {mount,canRenew,preview,viablePlan};
})();
if(typeof module!=='undefined')module.exports=RenewalUI;
