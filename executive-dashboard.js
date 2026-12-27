// HUB MIND | Executive dashboard. No underlying business records are persisted here.
const ExecutiveDashboard = (() => {
  let host=null, identity=null, generation=0, range=null;
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const nf=new Intl.NumberFormat('es-MX',{maximumFractionDigits:1});
  const num=v=>v==null||v===''||!Number.isFinite(Number(v))?'—':nf.format(Number(v));
  const pct=(n,d)=>Number(d)>0?num(Number(n)*100/Number(d))+'%':'—';
  const money=(v,c)=>{try{return new Intl.NumberFormat('es-MX',{style:'currency',currency:c}).format(Number(v));}catch{return num(v)+' '+esc(c);}};
  const titleCase=v=>String(v??'').replace(/_/g,' ').replace(/^./,x=>x.toUpperCase());
  const discipline=v=>({crossfit:'CrossFit',hyrox:'HYROX',athx:'ATHX',strength:'Strength Lab',openbox:'Open Gym',openbox_hyrox:'Open Gym (HYROX)',sin_clasificar:'Sin clasificar'}[v]||titleCase(v));
  const stage=v=>({new:'Nuevo',contacted:'Contactado',qualified:'Calificado',trial_scheduled:'Prueba agendada',trial_completed:'Prueba realizada',won:'Ganado',lost:'Perdido'}[v]||titleCase(v));
  const dateFormatter=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Mexico_City',year:'numeric',month:'2-digit',day:'2-digit'});
  function localDate(now=new Date()){const p=Object.fromEntries(dateFormatter.formatToParts(now).map(x=>[x.type,x.value]));return p.year+'-'+p.month+'-'+p.day;}
  function shift(d,n){const t=new Date(d+'T00:00:00Z');t.setUTCDate(t.getUTCDate()+n);return t.toISOString().slice(0,10);}
  function rangeFor(preset,today=localDate()){
    return {from:preset==='month'?today.slice(0,7)+'-01':shift(today,preset==='30'?-29:-6),to:today,preset};
  }
  function validRange(from,to,today=localDate()){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to)||from>to||to>today)return false;
    const a=Date.parse(from+'T00:00:00Z'),b=Date.parse(to+'T00:00:00Z');
    return Number.isFinite(a)&&Number.isFinite(b)&&new Date(a).toISOString().slice(0,10)===from&&new Date(b).toISOString().slice(0,10)===to&&b-a<=365*86400000;
  }
  const shortDate=d=>{const a=String(d||'').split('-');return a.length===3?a[2]+'/'+a[1]:'';};
  const list=v=>Array.isArray(v)?v:[];
  const tile=(label,v,note='',i='')=>'<article class="ex-kpi"><div class="ex-kpi-top"><span>'+esc(label)+'</span>'+(i?'<i class="ti ti-'+i+'" aria-hidden="true"></i>':'')+'</div><strong>'+esc(v)+'</strong>'+(note?'<small>'+esc(note)+'</small>':'')+'</article>';
  const section=(title,desc,html,cls='')=>'<section class="ex-card '+cls+'"><header><h3>'+esc(title)+'</h3>'+(desc?'<p>'+esc(desc)+'</p>':'')+'</header>'+html+'</section>';
  function bars(daily){
    let groups=list(daily).map(d=>({day:d.day,confirmed:Number(d.confirmed)||0,pending:Number(d.pending)||0}));
    if(groups.length>31){let a=[];for(let i=0;i<groups.length;i+=7){const g=groups.slice(i,i+7);a.push({day:g[0].day,last:g[g.length-1].day,confirmed:g.reduce((s,x)=>s+x.confirmed,0),pending:g.reduce((s,x)=>s+x.pending,0)});}groups=a;}
    if(!groups.length)return '<p class="ex-empty">No hay datos para el periodo.</p>';
    const max=Math.max(1,...groups.map(d=>d.confirmed+d.pending));
    return '<div class="ex-chart-legend"><span><i></i>Confirmadas</span><span><i class="ex-pending"></i>Pendientes</span></div><div class="ex-chart-scroll"><div class="ex-bars" style="--cols:'+groups.length+'">'+groups.map(d=>{
      const label=shortDate(d.day)+(d.last?'–'+shortDate(d.last):'');const caption=label+': '+d.confirmed+' confirmadas; '+d.pending+' pendientes';
      return '<div class="ex-bar-item" title="'+esc(caption)+'" aria-label="'+esc(caption)+'"><div class="ex-bar-track"><div class="ex-bar-stack" style="height:'+((d.confirmed+d.pending)/max*100)+'%"><span style="flex:'+d.pending+'" class="ex-pending"></span><span style="flex:'+d.confirmed+'" class="ex-confirmed"></span></div></div><strong>'+num(d.confirmed+d.pending)+'</strong><small>'+esc(label)+'</small></div>';
    }).join('')+'</div></div>';
  }
  function breakdown(rows,labelKey,valueKey,formatter){
    if(!rows.length)return '<p class="ex-empty">Sin registros en este periodo.</p>';
    const max=Math.max(1,...rows.map(r=>Number(r[valueKey])||0));
    return '<div class="ex-breakdown">'+rows.map(r=>'<div><div class="ex-break-label"><span>'+esc(formatter(r[labelKey]))+'</span><strong>'+num(r[valueKey])+'</strong></div><div class="ex-progress"><span style="width:'+Math.max(0,Math.min(100,Number(r[valueKey])/max*100))+'%"></span></div></div>').join('')+'</div>';
  }
  function demand(rows){
    const sorted=list(rows).slice().sort((a,b)=>(Number(b.attendance)||0)/Math.max(1,Number(b.scheduled)||0)-(Number(a.attendance)||0)/Math.max(1,Number(a.scheduled)||0));
    if(!sorted.length)return '<p class="ex-empty">No hay franjas regulares registradas.</p>';
    const table=items=>'<div class="ex-table-scroll"><table><thead><tr><th>Disciplina</th><th>Hora</th><th>Asistencias</th><th>Sesiones</th><th>Promedio</th></tr></thead><tbody>'+items.map(d=>'<tr><td>'+esc(discipline(d.discipline))+'</td><td>'+esc(String(d.start_time||'').slice(0,5))+'</td><td>'+num(d.attendance)+'</td><td>'+num(d.scheduled)+'</td><td>'+num(Number(d.attendance)/Math.max(1,Number(d.scheduled)))+'</td></tr>').join('')+'</tbody></table></div>';
    return table(sorted.slice(0,8))+(sorted.length>8?'<details><summary>Ver '+(sorted.length-8)+' franjas más</summary>'+table(sorted.slice(8))+'</details>':'');
  }
  function bookings(rows){
    if(!list(rows).length)return '<p class="ex-empty">No hay sesiones reservables materializadas en este periodo.</p>';
    return '<div class="ex-bookings">'+rows.map(b=>'<div><div class="ex-break-label"><span>'+esc(discipline(b.service))+' <small>· '+num(b.sessions)+' sesiones</small></span><strong>'+pct(b.booked,b.capacity)+'</strong></div><div class="ex-progress"><span style="width:'+Math.max(0,Math.min(100,Number(b.capacity)>0?Number(b.booked)/Number(b.capacity)*100:0))+'%"></span></div><small>'+num(b.booked)+' reservas de '+num(b.capacity)+' plazas · '+num(b.attended)+' asistidas</small></div>').join('')+'</div>';
  }
  function financial(data,role){
    if(role!=='master_admin'||!Array.isArray(data))return '';
    if(!data.length)return section('Finanzas','Movimientos confirmados (caja).','<p class="ex-empty">Sin movimientos confirmados en el periodo.</p>');
    return section('Finanzas','Movimientos confirmados (caja), separados por moneda.',data.map(f=>'<div class="ex-finance-group"><h4>'+esc(f.currency)+'</h4><div class="ex-grid ex-three">'+tile('Ingresos',money(f.income,f.currency),'','arrow-down-left')+tile('Gastos',money(f.expense,f.currency),'','arrow-up-right')+tile('Flujo neto',money(f.net,f.currency),num(f.transactions)+' movimientos','wallet')+'</div></div>').join(''));
  }
  function content(data,role){
    if(!data||data.version!==1||!data.operations||!data.memberships||!data.commercial)throw new Error('Respuesta incompleta del dashboard');
    const o=data.operations,m=data.memberships,c=data.commercial;
    const delta=Number(o.previous_confirmed)>0?num((Number(o.confirmed)-Number(o.previous_confirmed))*100/Number(o.previous_confirmed))+'% vs periodo anterior':'Sin base de comparación';
    let out='<div class="ex-grid ex-four">'+tile('Asistencias confirmadas',num(o.confirmed),delta,'scan')+tile('Atletas únicos',num(o.unique_athletes),'Con asistencia confirmada','users')+tile('Socios activos',num(m.active_members),'Al '+data.as_of,'id')+tile('Leads nuevos',num(c.new_leads),'Del periodo','user-plus')+'</div>';
    out+='<div class="ex-status"><span><b>'+num(o.checkins)+'</b> check-ins</span><span><b>'+num(o.pending)+'</b> pendientes</span><span><b>'+pct(o.confirmed,o.checkins)+'</b> confirmados</span>'+(Number(o.unknown_status)>0?'<span><b>'+num(o.unknown_status)+'</b> sin estado</span>':'')+'</div>';
    out+='<div class="ex-grid ex-main-grid">'+section('Asistencias','Evolución por día; por semana si el rango supera 31 días.',bars(o.daily))+section('Participación','Asistencias confirmadas por disciplina.',breakdown(list(o.disciplines),'discipline','attendance',discipline))+'</div>';
    out+=section('Demanda de clases regulares','Promedio de asistencias por franja programada; no es porcentaje de ocupación.',demand(o.regular_demand));
    out+=section('Ocupación de reservas','Solo sesiones materializadas no bloqueadas; incluye confirmadas, asistidas y no-shows.',bookings(o.reservations));
    out+='<div class="ex-grid ex-main-grid">'+section('Membresías','Estado actual, independientemente del periodo seleccionado.','<div class="ex-grid ex-two">'+tile('Vencen en 7 días',num(m.expiring_7d))+tile('Paquetes agotados',num(m.empty_packages))+tile('Paquetes saldo negativo',num(m.negative_packages))+tile('Pendientes con débito',num(m.pending_with_net_debit),'En el periodo')+'</div><p class="ex-footnote">Check-ins con débito neto mayor a uno en el periodo: '+num(m.checkins_net_debit_over_one)+'</p>')+section('CRM comercial','Cohorte: leads creados en el periodo y su etapa actual.','<div class="ex-grid ex-two">'+tile('Conversión de cohorte',pct(c.cohort_won,c.new_leads),num(c.cohort_won)+' ganados')+tile('Seguimientos vencidos',num(c.overdue_followups),num(c.open_leads)+' leads abiertos ahora')+'</div>'+breakdown(list(c.funnel),'stage','total',stage))+'</div>';
    return out+financial(data.finance,role);
  }
  function clear(){generation++;if(host)host.replaceChildren();host=null;identity=null;range=null;}
  function mount(root,role){
    if(!root||!['master_admin','admin'].includes(role)){clear();return;}
    const user=Auth.getUser()?.id;
    if(!user){clear();return;}
    const key=user+':'+role;
    if(host===root&&identity===key)return;
    clear();host=root;identity=key;range=rangeFor('month');
    root.innerHTML='<div class="ex-shell"><header class="ex-hero"><div><h2>Panel ejecutivo</h2><p>Operación de Hub Mind · '+(role==='master_admin'?'Admin Maestro':'Admin')+'</p></div><button class="ex-refresh" type="button" data-ex="refresh" aria-label="Actualizar indicadores"><i class="ti ti-refresh"></i> Actualizar</button></header><div class="ex-filter"><div class="ex-presets" aria-label="Periodo"><button type="button" data-preset="7">7 días</button><button type="button" data-preset="30">30 días</button><button type="button" data-preset="month">Este mes</button></div><form class="ex-range"><label>Desde<input type="date" name="from" required></label><label>Hasta<input type="date" name="to" required></label><button type="submit">Aplicar</button></form></div><p class="ex-period" data-ex="period" aria-live="polite"></p><div data-ex="result" aria-live="polite"></div></div>';
    const form=root.querySelector('form'),from=form.elements.from,to=form.elements.to,period=root.querySelector('[data-ex="period"]'),result=root.querySelector('[data-ex="result"]');
    function sync(){from.value=range.from;to.value=range.to;from.max=to.max=localDate();root.querySelectorAll('[data-preset]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.preset===range.preset)));}
    async function refresh(){
      const seq=++generation,requested={...range};
      if(!validRange(requested.from,requested.to)){result.innerHTML='<p class="ex-error">Selecciona un rango válido, de hasta 366 días y sin fechas futuras.</p>';return;}
      period.textContent=requested.from+' — '+requested.to+' · horario de Ciudad de México';
      result.innerHTML='<p class="ex-loading"><i class="ti ti-loader-2"></i> Cargando indicadores…</p>';
      try{
        const org=await sbReq('POST','rpc/current_organization_id',{});
        if(!org)throw new Error('Organización no disponible');
        const data=await sbReq('POST','rpc/executive_dashboard_v1',{p_org:org,p_from:requested.from,p_to:requested.to});
        if(seq!==generation||host!==root||identity!==key||Auth.getUser()?.id!==user)return;
        result.innerHTML=content(data,role);
      }catch(e){
        if(seq!==generation||host!==root||identity!==key)return;
        console.warn('[ExecutiveDashboard]',e?.message||e);
        result.innerHTML='<p class="ex-error">No se pudieron cargar los indicadores. El resto del panel sigue disponible. Intenta actualizar.</p>';
      }
    }
    root.querySelectorAll('[data-preset]').forEach(b=>b.addEventListener('click',()=>{range=rangeFor(b.dataset.preset);sync();refresh();}));
    form.addEventListener('submit',e=>{e.preventDefault();if(!validRange(from.value,to.value)){generation++;result.innerHTML='<p class="ex-error">Selecciona un rango válido, de hasta 366 días y sin fechas futuras.</p>';return;}range={from:from.value,to:to.value,preset:'custom'};sync();refresh();});
    root.querySelector('[data-ex="refresh"]').addEventListener('click',refresh);
    sync();refresh();
  }
  return {localDate,rangeFor,validRange,content,mount,clear};
})();
