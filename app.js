// app.js — HUB MIND WOD App v4
// Structure: Day → Classes → Sections

const MONTHS = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
const DAYS   = ['Dom','Lun','Mar','Mié','Jue','Vie','Sáb'];
const MODE_LABELS = { stopwatch:'Cronómetro', countdown:'Temporizador', emom:'EMOM', tabata:'Tabata', intervals:'Intervalos' };

const CLASSES = [
  { id: 'crossfit',     label: 'CrossFit',         color: 'blue'   },
  { id: 'hyrox',        label: 'HYROX',             color: 'yellow' },
  { id: 'athx',         label: 'ATHX',              color: 'orange' },
  { id: 'strength',     label: 'Strength Lab',      color: 'purple' },
  { id: 'openbox_hyrox',label: 'Open Gym (HYROX)',  color: 'orange' },
  { id: 'openbox',      label: 'Open Gym',          color: 'green'  },
];

// ---- STATE ----
const state = {
  view: 'calendar',
  curYear:  new Date().getFullYear(),
  curMonth: new Date().getMonth(),
  selectedDate: null,
  selectedClass: { cal: 'crossfit', today: 'crossfit' },
  // wods[dateKey] = { crossfit: [...sections], hyrox: [...sections], ... }
  wods: {},
  history: [],
  isDark: true,
  loadedMonths: new Set(),
  role: 'coach',
  // Projection
  projClasses: [],   // active classes for the day
  projClassIdx: 0,
  projSections: [],
  projSectionIdx: 0,
  projDateKey: null,
};

const today    = new Date();
const todayKey = fmtKey(today.getFullYear(), today.getMonth(), today.getDate());

// ---- SESSION HARDENING ----
// Supabase rota el refresh token. Si timer + foreground + interacción intentan
// renovarlo al mismo tiempo, una petición puede invalidar a la otra.
// Serializamos todos los refresh para mantener una sola sesión estable.
{
  const originalRefreshSession = Auth.refreshSession.bind(Auth);
  let refreshInFlight = null;

  Auth.refreshSession = async function() {
    if (refreshInFlight) return refreshInFlight;
    refreshInFlight = originalRefreshSession();
    try {
      return await refreshInFlight;
    } finally {
      refreshInFlight = null;
    }
  };
}

// ---- UTILS ----
function autoResize(textarea) {
  textarea.style.height = 'auto';
  textarea.style.height = textarea.scrollHeight + 'px';
}
function fmtKey(y, m, d) { return `${y}-${String(m+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`; }
function fmtMonthKey(y, m) { return `${y}-${String(m+1).padStart(2,'0')}`; }
function fmtDateLabel(k) {
  return new Date(k + 'T12:00:00').toLocaleDateString('es-MX', { weekday:'long', day:'numeric', month:'long' });
}
function el(id) { return document.getElementById(id); }
function uid()  { return Math.random().toString(36).slice(2, 9); }
function escHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function getClassInfo(id) { return CLASSES.find(c => c.id === id) || CLASSES[0]; }

function setSyncState(s) {
  const dot = el('sync-dot');
  dot.className = 'sync-dot' + (s === 'syncing' ? ' syncing' : s === 'error' ? ' error' : '');
}
function showToast(msg, ms = 2200) {
  const t = el('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), ms);
}

// ---- THEME ----
function initTheme() {
  const saved = localStorage.getItem('hm-theme');
  state.isDark = saved !== 'light';
  document.body.dataset.theme = state.isDark ? 'dark' : 'light';
  el('theme-toggle').innerHTML = `<i class="ti ti-${state.isDark ? 'sun' : 'moon'}"></i>`;
}
function toggleTheme() {
  state.isDark = !state.isDark;
  document.body.dataset.theme = state.isDark ? 'dark' : 'light';
  el('theme-toggle').innerHTML = `<i class="ti ti-${state.isDark ? 'sun' : 'moon'}"></i>`;
  localStorage.setItem('hm-theme', state.isDark ? 'dark' : 'light');
}


function showPassModal() {
  const modal = el('pass-modal');
  if (!modal) return;

  el('new-password').value = '';
  el('confirm-password').value = '';
  el('pass-error').classList.add('hidden');
  modal.classList.remove('hidden');

  setTimeout(() => el('new-password')?.focus(), 50);
}

// ---- ROLE ACCESS ----
const STAFF_ROLE_LABELS = {
  master_admin: 'Admin Maestro',
  admin: 'Admin',
  coach: 'Coach',
  sales: 'Ventas',
  atleta: 'Atleta',
};

const ROLE_ALLOWED_VIEWS = {
  // Admin Maestro: acceso total de operación de la organización.
  master_admin: new Set(['dashboard-admin','calendar','today','classes','checkins','bookings','members','reports','finance','crm','leaderboard-admin','history','hyrox-race','competitions']),

  // Admin: entrenamiento + operación + CRM. No es el rol máximo.
  admin: new Set(['dashboard-admin','calendar','today','classes','checkins','bookings','members','reports','crm','leaderboard-admin','history','hyrox-race','competitions']),

  // Coach: entrenamiento y operación deportiva. NO ve CRM.
  coach: new Set(['calendar','today','classes','checkins','bookings','leaderboard-admin','history','hyrox-race','competitions']),

  // Sales: solamente CRM.
  sales: new Set(['crm']),

  // Miembro: usa la app de atleta.
  atleta: new Set([]),
};

function canCreateRole(actorRole, targetRole) {
  return actorRole === 'master_admin' || (['admin','coach'].includes(actorRole) && targetRole === 'atleta');
}
function canChangeMemberRole(actorRole) {
  return actorRole === 'master_admin';
}
function configureCreateUserRoles() {
  const select = el('cu-role');
  if (!select) return;
  const allowed = state.role === 'master_admin'
    ? ['atleta','coach','sales','admin','master_admin'] : ['atleta'];
  select.innerHTML = allowed.map(role => `<option value="${role}">${STAFF_ROLE_LABELS[role]}</option>`).join('');
  select.value = 'atleta';
  select.disabled = state.role !== 'master_admin';
}
function canRoleAccessView(role, view) {
  return ROLE_ALLOWED_VIEWS[role]?.has(view) || false;
}

function configureStaffNavigation(role) {
  [...document.querySelectorAll('.nav-tab')].forEach(tab => {
    tab.style.display = canRoleAccessView(role, tab.dataset.view) ? '' : 'none';
  });

  const createUserBtn = el('create-user-btn');
  if (createUserBtn) {
    createUserBtn.style.display = ['master_admin','admin','coach'].includes(role) ? '' : 'none';
  }

}

function defaultViewForRole(role) {
  if (role === 'sales') return 'crm';
  return 'calendar';
}

function canEditTraining(role = state.role) {
  return ['master_admin','admin','coach'].includes(role);
}

// ---- VIEW ----
function showView(v) {
  // Defensa adicional de UX. La seguridad real sigue estando en RLS/Edge Functions.
  if (state.role && !canRoleAccessView(state.role, v)) {
    const fallback = defaultViewForRole(state.role);
    if (v !== fallback && canRoleAccessView(state.role, fallback)) return showView(fallback);
    return;
  }
  if(v !== 'dashboard-admin' && typeof ExecutiveDashboard !== 'undefined') ExecutiveDashboard.clear();
  state.view = v;
  document.querySelectorAll('.view').forEach(s => s.classList.remove('active'));
  el(`view-${v}`).classList.add('active');
  document.querySelectorAll('.nav-tab').forEach(b => b.classList.toggle('active', b.dataset.view === v));
  if (v === 'today')            renderDay('today', todayKey);
  if (v === 'classes') renderClasses();
  if (v === 'history')          renderHistory();
  if (v === 'leaderboard-admin') renderGlobalLeaderboard('view-leaderboard-admin');
  if (v === 'checkins') renderCheckins();
  if (v === 'bookings') BookingUI.render('booking-staff',true);
  if (v === 'dashboard-admin') renderAdminDashboard();
  if (v === 'members') renderMembers();
  if (v === 'reports') { renderReports(); window.refreshReportExportPermissions?.(); }
  if (v === 'finance') FinanceUI.render();
  if (v === 'crm') { renderCRM(); RetentionTasksUI.mount(el('crm-member-retention')); RenewalUI.mount(el('crm-membership-renewal')); window.InstagramInbox?.render(); }
  if (v === 'competitions') CompetitionControl.render('competition-admin');
  if (v === 'hyrox-race') RaceControl.render('race-control-admin');
}

// ---- SUPABASE LOAD ----
async function loadMonth(y, m) {
  const key = fmtMonthKey(y, m);
  if (state.loadedMonths.has(key)) return;
  setSyncState('syncing');
  try {
    const data = await WodAPI.getMonth(key);
    Object.assign(state.wods, data);
    state.loadedMonths.add(key);
    setSyncState('ok');
  } catch { setSyncState('error'); }
}

// ---- CALENDAR ----
async function renderCalendar() {
  await loadMonth(state.curYear, state.curMonth);
  el('cal-month-label').textContent = `${MONTHS[state.curMonth]} ${state.curYear}`;
  const grid = el('cal-grid');
  grid.innerHTML = '';
  DAYS.forEach(d => {
    const h = document.createElement('div');
    h.className = 'cal-day-name';
    h.textContent = d;
    grid.appendChild(h);
  });
  const firstDay  = new Date(state.curYear, state.curMonth, 1).getDay();
  const daysInMon = new Date(state.curYear, state.curMonth + 1, 0).getDate();
  const prevDays  = new Date(state.curYear, state.curMonth, 0).getDate();
  for (let i = firstDay - 1; i >= 0; i--) {
    const pm = state.curMonth === 0 ? 11 : state.curMonth - 1;
    const py = state.curMonth === 0 ? state.curYear - 1 : state.curYear;
    addCalDay(grid, prevDays - i, py, pm, true);
  }
  for (let d = 1; d <= daysInMon; d++) addCalDay(grid, d, state.curYear, state.curMonth, false);
  const rem = (7 - ((firstDay + daysInMon) % 7)) % 7;
  for (let i = 1; i <= rem; i++) {
    const nm = state.curMonth === 11 ? 0 : state.curMonth + 1;
    const ny = state.curMonth === 11 ? state.curYear + 1 : state.curYear;
    addCalDay(grid, i, ny, nm, true);
  }
}

function addCalDay(grid, d, y, m, other) {
  const key     = fmtKey(y, m, d);
  const isToday = key === todayKey;
  const isSel   = key === state.selectedDate;
  const cell    = document.createElement('div');
  cell.className = 'cal-day' + (other ? ' other-month' : '') + (isToday ? ' today' : '') + (isSel ? ' selected' : '');
  const num = document.createElement('div'); num.className = 'cal-day-num'; num.textContent = d;
  cell.appendChild(num);
  const dayData = state.wods[key];
  if (dayData) {
    const dots = document.createElement('div'); dots.className = 'cal-wods';
    CLASSES.forEach(cls => {
      const secs = dayData[cls.id];
      if (secs && secs.length) {
        const dot = document.createElement('div');
        dot.className = `cal-wod-dot ${cls.color}`;
        dot.textContent = cls.label;
        dots.appendChild(dot);
      }
    });
    if (dots.children.length) cell.appendChild(dots);
  }
  cell.addEventListener('click', () => {
    if (other) { state.curYear = y; state.curMonth = m; renderCalendar(); }
    selectDay(y, m, d);
  });

  // Drag & drop para staff de training
  if (canEditTraining()) {
    const hasWod = state.wods[key] && Object.values(state.wods[key]).some(secs => secs && secs.length);

    if (hasWod) {
      cell.draggable = true;
      cell.classList.add('cal-day-draggable');

      cell.addEventListener('dragstart', e => {
        state.dragSourceKey = key;
        cell.classList.add('cal-day-dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', key);
      });

      cell.addEventListener('dragend', () => {
        cell.classList.remove('cal-day-dragging');
        document.querySelectorAll('.cal-day-dragover').forEach(el => el.classList.remove('cal-day-dragover'));
      });
    }

    cell.addEventListener('dragover', e => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (state.dragSourceKey && state.dragSourceKey !== key) {
        cell.classList.add('cal-day-dragover');
      }
    });

    cell.addEventListener('dragleave', () => {
      cell.classList.remove('cal-day-dragover');
    });

    cell.addEventListener('drop', async e => {
      e.preventDefault();
      cell.classList.remove('cal-day-dragover');
      const sourceKey = state.dragSourceKey;
      if (!sourceKey || sourceKey === key) return;

      await moveWodDay(sourceKey, key);
    });
  }

  grid.appendChild(cell);
}

async function moveWodDay(fromKey, toKey) {
  const fromData = state.wods[fromKey];
  if (!fromData) return;

  const toData = state.wods[toKey] || {};
  const hasDestData = Object.values(toData).some(secs => secs && secs.length);

  // Confirm if destination has data
  if (hasDestData) {
    if (!confirm(`El día ${toKey} ya tiene WODs. ¿Quieres mezclarlos con los de ${fromKey}?`)) return;
    // Merge: combine sections for each class
    for (const classId of Object.keys(fromData)) {
      if (!toData[classId]) toData[classId] = [];
      toData[classId] = [...toData[classId], ...fromData[classId]];
    }
  } else {
    // Simple move
    Object.assign(toData, fromData);
  }

  // Clear source day
  const emptyData = {};

  setSyncState('syncing');
  const [okTo, okFrom] = await Promise.all([
    WodAPI.saveDay(toKey, toData),
    WodAPI.saveDay(fromKey, emptyData),
  ]);

  if (okTo && okFrom) {
    state.wods[toKey] = toData;
    state.wods[fromKey] = emptyData;
    state.dragSourceKey = null;
    showToast(`✓ WOD movido de ${fromKey} a ${toKey}`);
    renderCalendar();
    // Update day panel if open
    if (state.selectedDate === fromKey) {
      el('day-panel').style.display = 'none';
      state.selectedDate = null;
    } else if (state.selectedDate === toKey) {
      renderDay('cal', toKey);
    }
  } else {
    showToast('Error al mover el WOD');
  }
  setSyncState(okTo && okFrom ? 'ok' : 'error');
}

function selectDay(y, m, d) {
  state.selectedDate = fmtKey(y, m, d);
  renderCalendar();
  const panel = el('day-panel');
  panel.style.display = 'block';
  el('day-panel-date').textContent = fmtDateLabel(state.selectedDate);
  renderDay('cal', state.selectedDate);
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ---- DAY RENDER (class tabs + sections) ----
function getDayData(dateKey) {
  if (!state.wods[dateKey]) state.wods[dateKey] = {};
  return state.wods[dateKey];
}
function getSections(dateKey, classId) {
  const day = getDayData(dateKey);
  if (!day[classId]) day[classId] = [];
  return day[classId];
}

function renderDay(ctx, dateKey) {
  const container = el(`day-content-${ctx}`);
  container.innerHTML = '';

  // Class tabs
  const tabsEl = document.createElement('div');
  tabsEl.className = 'class-type-tabs';
  CLASSES.forEach(cls => {
    const tab = document.createElement('button');
    tab.className = `class-type-tab ${cls.color}${state.selectedClass[ctx] === cls.id ? ' active' : ''}`;
    tab.dataset.class = cls.id;
    const secs = getSections(dateKey, cls.id);
    tab.innerHTML = `${cls.label}${secs.length ? `<span class="tab-count">${secs.length}</span>` : ''}`;
    tab.addEventListener('click', () => {
      state.selectedClass[ctx] = cls.id;
      renderDay(ctx, dateKey);
    });
    tabsEl.appendChild(tab);
  });
  container.appendChild(tabsEl);

  // Sections for selected class
  const classId = state.selectedClass[ctx];
  const sections = getSections(dateKey, classId);
  const sectionsEl = document.createElement('div');
  sectionsEl.className = 'sections-list';

  if (!sections.length) {
    sectionsEl.innerHTML = `<div class="sections-empty"><i class="ti ti-layout-list"></i><p>Sin secciones. Agrega una para empezar.</p></div>`;
  } else {
    sections.forEach((sec, idx) => {
      sectionsEl.appendChild(buildSectionCard(ctx, dateKey, classId, sec, idx));
    });
  }
  container.appendChild(sectionsEl);

  // Agregar sección: Admin Maestro / Admin / Coach
  if (canEditTraining()) {
    const addBtn = document.createElement('button');
    addBtn.className = 'add-section-btn';
    addBtn.innerHTML = '<i class="ti ti-plus"></i> Agregar sección';
    addBtn.addEventListener('click', () => addSection(ctx, dateKey, classId));
    container.appendChild(addBtn);
  }
}
// Bloque de score personal reutilizable (para atleta Y admin/coach en su propia clase)
function buildMyScoreBlock(dateKey, classId, existingScore = {}) {
  const userId = Auth.getUser()?.id;
  let selectedCategory = existingScore.category || 'rx';

  const block = document.createElement('div');
  block.className = 'score-block my-score-block';
  block.innerHTML = `
    <div class="my-score-title"><i class="ti ti-user-star"></i> Mi score</div>
    <div class="score-cat-tabs">
      <button class="score-cat-btn${selectedCategory === 'rx' ? ' active' : ''}" data-cat="rx">RX</button>
      <button class="score-cat-btn${selectedCategory === 'scaled' ? ' active' : ''}" data-cat="scaled">Scaled</button>
    </div>
    <div class="score-row">
      <input class="score-input" type="text" placeholder="Tu score (ej: 5 rondas, 12:34, 85 kg...)" value="${escHtml(existingScore.score || '')}" />
      <button class="score-save-btn">Guardar</button>
    </div>
    <button class="score-completed-btn">
      <i class="ti ti-circle-check"></i> Solo completé la clase (sin score)
    </button>
    <span class="score-saved">✓ Guardado</span>`;

  const catBtns      = block.querySelectorAll('.score-cat-btn');
  const scoreInput   = block.querySelector('.score-input');
  const scoreBtn     = block.querySelector('.score-save-btn');
  const completedBtn = block.querySelector('.score-completed-btn');
  const scoreSaved   = block.querySelector('.score-saved');

  catBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      selectedCategory = btn.dataset.cat;
      catBtns.forEach(b => b.classList.toggle('active', b.dataset.cat === selectedCategory));
    });
  });

  const flashSaved = () => { scoreSaved.classList.add('show'); setTimeout(() => scoreSaved.classList.remove('show'), 2000); };

  scoreBtn.addEventListener('click', async () => {
    const val = scoreInput.value.trim();
    if (!val) { showToast('Escribe tu score o usa "Solo completé"'); return; }
    const ok = await ScoreAPI.save(dateKey, classId, userId, val, existingScore.scoreType || null, selectedCategory, false);
    if (ok) flashSaved();
    else showToast('Error al guardar score');
  });

  completedBtn.addEventListener('click', async () => {
    const ok = await ScoreAPI.save(dateKey, classId, userId, '', existingScore.scoreType || null, selectedCategory, true);
    if (ok) { showToast('✓ Clase completada registrada'); flashSaved(); }
    else showToast('Error al registrar');
  });

  scoreInput.addEventListener('keydown', e => { if (e.key === 'Enter') scoreBtn.click(); });

  return block;
}
// ---- SECTION CARD ----
function buildSectionCard(ctx, dateKey, classId, sec, idx) {
  const card = document.createElement('div');
  card.className = 'section-card';
  const canEdit = canEditTraining();
  const mode = sec.timerMode || 'stopwatch';

  card.innerHTML = `
    <div class="section-card-header">
      <input class="section-name-input" value="${escHtml(sec.name || '')}" placeholder="Nombre (ej: MetCon, Strength...)" ${canEdit ? '' : 'readonly style="pointer-events:none"'} />
      ${canEdit ? `<button class="section-delete-btn" aria-label="Eliminar"><i class="ti ti-trash"></i></button>` : ''}
    </div>
    <textarea class="wod-editor" placeholder="Escribe el WOD aquí..." ${canEdit ? '' : 'readonly style="background:var(--surface2);cursor:default"'}>${escHtml(sec.content || '')}</textarea>
    <div class="section-timer-config">
      <div class="section-timer-label"><i class="ti ti-clock"></i> Timer</div>
      <div class="timer-modes">
        ${['stopwatch','countdown','emom','tabata','intervals'].map(m =>
          `<button class="timer-mode-btn${mode === m ? ' active' : ''}" data-mode="${m}">
            <i class="ti ti-${modeIcon(m)}"></i><br>${MODE_LABELS[m]}
          </button>`).join('')}
      </div>
      <div class="timer-fields">${renderTimerFields(mode, sec.timerConfig || {})}</div>
    </div>
    ${canEdit ? `<div class="section-footer"><span class="save-status"></span><button class="save-btn section-save-btn"><i class="ti ti-device-floppy"></i> Guardar</button></div>` : ''}`;

  // Name
  card.querySelector('.section-name-input').addEventListener('input', e => {
    getSections(dateKey, classId)[idx].name = e.target.value;
  });
  // Content
  card.querySelector('.wod-editor').addEventListener('input', e => {
    getSections(dateKey, classId)[idx].content = e.target.value;
  });
  // Timer modes
  card.querySelectorAll('.timer-mode-btn').forEach(btn => {
    if (!canEdit) {
      btn.disabled = true;
      return;
    }
    btn.addEventListener('click', () => {
      const newMode = btn.dataset.mode;
      getSections(dateKey, classId)[idx].timerMode = newMode;
      getSections(dateKey, classId)[idx].timerConfig = {};
      card.querySelectorAll('.timer-mode-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === newMode));
      card.querySelector('.timer-fields').innerHTML = renderTimerFields(newMode, {});
      bindTimerFields(card, dateKey, classId, idx);
    });
  });
  if (canEdit) {
    bindTimerFields(card, dateKey, classId, idx);
  } else {
    card.querySelectorAll('.timer-fields input, .timer-fields select').forEach(input => {
      input.disabled = true;
    });
  }
  // Delete
  if (canEdit) {
    card.querySelector('.section-delete-btn').addEventListener('click', () => {
      getSections(dateKey, classId).splice(idx, 1);
      renderDay(ctx, dateKey);
    });
    // Save
    card.querySelector('.section-save-btn').addEventListener('click', async () => {
      const statusEl = card.querySelector('.save-status');
      statusEl.textContent = 'Guardando...';
      statusEl.className = 'save-status';
      const ok = await saveDay(dateKey);
      statusEl.textContent = ok ? '✓ Guardado' : 'Error';
      statusEl.className = 'save-status ' + (ok ? 'ok' : 'error');
      if (ok && ctx === 'cal') renderCalendar();
    });
  }

 // Add "Mi score" + leaderboard to last section only (to avoid duplicates per class)
  if (idx === getSections(dateKey, classId).length - 1) {
    // Mi score personal (admin/coach también pueden registrar el suyo)
    const myScoreWrap = document.createElement('div');
    card.appendChild(myScoreWrap);
    ScoreAPI.getForDate(dateKey).then(scores => {
      const existing = scores[classId] || {};
      myScoreWrap.appendChild(buildMyScoreBlock(dateKey, classId, existing));
    });

    const lbWrap = document.createElement('div');
    card.appendChild(lbWrap);
    renderLeaderboard(lbWrap, dateKey, classId, state.role);
  }

  return card;
}

function bindTimerFields(card, dateKey, classId, idx) {
  const sec = getSections(dateKey, classId)[idx];
  if (!sec.timerConfig) sec.timerConfig = {};
  card.querySelectorAll('.field-input').forEach(input => {
    const k = input.dataset.key;
    if (!k) return;
    if (sec.timerConfig[k] !== undefined && sec.timerConfig[k] !== '') {
      input.value = sec.timerConfig[k];
    } else {
      sec.timerConfig[k] = input.value;
    }
    input.addEventListener('input', e => {
      getSections(dateKey, classId)[idx].timerConfig[k] = e.target.value;
    });
  });
}

function renderTimerFields(mode, cfg) {
  let html = Timer.FIELDS[mode] || '';
  if (cfg && Object.keys(cfg).length) {
    Object.entries(cfg).forEach(([k, v]) => {
      if (v === undefined || v === null || v === '') return;
      const re = new RegExp(`(data-key="${k}"[^>]*?)value="[^"]*"`, 'g');
      html = html.replace(re, `$1value="${v}"`);
    });
  }
  return html;
}

function modeIcon(m) {
  return { stopwatch:'clock-play', countdown:'clock-down', emom:'repeat', tabata:'activity', intervals:'refresh' }[m] || 'clock';
}

function addSection(ctx, dateKey, classId) {
  getSections(dateKey, classId).push({ id: uid(), name: '', content: '', timerMode: 'stopwatch', timerConfig: {} });
  renderDay(ctx, dateKey);
  const container = el(`day-content-${ctx}`);
  const cards = container.querySelectorAll('.section-card');
  if (cards.length) cards[cards.length - 1].scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ---- SAVE ----
async function saveDay(dateKey) {
  setSyncState('syncing');
  const ok = await WodAPI.saveDay(dateKey, state.wods[dateKey] || {});
  setSyncState(ok ? 'ok' : 'error');
  if (ok) {
    showToast('¡Guardado!');
    // Send push notification to athletes
    const activeClasses = CLASSES.filter(c => {
      const secs = state.wods[dateKey]?.[c.id] || [];
      return secs.some(s => s.content && s.content.trim());
    });
    if (activeClasses.length) {
      sendWodNotification(dateKey, activeClasses.map(c => c.label).join(', '));
    }
  } else showToast('Error al guardar');
  return ok;
}

// ---- TODAY ----
async function renderToday() {
  el('today-date-label').textContent = today.toLocaleDateString('es-MX', {
    weekday:'long', day:'numeric', month:'long', year:'numeric'
  });
  await loadMonth(today.getFullYear(), today.getMonth());
  renderDay('today', todayKey);
}

// ---- HISTORY ----
async function renderHistory() {
  setSyncState('syncing');
  const rows = await WodAPI.getHistory(60);
  setSyncState('ok');
  const list = el('history-list');
  list.innerHTML = '';
  if (!rows.length) {
    list.innerHTML = `<div class="history-empty"><i class="ti ti-calendar-off"></i><p>No hay WODs guardados aún.</p></div>`;
    return;
  }
  rows.forEach(row => {
    const card = document.createElement('div');
    card.className = 'history-card';
    const activeClasses = CLASSES.filter(c => row.data[c.id] && row.data[c.id].length);
    const pills = activeClasses.map(c => `<span class="cal-wod-dot ${c.color}">${c.label}</span>`).join('');
    card.innerHTML = `
      <div class="hcard-top">
        <span class="hcard-date">${fmtDateLabel(row.date)}</span>
      </div>
      <div class="hcard-classes">${pills || '<span style="color:var(--text3);font-size:12px">Sin clases</span>'}</div>`;
    card.addEventListener('click', () => {
      const d = new Date(row.date + 'T12:00:00');
      state.curYear = d.getFullYear(); state.curMonth = d.getMonth();
      showView('calendar');
      renderCalendar().then(() => selectDay(d.getFullYear(), d.getMonth(), d.getDate()));
    });
    list.appendChild(card);
  });
}

// ---- PROJECTION ----
function launchProjection(ctx, dateKey) {
  const dayData = state.wods[dateKey] || {};
  // Build list of classes that have at least one section with content
  const activeClasses = CLASSES.filter(c => {
    const secs = dayData[c.id] || [];
    return secs.some(s => s.content && s.content.trim());
  });
  if (!activeClasses.length) { showToast('No hay WODs para proyectar'); return; }

  state.projClasses    = activeClasses;
  state.projClassIdx   = 0;
  state.projDateKey    = dateKey;
  el('proj-date').textContent = fmtDateLabel(dateKey);

  loadProjClass(0);
  el('projection').classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
}

async function loadProjClass(classIdx) {
  state.projClassIdx = classIdx;
  const cls = state.projClasses[classIdx];
  const dayData = state.wods[state.projDateKey] || {};
  const sections = (dayData[cls.id] || []).filter(s => s.content && s.content.trim());
  state.projSections   = sections;
  state.projSectionIdx = 0;

  // Update class badge
  const badge = el('proj-class-badge');
  badge.textContent  = cls.label;
  badge.className    = `proj-class-badge ${cls.color}`;

  // Update class nav
  el('proj-class-label').textContent = `${classIdx + 1} / ${state.projClasses.length}`;
  el('proj-class-prev').disabled = classIdx === 0;
  el('proj-class-next').disabled = classIdx === state.projClasses.length - 1;

  loadProjSection(0);
}

async function loadProjSection(secIdx) {
  Timer.stop();
  Timer.reset();
  state.projSectionIdx = secIdx;
  const sec = state.projSections[secIdx];
  if (!sec) return;

  el('proj-section-name').textContent  = sec.name || `Sección ${secIdx + 1}`;
  el('proj-wod-text').textContent      = sec.content || '';
  el('proj-section-label').textContent = `${secIdx + 1} / ${state.projSections.length}`;
  el('proj-section-prev').disabled = secIdx === 0;
  el('proj-section-next').disabled = secIdx === state.projSections.length - 1;

  const cfg = Timer.buildConfigFromSection(sec);
  Timer.configure(cfg);

  const mode = sec.timerMode || 'stopwatch';
  el('proj-timer-mode-label').textContent = MODE_LABELS[mode] || '';

  el('proj-phase-bar').style.display  = ['tabata','intervals'].includes(mode) ? 'block' : 'none';
  el('proj-round-info').style.display = ['tabata','intervals','emom'].includes(mode) ? 'block' : 'none';

  updateTimerUI(Timer.getState());

  // Load top scores for this class
  await renderProjLeaderboard();
}

async function renderProjLeaderboard() {
  const lbEl = el('proj-leaderboard');
  if (!lbEl) return;
  lbEl.innerHTML = '';

  const cls     = state.projClasses[state.projClassIdx];
  const dateKey = state.projDateKey;
  if (!cls || !dateKey) return;

  const scores = await ScoreAPI.getLeaderboard(dateKey, cls.id);
  if (!scores.length) { lbEl.innerHTML = '<div class="proj-lb-empty">Sin scores todavía</div>'; return; }

  const multipleCategories = new Set(scores.map(s=>s.category||'rx')).size>1;
  const projected = ScoreRank.rows(scores,multipleCategories?3:5,false);
  const sorted=projected.map(row=>row.s);
  if (!sorted.length) { lbEl.innerHTML = '<div class="proj-lb-empty">Sin scores clasificables</div>'; return; }
  if (projected.some(row=>row.rank<0)) lbEl.innerHTML = '<div class="proj-lb-empty">Formatos u órdenes distintos: sin podio conjunto</div>';

  const profiles  = await ProfileAPI.getMany(sorted.map(s => s.user_id));
  const athletes  = await AthleteAPI.list();
  const nameMap   = {};
  athletes.forEach(a => nameMap[a.id] = a.display_name);

  const medals = ['🥇','🥈','🥉','4.','5.'];
  sorted.forEach((s, i) => {
    const profile = profiles[s.user_id];
    const name    = profile?.full_name || nameMap[s.user_id] || '—';
    const avatar  = profile?.avatar_url;
    const initials = ProfileAPI.getInitials(profile?.full_name, nameMap[s.user_id]);
    const avatarHTML = avatar
      ? `<img src="${avatar}" class="proj-lb-avatar-img" alt="${escHtml(name)}" />`
      : `<div class="proj-lb-avatar-placeholder">${escHtml(initials)}</div>`;

    const row = document.createElement('div');
    row.className = 'proj-lb-row' + (projected[i].rank===0 ? ' proj-lb-first' : '');
    row.innerHTML = `
      <span class="proj-lb-medal">${projected[i].rank>=0 ? medals[projected[i].rank] : "—"}</span>
      ${avatarHTML}
      <span class="proj-lb-name">${escHtml(name)}${multipleCategories ? " · "+escHtml(projected[i].category.toUpperCase()) : ""}</span>
      <span class="proj-lb-score">${escHtml(s.completed ? "Completado" : (s.score || "Sin score"))}</span>`;
    lbEl.appendChild(row);
  });
}

function closeProjection() {
  Timer.stop();
  el('projection').classList.add('hidden');
  document.body.style.overflow = '';
  if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
}

function updateTimerUI(s) {
  const disp = el('proj-timer-display');
  disp.textContent = s.display;
  disp.className   = 'proj-timer-display' + (s.done ? ' done' : s.running ? (s.phase === 'rest' ? ' rest' : ' running') : '');
  el('proj-timer-sub').textContent = s.sub || '';
  if (s.phaseProgress !== null && s.phaseProgress !== undefined) {
    el('proj-phase-fill').style.width      = (s.phaseProgress * 100) + '%';
    el('proj-phase-fill').style.background = s.phase === 'work' ? '#3B82F6' : '#64748B';
  }
  if (s.totalRounds) {
    el('proj-round-cur').textContent   = s.round;
    el('proj-round-total').textContent = s.totalRounds;
  }
  el('proj-play').innerHTML = s.running ? '<i class="ti ti-player-pause"></i>' : '<i class="ti ti-player-play"></i>';
}

// ---- PWA ----
let _deferredInstall = null;
function setupPWA() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault(); _deferredInstall = e;
    if (!localStorage.getItem('hm-install-dismissed')) showInstallBanner();
  });
  window.addEventListener('appinstalled', () => { hideInstallBanner(); showToast('¡App instalada!', 3000); });
}
function showInstallBanner() {
  if (el('install-banner')) return;
  const b = document.createElement('div'); b.id = 'install-banner'; b.className = 'install-banner';
  b.innerHTML = `<div class="install-banner-text"><strong>Instalar HUB MIND</strong>Agrega la app a tu pantalla de inicio</div><button class="install-banner-btn" id="install-banner-btn">Instalar</button><button class="install-banner-close" id="install-banner-close"><i class="ti ti-x"></i></button>`;
  document.body.appendChild(b);
  el('install-banner-btn').addEventListener('click', async () => {
    if (!_deferredInstall) return;
    _deferredInstall.prompt();
    const { outcome } = await _deferredInstall.userChoice;
    if (outcome === 'accepted') hideInstallBanner();
    _deferredInstall = null;
  });
  el('install-banner-close').addEventListener('click', () => { hideInstallBanner(); localStorage.setItem('hm-install-dismissed','1'); });
}
function hideInstallBanner() { const b = el('install-banner'); if (b) b.remove(); }

// ---- AUTH UI ----
async function showLogin() {
  if(typeof ExecutiveDashboard!=='undefined') ExecutiveDashboard.clear();
  clearTimeout(_adminDashTimer); ++_adminDashGeneration;
  el('loading-screen').style.display = 'none';
  el('login-screen').classList.remove('hidden');
  el('app').classList.add('hidden');
}

async function showApp() {
  if(typeof ExecutiveDashboard!=='undefined') ExecutiveDashboard.clear();
  clearTimeout(_adminDashTimer); ++_adminDashGeneration;
  el('login-screen').classList.add('hidden');
  el('loading-screen').style.display = 'none';
  el('app').classList.remove('hidden');
  el('app-atleta').classList.add('hidden');

  const role = await RoleAPI.getRole();
  state.role = role;

  const badge = el('role-badge');
  badge.textContent = STAFF_ROLE_LABELS[role] || role;
  badge.className = 'role-badge ' + role;

  configureStaffNavigation(role);

  const defaultView = defaultViewForRole(role);

  // Ventas entra directo al CRM y no carga módulos de entrenamiento.
  if (role === 'sales') {
    showView('crm');
    return;
  }

  await renderCalendar();
  await renderToday();
  showView(defaultView);
}


async function showAtleta() {
  if(typeof ExecutiveDashboard!=='undefined') ExecutiveDashboard.clear();
  clearTimeout(_adminDashTimer); ++_adminDashGeneration;
  el('login-screen').classList.add('hidden');
  el('loading-screen').style.display = 'none';
  el('app').classList.add('hidden');
  el('app-atleta').classList.remove('hidden');
  state.role = 'atleta';

  const userId = Auth.getUser()?.id;
  const profile = await ProfileAPI.get(userId);
  state.profile = profile;

  // Update topbar with avatar and name
  updateAtletaTopbar(profile);

  const todayDate    = new Date();
  const tomorrowDate = new Date(); tomorrowDate.setDate(tomorrowDate.getDate() + 1);
  const todayK    = fmtKey(todayDate.getFullYear(), todayDate.getMonth(), todayDate.getDate());
  const tomorrowK = fmtKey(tomorrowDate.getFullYear(), tomorrowDate.getMonth(), tomorrowDate.getDate());

  el('atleta-today-header').textContent    = todayDate.toLocaleDateString('es-MX', { weekday:'long', day:'numeric', month:'long' });
  el('atleta-tomorrow-header').textContent = tomorrowDate.toLocaleDateString('es-MX', { weekday:'long', day:'numeric', month:'long' });

  await loadMonth(todayDate.getFullYear(), todayDate.getMonth());
  await loadMonth(tomorrowDate.getFullYear(), tomorrowDate.getMonth());

  await renderAtletaDay('atleta-today-content', todayK);
  await renderAtletaDay('atleta-tomorrow-content', tomorrowK);
}

function updateAtletaTopbar(profile) {
  const userId   = Auth.getUser()?.id;
  const name     = profile?.full_name || Auth.getUser()?.email?.split('@')[0] || 'Atleta';
  const avatar   = profile?.avatar_url;
  const initials = ProfileAPI.getInitials(profile?.full_name, Auth.getUser()?.email);

  // Update name in topbar
  const nameEl = el('atleta-topbar-name');
  if (nameEl) nameEl.textContent = name;

  // Update avatar
  const avatarEl = el('atleta-topbar-avatar');
  if (avatarEl) {
    if (avatar) {
      avatarEl.innerHTML = `<img src="${avatar}" alt="${escHtml(name)}" />`;
    } else {
      avatarEl.innerHTML = `<span>${escHtml(initials)}</span>`;
    }
  }
}

async function renderAthleteDashboard() {
  const userId = Auth.getUser()?.id;
  const dashEl = el('aview-dashboard');
  if (!dashEl) return;
  dashEl.innerHTML = '<div class="atleta-loading"><i class="ti ti-loader-2"></i> Cargando...</div>';

  const [podiums, recentScores, profile, membershipV2, membershipLegacy] = await Promise.all([
    PodiumAPI.getForUser(userId),
    PodiumAPI.getRecentScores(userId, 10),
    ProfileAPI.get(userId),
    MembershipEngineAPI.getMineV2(),
    OrganizationMemberAPI.getMine(),
  ]);

  const name     = profile?.full_name || Auth.getUser()?.email?.split('@')[0] || 'Atleta';
  const avatar   = profile?.avatar_url;
  const initials = ProfileAPI.getInitials(profile?.full_name, Auth.getUser()?.email);
  const avatarHTML = avatar
    ? `<img src="${avatar}" alt="${escHtml(name)}" class="dash-avatar-img" />`
    : `<div class="dash-avatar-placeholder">${escHtml(initials)}</div>`;

const total = podiums.gold + podiums.silver + podiums.bronze;

  // Estado de membresía V2. Legacy queda solo como fallback durante la migración.
  let membershipHTML = '';
  const channelLabels = { hubmind:'Hub Mind', membresia:'Hub Mind', wellhub:'WellHub', totalpass:'Total Pass', fitpass:'FitPass' };
  if (membershipV2?.is_scheduled_only) {
    const future=membershipV2.scheduled;
    membershipHTML=`<div class="dash-membership-card"><div class="dash-mem-channel">Próximo acceso</div><div class="dash-mem-source">${escHtml(future.plan?.name||channelLabels[future.channel]||'Hub Mind')}</div><div class="dash-mem-status soon">Inicia ${escHtml(future.starts_at)} · aún no vigente</div></div>`;
  } else if (membershipV2) {
    const ch = membershipV2.channel || 'hubmind';
    const plan = membershipV2.plan;
    const title = ch === 'hubmind' && plan ? plan.name : (channelLabels[ch] || ch);
    const subtitle = ch === 'hubmind' ? 'Membresía Hub Mind' : 'Convenio externo';
    let extra = '';
    if (ch === 'hubmind' && plan?.access_type === 'class_pack') extra = `<div class="dash-mem-balance"><strong>${Number(membershipV2.credit_balance || 0)}</strong> clases restantes</div>`;
    else if (ch === 'hubmind' && plan?.access_type === 'weekly_frequency') extra = `<div class="dash-mem-balance">${plan.weekly_limit || '—'} días por semana</div>`;
    let statusTag = '';
    if (membershipV2.expires_at) {
      const exp = new Date(membershipV2.expires_at + 'T00:00:00');
      const days = Math.round((Date.parse(membershipV2.expires_at+'T00:00:00Z') - Date.parse(MembershipDates.today()+'T00:00:00Z')) / 86400000);
      const fmtExp = exp.toLocaleDateString('es-MX',{day:'numeric',month:'long',year:'numeric'});
      if (days < 0) statusTag = `<div class="dash-mem-status expired"><i class="ti ti-alert-circle"></i> Vencida hace ${-days} día${-days===1?'':'s'} · ${fmtExp}</div>`;
      else if (days <= 7) statusTag = `<div class="dash-mem-status soon"><i class="ti ti-clock"></i> Vence en ${days} día${days===1?'':'s'} · ${fmtExp}</div>`;
      else statusTag = `<div class="dash-mem-status ok"><i class="ti ti-circle-check"></i> Vigente hasta ${fmtExp}</div>`;
    }
    if(!membershipV2.is_effective && (!membershipV2.expires_at || membershipV2.expires_at>=MembershipDates.today() || ['cancelled','paused'].includes(membershipV2.status))) statusTag=`<div class="dash-mem-status expired">${membershipV2.status==='cancelled'?'Cancelada':membershipV2.status==='paused'?'Pausada':'Sin vigencia actual'}</div>`;
    const upcoming=membershipV2.scheduled;
    const futureHTML=upcoming?`<div class="dash-mem-status soon"><i class="ti ti-calendar"></i> Próximo acceso: ${escHtml(upcoming.plan?.name||channelLabels[upcoming.channel]||'Hub Mind')} · inicia ${escHtml(upcoming.starts_at)}</div>`:'';
    membershipHTML = `<div class="dash-membership-card"><div class="dash-mem-channel">${escHtml(title)}</div><div class="dash-mem-source">${escHtml(subtitle)}</div>${extra}${statusTag}${futureHTML}</div>`;
  } else {
    const ch = membershipLegacy?.membership_channel;
    if (ch) membershipHTML = `<div class="dash-membership-card"><div class="dash-mem-channel">${escHtml(channelLabels[ch] || ch)}</div><div class="dash-mem-source">Registro anterior · pendiente de migrar</div></div>`;
  }

  dashEl.innerHTML = `
    <div class="dash-kicker">HUB MIND / ATHLETE 360</div>
    <div class="dash-profile-card">
      <div class="dash-avatar">${avatarHTML}</div>
      <div class="dash-profile-info">
        <div class="dash-name">${escHtml(name)}</div>
        <div class="dash-email">${escHtml(Auth.getUser()?.email || '')}</div>
      </div>
      <button class="dash-edit-btn" id="dash-edit-profile"><i class="ti ti-pencil"></i></button>
    </div>
    <div class="dash-section-title">Mi rendimiento</div>
    <div class="dash-athlete-tools" id="dash-athlete-tools"></div>
    <div class="dash-section-title">Historial competitivo</div>
    <div class="podium-cards">
      <div class="podium-card gold">
        <div class="podium-medal">🥇</div>
        <div class="podium-count">${podiums.gold}</div>
        <div class="podium-label">1er lugar</div>
      </div>
      <div class="podium-card silver">
        <div class="podium-medal">🥈</div>
        <div class="podium-count">${podiums.silver}</div>
        <div class="podium-label">2do lugar</div>
      </div>
      <div class="podium-card bronze">
        <div class="podium-medal">🥉</div>
        <div class="podium-count">${podiums.bronze}</div>
        <div class="podium-label">3er lugar</div>
      </div>
    </div>
    <div class="dash-total-label">${total} podio${total !== 1 ? 's' : ''} en total</div>

    <div class="dash-section-title">Scores recientes</div>
    <div class="dash-scores-list" id="dash-scores-list"></div>
    ${membershipHTML}
  `;

  el('dash-edit-profile').addEventListener('click', () => showProfileModal());
  const tools = el('dash-athlete-tools');
  const tool = (icon,title,desc,action) => {
    const b=document.createElement('button'); b.type='button'; b.className='dash-tool';
    b.innerHTML='<i class="ti '+icon+'"></i><strong>'+escHtml(title)+'</strong><span>'+escHtml(desc)+'</span>';
    b.onclick=action;tools.append(b);return b;
  };
  tool('ti-chart-line','Rendimiento','Scores y asistencia',()=>Athlete360.performance(userId,name));
  tool('ti-target','Benchmarks','Récords personales',()=>Athlete360.benchmarks(userId,name));
  tool('ti-user','Athlete 360','Perfil deportivo',()=>Athlete360.profile(userId,name));
  const injury=tool('ti-heart-rate-monitor','Seguimiento','Consultar lesiones',()=>Athlete360.open(userId,name,()=>renderAthleteDashboard()));
  Athlete360.list([userId]).then(rows=>{const count=rows.filter(r=>r.status==='active').length;injury.querySelector('span').textContent=count?count+' lesión'+(count===1?' activa':'es activas'):'Sin lesiones activas';injury.classList.toggle('has-injury',count>0);}).catch(()=>{});
  // Recent scores
  const scoresList = el('dash-scores-list');
  if (!recentScores.length) {
    scoresList.innerHTML = '<div class="lb-empty">Sin scores todavía — ¡participa en una clase!</div>';
  } else {
    recentScores.forEach(s => {
      const row = document.createElement('div');
      row.className = 'dash-score-row';
      const date = new Date(s.date + 'T12:00:00').toLocaleDateString('es-MX', { weekday:'short', day:'numeric', month:'short' });
      const classLabel = CLASSES.find(c => c.id === s.class_id)?.label || s.class_id;
      row.innerHTML = `
        <span class="dash-score-date">${date}</span>
        <span class="dash-score-class">${escHtml(classLabel)}</span>
        <span class="dash-score-val">${escHtml(s.score)}</span>`;
      scoresList.appendChild(row);
    });
  }
}

function showProfileModal() {
  const profile = state.profile;
  el('profile-name-input').value   = profile?.full_name || '';
  el('profile-gender-input').value = profile?.gender || '';
  el('profile-avatar-preview').innerHTML = profile?.avatar_url
    ? `<img src="${profile.avatar_url}" />`
    : `<span>${escHtml(ProfileAPI.getInitials(profile?.full_name, Auth.getUser()?.email))}</span>`;
  el('profile-modal').classList.remove('hidden');
}

async function renderAtletaDay(containerId, dateKey) {
  const container = el(containerId);
  container.innerHTML = '';
  const dayData = state.wods[dateKey] || {};
  const scores  = await ScoreAPI.getForDate(dateKey);
  const userId  = Auth.getUser()?.id;

  const activeClasses = CLASSES.filter(c => {
    const secs = dayData[c.id] || [];
    return secs.some(s => s.content && s.content.trim());
  });

  if (!activeClasses.length) {
    container.innerHTML = `<div class="atleta-empty"><i class="ti ti-barbell"></i><p>No hay WOD programado para este día.</p></div>`;
    return;
  }

  activeClasses.forEach(cls => {
    const sections = (dayData[cls.id] || []).filter(s => s.content && s.content.trim());
    const card = document.createElement('div');
    card.className = 'atleta-class-card';

    const header = document.createElement('div');
    header.className = 'atleta-class-header';
    const badge = document.createElement('span');
    badge.className = `cal-wod-dot ${cls.color}`;
    badge.textContent = cls.label;
    const name = document.createElement('div');
    name.className = 'atleta-class-name';
    name.textContent = cls.label;
    const toggle = document.createElement('i');
    toggle.className = 'ti ti-chevron-down atleta-class-toggle open';
    header.appendChild(badge);
    header.appendChild(name);
    header.appendChild(toggle);

    const sectionsEl = document.createElement('div');
    sectionsEl.className = 'atleta-sections';

    sections.forEach(sec => {
      const secEl = document.createElement('div');
      secEl.className = 'atleta-section';
      if (sec.name) {
        const secName = document.createElement('div');
        secName.className = 'atleta-section-name';
        secName.textContent = sec.name;
        secEl.appendChild(secName);
      }
      const wodText = document.createElement('div');
      wodText.className = 'atleta-wod-text';
      wodText.textContent = sec.content;
      secEl.appendChild(wodText);
      sectionsEl.appendChild(secEl);
    });

   // Score input con categoría RX/Scaled y opción "completé"
    const existingScore = scores[cls.id] || {};
    let selectedCategory = existingScore.category || 'rx';

    const scoreBlock = document.createElement('div');
    scoreBlock.className = 'score-block';
    scoreBlock.innerHTML = `
      <div class="score-cat-tabs">
        <button class="score-cat-btn${selectedCategory === 'rx' ? ' active' : ''}" data-cat="rx">RX</button>
        <button class="score-cat-btn${selectedCategory === 'scaled' ? ' active' : ''}" data-cat="scaled">Scaled</button>
      </div>
      <div class="score-row">
        <input class="score-input" type="text" placeholder="Tu score (ej: 5 rondas, 12:34, 85 kg...)" value="${escHtml(existingScore.score || '')}" />
        <button class="score-save-btn">Guardar</button>
      </div>
      <button class="score-completed-btn">
        <i class="ti ti-circle-check"></i> Solo completé la clase (sin score)
      </button>
      <span class="score-saved">✓ Guardado</span>`;

    const catBtns    = scoreBlock.querySelectorAll('.score-cat-btn');
    const scoreInput = scoreBlock.querySelector('.score-input');
    const scoreBtn   = scoreBlock.querySelector('.score-save-btn');
    const completedBtn = scoreBlock.querySelector('.score-completed-btn');
    const scoreSaved = scoreBlock.querySelector('.score-saved');

    catBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        selectedCategory = btn.dataset.cat;
        catBtns.forEach(b => b.classList.toggle('active', b.dataset.cat === selectedCategory));
      });
    });

    const flashSaved = () => { scoreSaved.classList.add('show'); setTimeout(() => scoreSaved.classList.remove('show'), 2000); };

    scoreBtn.addEventListener('click', async () => {
      const val = scoreInput.value.trim();
      if (!val) { showToast('Escribe tu score o usa "Solo completé"'); return; }
      const ok = await ScoreAPI.save(dateKey, cls.id, userId, val, existingScore.scoreType || null, selectedCategory, false);
      if (ok) flashSaved();
      else showToast('Error al guardar score');
    });

    completedBtn.addEventListener('click', async () => {
      const ok = await ScoreAPI.save(dateKey, cls.id, userId, '', existingScore.scoreType || null, selectedCategory, true);
      if (ok) { showToast('✓ Clase completada registrada'); flashSaved(); }
      else showToast('Error al registrar');
    });

    scoreInput.addEventListener('keydown', e => { if (e.key === 'Enter') scoreBtn.click(); });

    sectionsEl.appendChild(scoreBlock);
    // Toggle collapse
    header.addEventListener('click', () => {
      const isOpen = sectionsEl.style.display !== 'none';
      sectionsEl.style.display = isOpen ? 'none' : 'block';
      toggle.classList.toggle('open', !isOpen);
    });

    card.appendChild(header);
    card.appendChild(sectionsEl);
    container.appendChild(card);
  });
}

// ---- LEADERBOARD ----
async function renderLeaderboard(container, dateKey, classId, userRole) {
  const isAdminOrCoach = userRole === 'admin' || userRole === 'coach';
  const currentUserId  = Auth.getUser()?.id;

  // Leaderboard section wrapper
  const lb = document.createElement('div');
  lb.className = 'leaderboard-section';
  lb.innerHTML = `<div class="leaderboard-header"><i class="ti ti-trophy"></i> Leaderboard</div>`;

  // Score type selector + add score (admin/coach only)
  if (isAdminOrCoach) {
    const addPanel = document.createElement('div');
    addPanel.className = 'lb-add-panel';
    addPanel.innerHTML = `
      <div class="lb-add-title">Agregar score</div>
      <div class="lb-add-row">
        <div class="lb-search-wrap">
          <input class="field-input lb-athlete-search" placeholder="Buscar atleta..." autocomplete="off" />
          <div class="lb-dropdown hidden"></div>
        </div>
        <select class="field-input lb-score-type" style="max-width:160px">
          <option value="high">↑ Más alto gana</option>
          <option value="low">↓ Más bajo gana</option>
        </select>
      </div>
      <div class="lb-add-row lb-score-row hidden">
        <input class="field-input lb-score-input" placeholder="Score (ej: 5 rondas, 12:34, 85 kg...)" />
        <button class="score-save-btn lb-score-save">Guardar</button>
      </div>
      <div class="lb-selected-athlete" style="display:none"></div>`;
    lb.appendChild(addPanel);

    // Athlete search logic
    let selectedAthlete = null;
    const searchInput  = addPanel.querySelector('.lb-athlete-search');
    const dropdown     = addPanel.querySelector('.lb-dropdown');
    const scoreRow     = addPanel.querySelector('.lb-score-row');
    const scoreInput   = addPanel.querySelector('.lb-score-input');
    const scoreType    = addPanel.querySelector('.lb-score-type');
    const saveBtn      = addPanel.querySelector('.lb-score-save');
    const selectedEl   = addPanel.querySelector('.lb-selected-athlete');

    const athletes = await AthleteAPI.list();

    searchInput.addEventListener('input', () => {
      const q = searchInput.value.toLowerCase().trim();
      if (!q) { dropdown.classList.add('hidden'); return; }
      const matches = athletes.filter(a =>
        a.display_name.toLowerCase().includes(q) || a.email.toLowerCase().includes(q)
      ).slice(0, 8);
      dropdown.innerHTML = matches.length
        ? matches.map(a => `<div class="lb-option" data-id="${a.id}" data-name="${escHtml(a.display_name)}">${escHtml(a.display_name)}<span>${escHtml(a.email)}</span></div>`).join('')
        : '<div class="lb-option lb-no-result">Sin resultados</div>';
      dropdown.classList.remove('hidden');
    });

    dropdown.addEventListener('click', e => {
      const opt = e.target.closest('.lb-option');
      if (!opt || !opt.dataset.id) return;
      selectedAthlete = { id: opt.dataset.id, name: opt.dataset.name };
      searchInput.value = '';
      dropdown.classList.add('hidden');
      scoreRow.classList.remove('hidden');
      selectedEl.style.display = 'block';
      selectedEl.innerHTML = `<span class="lb-selected-name"><i class="ti ti-user"></i> ${escHtml(selectedAthlete.name)}</span><button class="lb-clear-btn"><i class="ti ti-x"></i></button>`;
      selectedEl.querySelector('.lb-clear-btn').addEventListener('click', () => {
        selectedAthlete = null;
        scoreRow.classList.add('hidden');
        selectedEl.style.display = 'none';
        scoreInput.value = '';
      });
    });

    document.addEventListener('click', e => {
      if (!addPanel.contains(e.target)) dropdown.classList.add('hidden');
    });

    saveBtn.addEventListener('click', async () => {
      if (!selectedAthlete || !scoreInput.value.trim()) { showToast('Selecciona atleta y score'); return; }
      saveBtn.textContent = 'Guardando...'; saveBtn.disabled = true;
      const ok = await ScoreAPI.save(dateKey, classId, selectedAthlete.id, scoreInput.value.trim(), scoreType.value);
      saveBtn.textContent = 'Guardar'; saveBtn.disabled = false;
      if (ok) {
        showToast(`Score de ${selectedAthlete.name} guardado`);
        scoreInput.value = '';
        selectedAthlete = null;
        scoreRow.classList.add('hidden');
        selectedEl.style.display = 'none';
        // Refresh leaderboard
        await refreshLeaderboardTable(lb, dateKey, classId, currentUserId, isAdminOrCoach);
      } else showToast('Error al guardar');
    });

    scoreInput.addEventListener('keydown', e => { if (e.key === 'Enter') saveBtn.click(); });
  }

  // Leaderboard table
  await refreshLeaderboardTable(lb, dateKey, classId, currentUserId, isAdminOrCoach);
  container.appendChild(lb);
}

async function refreshLeaderboardTable(lb, dateKey, classId, currentUserId, isAdminOrCoach) {
  // Remove existing table
  const existing = lb.querySelector('.lb-table-wrap');
  if (existing) existing.remove();

  const scores = await ScoreAPI.getLeaderboard(dateKey, classId);
  const wrap = document.createElement('div');
  wrap.className = 'lb-table-wrap';

  if (!scores.length) {
    wrap.innerHTML = '<div class="lb-empty">No hay scores aún.</div>';
    lb.appendChild(wrap);
    return;
  }

  // Determine sort type from first score
  const scoreType = ScoreRank.direction(scores);
  const grouped = ScoreRank.rows(scores);
  const sorted=grouped.map(row=>row.s);
  const multipleCategories=new Set(scores.map(s=>s.category||'rx')).size>1;
  const comparable=grouped.some(row=>row.rank>=0);

  // Get athlete names
  const athletes = await AthleteAPI.list();
  const nameMap = {};
  athletes.forEach(a => nameMap[a.id] = a.display_name);

  // Get profiles for avatars
  const profileMap = await ProfileAPI.getMany(sorted.map(s => s.user_id));

  const rows = sorted.map((s, i) => {
    const isMe    = s.user_id === currentUserId;
    const rank=grouped[i].rank;
    const medal = rank<0 ? '—' : rank===0 ? '🥇' : rank===1 ? '🥈' : rank===2 ? '🥉' : `${rank+1}.`;
    const profile  = profileMap[s.user_id];
    const name     = profile?.full_name || nameMap[s.user_id] || s.user_id.slice(0,8);
    const avatar   = profile?.avatar_url;
    const initials = ProfileAPI.getInitials(profile?.full_name, nameMap[s.user_id]);
    const avatarHTML = avatar
      ? `<img src="${avatar}" class="lb-avatar-img" alt="${escHtml(name)}" />`
      : `<div class="lb-avatar-placeholder">${escHtml(initials)}</div>`;
    const deleteBtn = isAdminOrCoach 
      ? `<button class="lb-delete-btn" data-uid="${s.user_id}" data-date="${dateKey}" data-class="${classId}"><i class="ti ti-trash"></i></button>` 
      : '';
    return `<div class="lb-row${isMe ? ' lb-row-me' : ''}">
      <span class="lb-pos">${medal}</span>
      ${avatarHTML}
      <span class="lb-name">${escHtml(name)}${multipleCategories?" · "+escHtml(grouped[i].category.toUpperCase()):""}${isMe ? ' <span class="lb-you">Tú</span>' : ''}</span>
      <span class="lb-score">${ScoreRank.completed(s) ? "Completó" : escHtml(s.score || "Sin score")}</span>
      ${deleteBtn}
    </div>`;
  }).join('');

  wrap.innerHTML = `<div class="lb-type-label">${!comparable ? "Sin clasificación conjunta" : multipleCategories || scoreType==="mixed" ? "Clasificación por categoría" : scoreType === 'high' ? '↑ Más alto gana' : '↓ Más bajo gana'}</div><div class="lb-rows">${rows}</div>`;

  // Delete handlers
  if (isAdminOrCoach) {
    wrap.querySelectorAll('.lb-delete-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!confirm('¿Eliminar este score?')) return;
        const ok = await ScoreAPI.delete(btn.dataset.date, btn.dataset.class, btn.dataset.uid);
        if (ok) await refreshLeaderboardTable(lb, dateKey, classId, currentUserId, isAdminOrCoach);
        else showToast('Error al eliminar');
      });
    });
  }

  lb.appendChild(wrap);
}

// ---- ADMIN DASHBOARD ----
let _adminDashTimer=null, _adminDashGeneration=0;
async function renderAdminDashboard() {
  if(_adminDashTimer) clearTimeout(_adminDashTimer);
  const seq=++_adminDashGeneration;
  const host=el('admin-dashboard-content');
  if(!host || !['master_admin','admin'].includes(state.role)) return;
  if(!el('hm-executive-dashboard')) host.innerHTML='<div id="hm-executive-dashboard"></div><div id="hm-daily-dashboard"></div>';
  if(typeof ExecutiveDashboard!=='undefined') ExecutiveDashboard.mount(el('hm-executive-dashboard'),state.role);
  const container=el('hm-daily-dashboard');
  if(!container.innerHTML) container.innerHTML='<div class="atleta-loading"><i class="ti ti-loader-2"></i> Cargando...</div>';
  const today=typeof ExecutiveDashboard!=='undefined'?ExecutiveDashboard.localDate():new Date().toISOString().slice(0,10);
  const todayLabel = new Date().toLocaleDateString('es-MX', { weekday:'long', day:'numeric', month:'long',timeZone:'America/Mexico_City' });

  const [athletes, todayCheckins] = await Promise.all([
    AthleteAPI.list(),
    CheckinAPI.getForDate(today),
  ]);

  await loadMonth(Number(today.slice(0,4)), Number(today.slice(5,7))-1);
  const todayWods = state.wods[today] || {};
  const todayHasWod = Object.values(todayWods).some(s => s && s.length);
  const activeClasses = CLASSES.filter(c => todayWods[c.id]?.length > 0);
  const todayCheckinCount = todayCheckins.length;
  const identifiedCount = todayCheckins.filter(c => c.user_id).length;

  const recentIds = [...new Set(todayCheckins.filter(c => c.user_id).slice(0, 8).map(c => c.user_id))];
  const profiles = recentIds.length ? await ProfileAPI.getMany(recentIds) : {};
  const nameMap = {};
  athletes.forEach(a => nameMap[a.id] = a.display_name);

  if(seq!==_adminDashGeneration||state.view!=='dashboard-admin'||!['master_admin','admin'].includes(state.role)) return;
  container.innerHTML = `
    <div class="admin-dash">
      <div class="admin-greeting">
        <div class="admin-greeting-text">
          <div class="admin-greeting-title">¡Buen día! 💪</div>
          <div class="admin-greeting-sub">${todayLabel}</div>
        </div>
        <div class="admin-wod-status ${todayHasWod ? 'has-wod' : 'no-wod'}">
          <i class="ti ti-${todayHasWod ? 'check' : 'alert-triangle'}"></i>
          ${todayHasWod ? 'WOD listo' : 'Sin WOD hoy'}
        </div>
      </div>

      ${activeClasses.length ? `
      <div class="admin-section-title">Clases de hoy</div>
      <div class="admin-classes-row">
        ${activeClasses.map(c => `<span class="cal-wod-dot ${c.color}" style="font-size:12px;padding:4px 10px">${c.label}</span>`).join('')}
      </div>` : ''}

      <div class="admin-section-title">Resumen del día</div>
      <div class="admin-stats-grid">
        <div class="admin-stat-card blue"><i class="ti ti-users"></i><div class="admin-stat-num">${athletes.length}</div><div class="admin-stat-label">Atletas</div></div>
        <div class="admin-stat-card green"><i class="ti ti-scan"></i><div class="admin-stat-num">${todayCheckinCount}</div><div class="admin-stat-label">Check-ins hoy</div></div>
        <div class="admin-stat-card yellow"><i class="ti ti-user-check"></i><div class="admin-stat-num">${identifiedCount}</div><div class="admin-stat-label">Identificados</div></div>
        <div class="admin-stat-card purple"><i class="ti ti-barbell"></i><div class="admin-stat-num">${activeClasses.length}</div><div class="admin-stat-label">Clases</div></div>
      </div>

      <div class="admin-section-title">Acciones rápidas</div>
      <div class="admin-quick-actions">
        <button class="admin-action-btn" onclick="showView('today')"><i class="ti ti-barbell"></i><span>WOD de hoy</span></button>
        <button class="admin-action-btn" onclick="showView('checkins')"><i class="ti ti-scan"></i><span>Check-ins</span></button>
        <button class="admin-action-btn" onclick="showView('calendar')"><i class="ti ti-calendar"></i><span>Calendario</span></button>
        <button class="admin-action-btn" onclick="el('create-user-modal').classList.remove('hidden')"><i class="ti ti-user-plus"></i><span>Nuevo atleta</span></button>
      </div>

      <div class="admin-section-title">Últimos check-ins <span style="color:var(--text3);font-weight:400;font-size:12px">(hoy)</span></div>
      ${todayCheckins.length ? `
      <div class="admin-recent-checkins">
        ${todayCheckins.slice(0, 8).map(c => {
          const profile = c.user_id ? profiles[c.user_id] : null;
          const name = profile?.full_name || nameMap[c.user_id] || 'ZK#' + c.zk_user_id;
          const avatar = profile?.avatar_url;
          const initials = ProfileAPI.getInitials(profile?.full_name || name, '');
          const time = new Date(c.timestamp).toLocaleTimeString('es-MX', { hour:'2-digit', minute:'2-digit' });
          const avatarHTML = avatar
            ? '<img src="' + avatar + '" class="admin-ci-avatar-img" />'
            : '<div class="admin-ci-avatar-placeholder">' + escHtml(initials) + '</div>';
          return '<div class="admin-ci-row"><div class="admin-ci-avatar">' + avatarHTML + '</div><span class="admin-ci-name">' + escHtml(name) + '</span><span class="admin-ci-time">' + time + '</span></div>';
        }).join('')}
      </div>` : '<div class="lb-empty">Sin check-ins hoy todavía.</div>'}
    </div>`;

  _adminDashTimer=setTimeout(() => { if (state.view === 'dashboard-admin' && ['master_admin','admin'].includes(state.role)) renderAdminDashboard(); }, 30000);
}

// ---- CHECK-INS ----
let _checkinPollInterval = null;
let _allCheckins = [];

async function renderCheckins() {
  if (_checkinPollInterval) clearInterval(_checkinPollInterval);
  let requestId = 0, lastSignature = '', lastKey = '';
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });

  el('checkins-date').value = today;
  el('checkins-date-label').textContent = new Date().toLocaleDateString('es-MX', { weekday:'long', day:'numeric', month:'long', year:'numeric' });

  // Atletas y horario semanal. Los check-ins se agrupan por class_schedule.id.
  const bounded = (fn, ms=12000) => new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Tiempo de espera agotado')),ms);Promise.resolve().then(fn).then(v=>{clearTimeout(timer);resolve(v);},e=>{clearTimeout(timer);reject(e);});});
  const athletes = await bounded(()=>AthleteAPI.list()).catch(()=>[]);
  if(state.view!=='checkins')return;
  const nameMap = {};
  athletes.forEach(a => nameMap[a.id] = { name: a.display_name, avatar: a.avatar_url });


  async function load(date, search = '', background = false) {
    const seq = ++requestId;
    const key = date + '|' + search;
    const liveList = el('checkins-list');
    if (!liveList.children.length) liveList.innerHTML = '<div class="atleta-loading">Cargando...</div>';
    try {
    const [rows,catalog,allSchedule] = await Promise.all([
      bounded(()=>CheckinAPI.getForDate(date)),
      bounded(()=>ScheduleAPI.getActivityDay(date)).catch(e=>({error:e.message,activities:[]})),
      bounded(()=>ScheduleAPI.getAll()).catch(()=>[])
    ]);
    if(!Array.isArray(rows))throw Error('No se pudieron consultar los check-ins');


    // Perfiles tanto de asistentes como de quienes pasaron lista.
    const userIds = [...new Set([
      ...rows.filter(r => r.user_id).map(r => r.user_id),
      ...rows.filter(r => r.assigned_class_by).map(r => r.assigned_class_by),
    ])];
    const profiles = userIds.length ? (await bounded(()=>ProfileAPI.getMany(userIds),5000).catch(()=>({}))) || {} : {};
    const injuryRows = await bounded(()=>window.Athlete360?.list([...new Set(rows.filter(r=>r.user_id).map(r=>r.user_id))]),2500).catch(()=>null);

    if (seq !== requestId || state.view !== 'checkins' || el('checkins-date').value !== date || el('checkins-search').value !== search) return;
    if (background && (liveList.contains(document.activeElement) || document.querySelector('dialog[open], .modal-overlay:not(.hidden)'))) return;
    const signature = JSON.stringify([rows, profiles, injuryRows, catalog, allSchedule, Math.floor(Date.now()/60000)]);
    if (background && key === lastKey && signature === lastSignature) return;
    _allCheckins = rows;
    const preserve = key === lastKey;
    lastKey = key; lastSignature = signature;
    const scrolls = [];
    for (let p = liveList; p; p = p.parentElement) {
      if (p.scrollHeight > p.clientHeight && p.clientHeight && /auto|scroll/.test(getComputedStyle(p).overflowY)) scrolls.push([p,p.scrollTop]);
    }
    const pageY = window.scrollY;
    const viewportTop = Math.max(0, scrolls[0]?.[0].getBoundingClientRect().top || 0);
    const anchor = preserve ? [...liveList.querySelectorAll('[data-checkin-anchor]')].find(n => n.getBoundingClientRect().bottom > viewportTop) : null;
    const anchorId = anchor?.dataset?.checkinAnchor, anchorTop = anchor?.getBoundingClientRect().top;
    const restore = () => {
      if (!preserve) return;
      for (const [p,y] of scrolls) p.scrollTop = y;
      window.scrollTo(window.scrollX,pageY);
      const next = anchorId && [...liveList.querySelectorAll('[data-checkin-anchor]')].find(n=>n.dataset.checkinAnchor===anchorId);
      if (next) {
        const delta = next.getBoundingClientRect().top-anchorTop;
        const scroller = scrolls[0]?.[0];
        if (scroller && scroller !== document.scrollingElement) scroller.scrollTop += delta;
        else window.scrollBy(0,delta);
      }
    };
    const q = (search || '').toLowerCase().trim();
    const filtered = rows.filter(r => {
      if (!q) return true;
      const profile = r.user_id ? profiles[r.user_id] : null;
      const name = r.is_manual
        ? (r.manual_name || profile?.full_name || nameMap[r.user_id]?.name || 'Visita')
        : (profile?.full_name || nameMap[r.user_id]?.name || `ZK#${r.zk_user_id || ''}`);
      return String(name).toLowerCase().includes(q);
    });

    // Clases correspondientes al día seleccionado, no al reloj actual.
    const regularRows = ScheduleAPI.forDate(allSchedule || [],date);
    const dayClasses = (catalog.activities || []).map(c => {
      const corresponding = c.kind === 'booking' ? regularRows.filter(r =>
        r.class_type === c.class_type && r.start_time === c.start_time && r.end_time === c.end_time) : [];
      return {...c, rosterId:c.kind === 'regular' ? c.id : corresponding.length === 1 ? corresponding[0].id : null};
    }).sort((a,b)=>timeToMinutes(a.start_time)-timeToMinutes(b.start_time));
    const activityKey = c=>c.kind+':'+c.id;
    const matchesActivity = (r,c)=> c.kind === 'booking'
      ? (Boolean(c.booking_session_id) && String(r.booking_session_id) === String(c.booking_session_id))
        || (!r.booking_session_id && Boolean(c.rosterId) && String(r.assigned_class_id) === String(c.rosterId))
      : String(r.assigned_class_id || '') === String(c.id);
    const started = c=>date+'T'+c.start_time.slice(0,5) <= new Date().toLocaleString('sv-SE',{timeZone:'America/Mexico_City'}).replace(' ','T').slice(0,16);
    const optionLabel = c=>fmtTime(c.start_time)+' · '+(CLASS_TYPE_INFO[c.class_type]?.label||c.class_type)
      +(c.blocked?' · Bloqueado':'');
    const findActivity = key=>dayClasses.find(c=>activityKey(c)===key);
    const alreadyAssigned = (row,c)=>Boolean(row.user_id) && rows.some(r=>r.user_id===row.user_id && matchesActivity(r,c));

    // KPIs de calidad de lista.
    const total = rows.length;
    const assigned = rows.filter(r => r.assigned_class_id || r.booking_session_id).length;
    const unassigned = total - assigned;
    const coverage = total ? Math.round((assigned / total) * 100) : 0;
    el('checkins-stats').innerHTML = `
      <div class="checkin-stat"><span class="checkin-stat-num">${total}</span><span class="checkin-stat-label">Total</span></div>
      <div class="checkin-stat"><span class="checkin-stat-num">${assigned}</span><span class="checkin-stat-label">En clase</span></div>
      <div class="checkin-stat checkin-stat-unknown"><span class="checkin-stat-num">${unassigned}</span><span class="checkin-stat-label">Sin clase</span></div>
      <div class="checkin-stat"><span class="checkin-stat-num">${coverage}%</span><span class="checkin-stat-label">Lista</span></div>`;

    const listEl = el('checkins-list');
    listEl.innerHTML = '';
    if(catalog.error){const warning=document.createElement('p');warning.textContent='Horario no disponible. '+catalog.error;listEl.append(warning);}

    if (!filtered.length) {
      const empty=document.createElement('div');empty.className='lb-empty';empty.style.cssText='padding:32px;text-align:center';empty.textContent='Sin check-ins para este día.';listEl.append(empty);
      restore();
      return;
    }

    const canAssign = !catalog.error && ['master_admin','admin','coach'].includes(state.role);
    const canAudit = ['master_admin','admin'].includes(state.role);
    const canDelete = ['master_admin','admin'].includes(state.role);

    function renderCheckinCard(row) {
      const profile = row.user_id ? profiles[row.user_id] : null;
      const name = row.is_manual
        ? (row.manual_name || profile?.full_name || nameMap[row.user_id]?.name || 'Visita')
        : (profile?.full_name || nameMap[row.user_id]?.name || `ZK#${row.zk_user_id}`);
      const avatar = profile?.avatar_url || nameMap[row.user_id]?.avatar;
      const initials = ProfileAPI.getInitials(profile?.full_name || name, '');
      const time = new Date(row.timestamp).toLocaleTimeString('es-MX', {
        hour:'2-digit', minute:'2-digit', timeZone:'America/Mexico_City'
      });
      const isUnknown = !row.user_id;
      const avatarHTML = avatar
        ? `<img src="${avatar}" class="checkin-avatar-img" />`
        : `<div class="checkin-avatar-placeholder${isUnknown ? ' unknown' : ''}">${escHtml(initials)}</div>`;
      const typeIcon = { face:'ti-face-id', fingerprint:'ti-fingerprint', card:'ti-credit-card', password:'ti-lock' }[row.verify_type] || 'ti-scan';

      const current = dayClasses.find(c=>matchesActivity(row,c));
      const isConfirmed = Boolean(row.assigned_class_id || row.booking_session_id);
      const available = dayClasses.filter(c=>c===current ||
        (started(c) && !alreadyAssigned(row,c) &&
          (c.kind==='regular' || (!isConfirmed && row.user_id))));
      const classOptions = available.map(c =>
        `<option value="${escHtml(activityKey(c))}"${c===current?' selected':''}>${escHtml(optionLabel(c))}</option>`
      ).join('');

      const assigner = row.assigned_class_by ? profiles[row.assigned_class_by] : null;
      const auditLine = canAudit && (row.assigned_class_id || row.booking_session_id)
        ? `<div style="font-size:11px;color:var(--text3);margin-top:6px"><i class="ti ti-clipboard-check"></i> Lista: ${escHtml(assigner?.full_name || (row.assigned_class_by ? 'Usuario' : 'registro previo'))}${row.assigned_class_at ? ` · ${new Date(row.assigned_class_at).toLocaleTimeString('es-MX',{hour:'2-digit',minute:'2-digit',timeZone:'America/Mexico_City'})}` : ''}</div>`
        : '';

      const bookingLabel = row.booking_service === 'strength' ? 'Strength Lab' : row.booking_service === 'openbox' ? 'Open Gym' : 'Reserva';
      const bookingTime = row.booking_starts_at ? new Date(row.booking_starts_at).toLocaleTimeString('es-MX',{hour:'2-digit',minute:'2-digit',timeZone:'America/Mexico_City'}) : '';
      const credit = row.attendance_credit_result || {};
      const creditLabel = credit.action === 'credit_consumed' ? '1 clase consumida' :
        credit.action === 'already_processed' ? 'Crédito ya registrado' :
        credit.reason === 'class_pack_empty' ? 'Sin clases disponibles · revisar membresía' :
        credit.reason === 'no_active_membership' ? 'Sin membresía vigente · revisar' :
        credit.action === 'warning' ? 'Revisar membresía' : '';
      const card = document.createElement('div');
      card.dataset.checkinAnchor = row.id;
      card.className = `checkin-card${isUnknown ? ' checkin-unknown' : ''}`;
      card.innerHTML = `
        <div class="checkin-top">
          <div class="checkin-avatar">${avatarHTML}</div>
          <div class="checkin-info">
            <div class="checkin-name">${escHtml(name)}${isUnknown ? (row.booking_id ? ' <span class="checkin-badge-unknown">Visitante</span>' : ' <span class="checkin-badge-unknown">Sin vincular</span>') : ''}</div>
            <div class="checkin-meta">
              <span><i class="ti ${row.is_manual ? 'ti-user-plus' : typeIcon}"></i> ${row.is_manual ? 'Manual' : (row.verify_type || 'face')}</span>
              ${row.is_manual ? (row.manual_phone ? `<span>${escHtml(row.manual_phone)}</span>` : '') : `<span>ZK#${row.zk_user_id}</span>`}
            </div>
            ${auditLine}
            ${creditLabel ? `<div style="font-size:12px;margin-top:4px;color:${credit.action === 'warning' ? '#d97706' : 'var(--text2)'}">${escHtml(creditLabel)}</div>` : ''}
          </div>
          <div class="checkin-time">${time}</div>
          ${canDelete ? `<button class="checkin-delete-btn" data-checkin="${row.id}" title="Eliminar check-in"><i class="ti ti-trash"></i></button>` : ''}
        </div>
        <div class="checkin-class-row">
          <i class="ti ti-clock-hour-4"></i>
          ${row.booking_id ? `<span>Reserva · ${escHtml(bookingLabel)} · ${escHtml(bookingTime)}</span>` : `<select class="checkin-class-select" data-checkin="${row.id}" ${canAssign && current?.kind !== 'booking' ? '' : 'disabled'}>
            <option value="" ${row.assigned_class_id ? 'disabled' : ''}>Sin clase asignada</option>
            ${classOptions}
          </select>`}
        </div>`;

      if(row.user_id && window.Athlete360) {try{Athlete360.attach(card,row.user_id,name,injuryRows,()=>load(date,search));}catch(e){console.warn('Seguimiento:',e);}}
      if (isUnknown && row.zk_user_id) {
        card.querySelector('.checkin-top')?.addEventListener('click', () => showLinkModal(row.zk_user_id, listEl, date, search, load));
      }

      const deleteBtn = card.querySelector('.checkin-delete-btn');
      if (deleteBtn && canDelete) {
        deleteBtn.addEventListener('click', async (e) => {
          e.stopPropagation();
          if (!confirm(`¿Eliminar el check-in de ${name}? Si consumió una clase, el crédito se devolverá automáticamente.`)) return;
          deleteBtn.disabled = true;
          try {
            const result = await CheckinAPI.deleteCheckin(row.id);
            showToast(result?.refunded ? '✓ Check-in eliminado · clase devuelta' : '✓ Check-in eliminado');
            await load(date, search);
          } catch (err) {
            deleteBtn.disabled = false;
            showToast(err.message || 'No se pudo eliminar el check-in');
          }
        });
      }

      const classSelect = card.querySelector('.checkin-class-select');
      if (classSelect && canAssign) {
        classSelect.addEventListener('change', async (e) => {
          e.target.disabled = true;
          try {
            await CheckinAPI.recordActivity(row.id,findActivity(e.target.value),false);
            showToast('✓ Asistencia asignada a clase');
            await load(date, search);
          } catch (err) {
            e.target.value = current ? activityKey(current) : '';
            e.target.disabled = false;
            showToast(err.message || 'Error al asignar clase');
          }
        });
      }
      if (canAssign && row.user_id && (row.assigned_class_id || row.booking_session_id)) {
        const extra = dayClasses.filter(c => started(c) && !alreadyAssigned(row,c));
        if (extra.length) {
          const add = document.createElement('button'); add.type='button'; add.className='a360-btn'; add.textContent='Añadir otra clase';
          card.append(add);
          add.onclick=()=>{
            add.remove();
            const controls=document.createElement('div'); controls.className='checkin-class-row';
            const select=document.createElement('select'); select.className='checkin-class-select'; select.setAttribute('aria-label','Otra clase');
            const empty=new Option('Selecciona otra clase','');select.add(empty);
            extra.forEach(c=>select.add(new Option(optionLabel(c),activityKey(c))));
            const save=document.createElement('button');save.type='button';save.className='a360-btn';save.textContent='Registrar';
            controls.append(select,save);card.append(controls);
            save.onclick=async()=>{
              if(!select.value)return;save.disabled=true;select.disabled=true;
              try {await CheckinAPI.recordActivity(row.id,findActivity(select.value),true);showToast('✓ Asistencia registrada');await load(date,search);}
              catch(err){showToast(err.message||'No se pudo registrar la clase');save.disabled=false;select.disabled=false;}
            };
          };
        }
      }
      return card;
    }

    function addGroup(title, subtitle, groupRows, accent = false, schedule = null) {
      const wrap = document.createElement('div');
      wrap.style.cssText = `margin:0 0 18px;border:1px solid var(--border);border-radius:14px;overflow:hidden;${accent ? 'border-color:rgba(245,158,11,.45);' : ''}`;
      const head = document.createElement('div');
      head.style.cssText = 'display:flex;justify-content:space-between;gap:12px;align-items:center;padding:12px 14px;background:var(--surface2);border-bottom:1px solid var(--border)';
      head.innerHTML = `<div><div style="font-weight:700">${title}</div>${subtitle ? `<div style="font-size:11px;color:var(--text3);margin-top:3px">${subtitle}</div>` : ''}</div><div style="font-weight:700">${groupRows.length}</div>`;
      wrap.appendChild(head);
      if (schedule && canAssign) { const button = document.createElement('button'); button.className='a360-btn'; button.textContent='Registrar scores'; button.onclick=()=>Athlete360.classRoster(schedule.id,date,title,schedule.class_type); wrap.appendChild(button); }
      const body = document.createElement('div');
      body.style.cssText = 'padding:10px;display:grid;gap:8px';
      if (!groupRows.length) {
        body.innerHTML = '<div style="padding:10px;color:var(--text3);font-size:12px">Sin asistentes asignados.</div>';
      } else {
        groupRows.forEach(r => body.appendChild(renderCheckinCard(r)));
      }
      wrap.appendChild(body);
      listEl.appendChild(wrap);
    }

    // Pendientes arriba: hace evidente si el coach todavía no terminó de pasar lista.
    const pendingRows = filtered.filter(r => !r.assigned_class_id && !r.booking_session_id);
    if (pendingRows.length) {
      addGroup('Pendientes por asignar', 'Check-ins que todavía no pertenecen a una clase', pendingRows, true);
    }

    // Un bloque por horario de clase.
    const displayed = new Set(pendingRows.map(r=>r.id));
    dayClasses.forEach(c => {
      const groupRows = filtered.filter(r=>!displayed.has(r.id) && matchesActivity(r,c));
      groupRows.forEach(r=>displayed.add(r.id));
      const info = CLASS_TYPE_INFO[c.class_type] || { label: c.class_type };
      let subtitle = `${escHtml(info.label)}` + (c.kind==='booking' ? ' · Reservable'+(c.capacity!=null?' · Cupo '+Number(c.capacity):'')+(c.blocked?' · Bloqueado':'') : '');
      if (canAudit && groupRows.length) {
        const auditUsers = [...new Set(groupRows.map(r => r.assigned_class_by).filter(Boolean))];
        const names = auditUsers.map(id => profiles[id]?.full_name || 'Usuario').join(', ');
        const lastAt = groupRows.map(r => r.assigned_class_at).filter(Boolean).sort().pop();
        if (names) subtitle += ` · Lista por ${escHtml(names)}`;
        if (lastAt) subtitle += ` · última asignación ${new Date(lastAt).toLocaleTimeString('es-MX',{hour:'2-digit',minute:'2-digit',timeZone:'America/Mexico_City'})}`;
      }
      addGroup(`${fmtTime(c.start_time)} · ${escHtml(info.label)}`, subtitle, groupRows, false, c.rosterId ? {...c,id:c.rosterId} : null);
    });

    // Booking slots without a corresponding class_schedule row still appear
    // as their own confirmed class, never as a pending arrival.
    const bookedGroups = new Map();
    filtered.filter(r => r.booking_session_id && !displayed.has(r.id)).forEach(r => {
      displayed.add(r.id);
      const group = bookedGroups.get(r.booking_session_id) || [];
      group.push(r); bookedGroups.set(r.booking_session_id,group);
    });
    for (const group of bookedGroups.values()) {
      const r=group[0], svc=r.booking_service==='strength'?'Strength Lab':r.booking_service==='openbox'?'Open Gym':'Reserva';
      const hour=r.booking_starts_at?new Date(r.booking_starts_at).toLocaleTimeString('es-MX',{hour:'2-digit',minute:'2-digit',timeZone:'America/Mexico_City'}):'';
      addGroup(escHtml(hour+' · '+svc),'Asistencias confirmadas desde Reservas',group);
    }

    // Compatibilidad: si existe un assigned_class_id que ya no está en el horario actual.
    const orphanRows = filtered.filter(r => r.assigned_class_id && !displayed.has(r.id));
    if (orphanRows.length) addGroup('Clase fuera del horario actual', 'Revisa estas asignaciones', orphanRows, true);
    restore();
    } catch(e) { if(seq!==requestId || state.view!=='checkins')return; console.warn('Check-ins:',e); if(background && lastKey)return; liveList.replaceChildren(); const msg=document.createElement('p');msg.textContent='No se pudieron cargar los check-ins. '+(e.message||'');liveList.append(msg);const retry=document.createElement('button');retry.className='btn-secondary';retry.textContent='Reintentar';retry.onclick=()=>renderCheckins();liveList.append(retry); }
  }
  // ---- Check-in manual (atleta registrado o visita) ----
  let manualType = 'atleta';
  let manualAthlete = null;

  function resetManualModal() {
    manualType = 'atleta';
    manualAthlete = null;
    el('manual-search').value = '';
    el('manual-dropdown').classList.add('hidden');
    el('manual-selected').classList.add('hidden');
    el('manual-selected').innerHTML = '';
    el('manual-name').value = '';
    el('manual-phone').value = '';
    el('manual-email').value = '';
    el('manual-error').classList.add('hidden');
    document.querySelectorAll('.manual-type-btn').forEach(b =>
      b.classList.toggle('active', b.dataset.type === 'atleta'));
    el('manual-atleta-block').classList.remove('hidden');
    el('manual-visita-block').classList.add('hidden');
  }

  const manualBtn = el('checkin-manual-btn');
  if (manualBtn) {
    manualBtn.onclick = () => {
      resetManualModal();
      el('manual-checkin-modal').classList.remove('hidden');
      el('manual-search').focus();
    };
  }

  // Toggle Atleta / Visita
  document.querySelectorAll('.manual-type-btn').forEach(btn => {
    btn.onclick = () => {
      manualType = btn.dataset.type;
      document.querySelectorAll('.manual-type-btn').forEach(b =>
        b.classList.toggle('active', b.dataset.type === manualType));
      el('manual-atleta-block').classList.toggle('hidden', manualType !== 'atleta');
      el('manual-visita-block').classList.toggle('hidden', manualType !== 'visita');
      el('manual-error').classList.add('hidden');
    };
  });

  // Búsqueda de atleta
  el('manual-search').oninput = () => {
    const q = el('manual-search').value.toLowerCase().trim();
    const dd = el('manual-dropdown');
    if (!q) { dd.classList.add('hidden'); return; }
    const matches = athletes.filter(a =>
      (a.display_name || '').toLowerCase().includes(q) ||
      (a.email || '').toLowerCase().includes(q)
    ).slice(0, 8);
    dd.innerHTML = matches.length
      ? matches.map(a => `<div class="lb-option" data-id="${a.id}" data-name="${escHtml(a.display_name)}" style="padding:10px 12px;cursor:pointer">${escHtml(a.display_name)}<br><span style="font-size:11px;color:var(--text3)">${escHtml(a.email || '')}</span></div>`).join('')
      : '<div class="lb-option lb-no-result" style="padding:10px 12px">Sin resultados</div>';
    dd.classList.remove('hidden');
  };

  el('manual-dropdown').onclick = (e) => {
    const opt = e.target.closest('.lb-option');
    if (!opt || !opt.dataset.id) return;
    manualAthlete = { id: opt.dataset.id, name: opt.dataset.name };
    el('manual-search').value = '';
    el('manual-dropdown').classList.add('hidden');
    const sel = el('manual-selected');
    sel.classList.remove('hidden');
    sel.innerHTML = `<span class="manual-selected-name"><i class="ti ti-user-check"></i> ${escHtml(manualAthlete.name)}</span><button class="manual-clear-btn"><i class="ti ti-x"></i></button>`;
    sel.querySelector('.manual-clear-btn').onclick = () => {
      manualAthlete = null;
      sel.classList.add('hidden');
      sel.innerHTML = '';
    };
  };

  el('manual-cancel').onclick = () => el('manual-checkin-modal').classList.add('hidden');

  el('manual-save').onclick = async () => {
    const errEl = el('manual-error');
    const btn   = el('manual-save');
    errEl.classList.add('hidden');

    if (manualType === 'atleta') {
      if (!manualAthlete) { errEl.textContent = 'Selecciona un atleta'; errEl.classList.remove('hidden'); return; }

      btn.textContent = 'Verificando...'; btn.disabled = true;
      const yaVino = await CheckinAPI.hasCheckinToday(manualAthlete.id);
      if (yaVino) {
        btn.innerHTML = '<i class="ti ti-check"></i> Registrar'; btn.disabled = false;
        errEl.textContent = `${manualAthlete.name} ya registró su llegada. Abre su tarjeta y usa Añadir otra clase.`;
        errEl.classList.remove('hidden');
        return;
      }

      btn.textContent = 'Registrando...';
      const ok = await CheckinAPI.createForUser(manualAthlete.id, manualAthlete.name);
      btn.innerHTML = '<i class="ti ti-check"></i> Registrar'; btn.disabled = false;
      if (ok) {
        el('manual-checkin-modal').classList.add('hidden');
        showToast(`✓ Check-in de ${manualAthlete.name} registrado`);
        await load(el('checkins-date').value, el('checkins-search').value);
      } else {
        errEl.textContent = 'Error al registrar'; errEl.classList.remove('hidden');
      }
    } else {
      const name  = el('manual-name').value.trim();
      const phone = el('manual-phone').value.trim();
      const email = el('manual-email').value.trim();
      if (!name) { errEl.textContent = 'El nombre es obligatorio'; errEl.classList.remove('hidden'); return; }

      btn.textContent = 'Registrando...'; btn.disabled = true;
      const ok = await CheckinAPI.createManual(name, phone, email);
      btn.innerHTML = '<i class="ti ti-check"></i> Registrar'; btn.disabled = false;
      if (ok) {
              el('manual-checkin-modal').classList.add('hidden');
        showToast(`✓ Check-in de ${name} registrado`);
        await load(el('checkins-date').value, el('checkins-search').value);
      } else {
        errEl.textContent = 'Error al registrar'; errEl.classList.remove('hidden');
      }
    }
  };

  // Initial load (una sola consulta)
  await load(today, el('checkins-search').value);

  // Date change
  el('checkins-date').onchange = async (e) => {
    const d = e.target.value;
    el('checkins-date-label').textContent = new Date(d + 'T12:00:00').toLocaleDateString('es-MX', { weekday:'long', day:'numeric', month:'long', year:'numeric' });
    await load(d, el('checkins-search').value);
  };

  // Search
  let searchTimeout;
  el('checkins-search').oninput = (e) => {
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => load(el('checkins-date').value, e.target.value), 300);
  };

  // Auto-refresh every 15 seconds
  if (_checkinPollInterval) clearInterval(_checkinPollInterval);
  _checkinPollInterval = setInterval(async () => {
    if (state.view === 'checkins') {
      if (document.querySelector('dialog[open], .modal-overlay:not(.hidden)') || el('checkins-list').contains(document.activeElement)) return;
      try { await load(el('checkins-date').value, el('checkins-search').value, true); } catch (e) { console.warn('Check-in refresh:', e); }
    }
  }, 15000);
}

async function showLinkModal(zkUserId, listEl, date, search, reloadFn) {
  const athletes = await AthleteAPI.list();
  
  // Simple modal to link ZK user to HubMind user
  const modal = document.createElement('div');
  modal.className = 'modal-overlay';
  modal.innerHTML = `
    <div class="modal-box" style="max-width:380px">
      <div class="modal-title"><i class="ti ti-link" style="color:var(--blue)"></i> Vincular ZK#${escHtml(zkUserId)}</div>
      <div class="field-group">
        <label class="field-label">Selecciona el atleta</label>
        <input class="field-input" id="link-search" placeholder="Buscar atleta..." />
        <div class="lb-dropdown" id="link-dropdown" style="position:relative;margin-top:4px;max-height:200px;overflow-y:auto;border:1px solid var(--border);border-radius:8px;display:none"></div>
      </div>
      <div class="login-error hidden" id="link-error"></div>
      <div class="modal-actions">
        <button class="btn-secondary" id="link-cancel">Cancelar</button>
        <button class="save-btn" id="link-save" disabled><i class="ti ti-link"></i> Vincular</button>
      </div>
    </div>`;
  document.body.appendChild(modal);

  let selectedAthleteId = null;
  const searchInput = modal.querySelector('#link-search');
  const dropdown    = modal.querySelector('#link-dropdown');
  const saveBtn     = modal.querySelector('#link-save');

  searchInput.addEventListener('input', () => {
    const q = searchInput.value.toLowerCase();
    if (!q) { dropdown.style.display = 'none'; return; }
    const matches = athletes.filter(a => a.display_name.toLowerCase().includes(q) || a.email.toLowerCase().includes(q)).slice(0, 8);
    dropdown.innerHTML = matches.map(a => `<div class="lb-option" data-id="${a.id}" data-name="${escHtml(a.display_name)}" style="padding:10px 12px;cursor:pointer">${escHtml(a.display_name)}<br><span style="font-size:11px;color:var(--text3)">${escHtml(a.email)}</span></div>`).join('');
    dropdown.style.display = 'block';
    dropdown.querySelectorAll('.lb-option').forEach(opt => {
      opt.addEventListener('click', () => {
        selectedAthleteId = opt.dataset.id;
        searchInput.value = opt.dataset.name;
        dropdown.style.display = 'none';
        saveBtn.disabled = false;
      });
    });
  });

  modal.querySelector('#link-cancel').addEventListener('click', () => modal.remove());
  
  saveBtn.addEventListener('click', async () => {
    if (!selectedAthleteId) return;
    saveBtn.textContent = 'Vinculando...'; saveBtn.disabled = true;
    try {
      const token = Auth.getToken();
      const athlete = athletes.find(a => a.id === selectedAthleteId);
      
      // Save to zk_user_map
      const res = await fetch(`${SUPABASE_URL}/rest/v1/zk_user_map`, {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_ANON,
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Prefer': 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify({ zk_user_id: zkUserId, user_id: selectedAthleteId, full_name: athlete?.display_name }),
      });

      if (res.ok) {
        // La asignación de PIN no modifica asistencias históricas.
        modal.remove();
        showToast(`✓ PIN ZK#${zkUserId} asociado. Asistencias históricas pendientes de revisión.`);
        AthleteAPI.clearCache();
        await reloadFn(date, search);
      } else {
        modal.querySelector('#link-error').textContent = 'Error al vincular';
        modal.querySelector('#link-error').classList.remove('hidden');
        saveBtn.innerHTML = '<i class="ti ti-link"></i> Vincular'; saveBtn.disabled = false;
      }
    } catch(e) {
      saveBtn.innerHTML = '<i class="ti ti-link"></i> Vincular'; saveBtn.disabled = false;
    }
  });
}

// ---- GLOBAL LEADERBOARD ----
async function renderGlobalLeaderboard(containerId) {
  const container = el(containerId);
  if (!container) return;
  container.innerHTML = `
    <div class="glb-header">
      <div class="glb-filters">
        <div class="glb-filter-group">
          <label class="field-label">Fecha</label>
          <input type="date" class="field-input glb-date-input" id="glb-date" value="${todayKey}" />
        </div>
        <div class="glb-filter-group">
          <label class="field-label">Clase</label>
          <select class="field-input glb-class-input" id="glb-class">
            ${CLASSES.map(c => `<option value="${c.id}">${c.label}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="glb-gender-tabs">
        <button class="glb-gender-btn active" data-gender="all">Todos</button>
        <button class="glb-gender-btn" data-gender="H">Hombres</button>
        <button class="glb-gender-btn" data-gender="M">Mujeres</button>
      </div>
    </div>
    <div id="glb-table"></div>`;

  let selectedGender = 'all';

  async function load() {
    const date    = el('glb-date').value;
    const classId = el('glb-class').value;
    await renderGLBTable('glb-table', date, classId, selectedGender);
  }

  el('glb-date').addEventListener('change', load);
  el('glb-class').addEventListener('change', load);
  container.querySelectorAll('.glb-gender-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      container.querySelectorAll('.glb-gender-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      selectedGender = btn.dataset.gender;
      load();
    });
  });

  await load();
}

async function renderGLBTable(tableId, date, classId, genderFilter) {
  const tableEl = el(tableId);
  if (!tableEl) return;
  tableEl.innerHTML = '<div class="atleta-loading"><i class="ti ti-loader-2"></i> Cargando...</div>';

  const allScores = await ScoreAPI.getLeaderboard(date, classId);
  if (!allScores.length) {
    tableEl.innerHTML = '<div class="lb-empty" style="padding:32px;text-align:center">Sin scores para este día y clase.</div>';
    return;
  }

  const scoreType = ScoreRank.direction(allScores);
  const eligibleScores=allScores.filter(s=>ScoreRank.eligible(s));
  const onlyTimes=eligibleScores.length>0&&eligibleScores.every(s=>ScoreRank.value(s.score).kind==='time');
  const isAdminOrCoach = state.role === 'admin' || state.role === 'coach';
  const currentUserId = Auth.getUser()?.id;

  // Perfiles y nombres
  const profiles = await ProfileAPI.getMany(allScores.map(s => s.user_id));
  const athletes = await AthleteAPI.list();
  const nameMap  = {};
  athletes.forEach(a => nameMap[a.id] = a.display_name);

  // Filtro de género
  const genderFiltered = allScores.filter(s => {
    if (genderFilter === 'all') return true;
    const p = profiles[s.user_id];
    return p?.gender === genderFilter;
  });

  // Toggle high/low (solo admin/coach)
  const toggleHTML = onlyTimes ? '<div class="glb-type-label">↓ Menor tiempo gana · CAP: menos pendientes gana</div>' : isAdminOrCoach ? `
    <div class="glb-sort-toggle">
      <span class="glb-sort-label">Orden:</span>
      <button class="glb-sort-btn${scoreType === 'high' ? ' active' : ''}" data-type="high">↑ Más alto gana</button>
      <button class="glb-sort-btn${scoreType === 'low' ? ' active' : ''}" data-type="low">↓ Más bajo gana</button>
    </div>` : `<div class="glb-type-label">${scoreType === 'mixed' ? 'Orden pendiente de revisión' : scoreType === 'high' ? '↑ Más alto gana' : '↓ Más bajo gana'}</div>`;

  // Construir una sección de leaderboard (RX o Scaled)
  function buildCategorySection(catLabel, catScores) {
    if (!catScores.length) return '';

    // Separar los que tienen score de los "solo completada"
    const categoryType=ScoreRank.direction(catScores);
    const withScore = catScores.filter(s => ScoreRank.eligible(s));
    const completedOnly = catScores.filter(s => !ScoreRank.eligible(s));

    // Ordenar los que tienen score
    withScore.sort((a, b) => {
      return ScoreRank.compare(a,b,categoryType);
    });

    const medals = ['🥇','🥈','🥉'];
    const kinds=new Set(withScore.map(s=>ScoreRank.value(s.score).kind));
    const rankedRows = withScore.map((s, i) => {
      const rank=withScore.filter(other=>ScoreRank.value(other.score).kind===ScoreRank.value(s.score).kind&&ScoreRank.compare(other,s,categoryType)<0).length;
      const comparable=kinds.size===1 && categoryType!=='mixed';
      const profile  = profiles[s.user_id];
      const name     = profile?.full_name || nameMap[s.user_id] || '—';
      const avatar   = profile?.avatar_url;
      const initials = ProfileAPI.getInitials(profile?.full_name, nameMap[s.user_id]);
      const isMe     = s.user_id === currentUserId;
      const medal    = comparable ? (rank < 3 ? medals[rank] : `${rank+1}.`) : '—';
      const avatarHTML = avatar
        ? `<img src="${avatar}" class="glb-avatar-img" />`
        : `<div class="glb-avatar-placeholder">${escHtml(initials)}</div>`;
      const genderIcon = profile?.gender === 'H' ? '♂' : profile?.gender === 'M' ? '♀' : '';
      return `<div class="glb-row${isMe ? ' glb-row-me' : ''}${comparable && rank < 3 ? ' glb-row-podium' : ''}">
        <span class="glb-pos">${medal}</span>
        ${avatarHTML}
        <div class="glb-name-wrap">
          <span class="glb-name">${escHtml(name)}</span>
          ${genderIcon ? `<span class="glb-gender-icon">${genderIcon}</span>` : ''}
          ${isMe ? '<span class="lb-you">Tú</span>' : ''}
        </div>
        <span class="glb-score">${escHtml(s.score)}</span>
      </div>`;
    }).join('');

    // Los "completada" al final, sin posición
    const completedRows = completedOnly.map(s => {
      const profile  = profiles[s.user_id];
      const name     = profile?.full_name || nameMap[s.user_id] || '—';
      const avatar   = profile?.avatar_url;
      const initials = ProfileAPI.getInitials(profile?.full_name, nameMap[s.user_id]);
      const isMe     = s.user_id === currentUserId;
      const avatarHTML = avatar
        ? `<img src="${avatar}" class="glb-avatar-img" />`
        : `<div class="glb-avatar-placeholder">${escHtml(initials)}</div>`;
      return `<div class="glb-row glb-row-completed${isMe ? ' glb-row-me' : ''}">
        <span class="glb-pos"><i class="ti ti-circle-check"></i></span>
        ${avatarHTML}
        <div class="glb-name-wrap">
          <span class="glb-name">${escHtml(name)}</span>
          ${isMe ? '<span class="lb-you">Tú</span>' : ''}
        </div>
        <span class="glb-completed-tag">${ScoreRank.completed(s) ? 'Completó' : escHtml(s.score)+' · Sin clasificación'}</span>
      </div>`;
    }).join('');

    if (!rankedRows && !completedRows) return '';

    return `
      <div class="glb-cat-section">
        <div class="glb-cat-header">${catLabel}<span class="glb-cat-count">${catScores.length}</span></div>
        <div class="glb-rows">${kinds.size>1||categoryType==='mixed'?'<div class="lb-empty">Formatos u órdenes distintos: sin clasificación conjunta.</div>':''}${rankedRows}${completedRows}</div>
      </div>`;
  }

  const rxSection     = buildCategorySection('RX',     genderFiltered.filter(s => (s.category || 'rx') === 'rx'));
  const scaledSection = buildCategorySection('Scaled', genderFiltered.filter(s => s.category === 'scaled'));

  if (!rxSection && !scaledSection) {
    tableEl.innerHTML = toggleHTML + '<div class="lb-empty" style="padding:32px;text-align:center">Sin scores para este filtro.</div>';
  } else {
    tableEl.innerHTML = toggleHTML + rxSection + scaledSection;
  }

  // Handler del toggle high/low
  if (isAdminOrCoach) {
    tableEl.querySelectorAll('.glb-sort-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const newType = btn.dataset.type;
        if (newType === scoreType) return;
        const ok = await ScoreAPI.setScoreType(date, classId, newType);
        if (ok) { showToast(`Orden: ${newType === 'high' ? 'más alto gana' : 'más bajo gana'}`); await renderGLBTable(tableId, date, classId, genderFilter); }
        else showToast('Error al cambiar orden');
      });
    });
  }
}
// ---- PUSH NOTIFICATIONS ----
const VAPID_PUBLIC_KEY = 'BEl62iUYgUivxIkv69yViEuiBIa40M-RL9YYj9ld50YOHl1t5w7gHEG1U7eTkKpBN11Z7tIvxqOhR3OJ8AyRiUE';

async function setupPushNotifications() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
  if (state.role !== 'atleta') return; // Only for athletes

  try {
    const reg = await navigator.serviceWorker.ready;
    const existing = await reg.pushManager.getSubscription();
    if (existing) return; // Already subscribed

    // Ask permission
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') return;

    // Subscribe
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
    });

    // Save subscription to Supabase
    const token = Auth.getToken();
    const userId = Auth.getUser()?.id;
    await fetch(`${SUPABASE_URL}/rest/v1/push_subscriptions`, {
      method: 'POST',
      headers: {
        'apikey': SUPABASE_ANON,
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Prefer': 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify({
        user_id: userId,
        subscription: JSON.stringify(sub),
        updated_at: new Date().toISOString(),
      }),
    });
    console.log('[Push] Subscribed successfully');
  } catch(e) {
    console.log('[Push] Setup failed:', e.message);
  }
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}

// Send push notification to all athletes (called when saving WOD)
async function sendWodNotification(dateKey, classLabel) {
  try {
    const token = Auth.getToken();
    await fetch(`${SUPABASE_URL}/functions/v1/send-push`, {
      method: 'POST',
      headers: {
        'apikey': SUPABASE_ANON,
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: `🏋️ WOD de HUB MIND`,
        body: `El WOD de ${classLabel} para ${new Date(dateKey + 'T12:00:00').toLocaleDateString('es-MX', { weekday:'long', day:'numeric', month:'long' })} ya está listo`,
        url: '/',
      }),
    });
    console.log('[Push] Notification sent');
  } catch(e) {
    console.log('[Push] Send failed:', e.message);
  }
}

// ---- INIT ----
async function init() {
  initTheme();
  setupPWA();

  document.querySelectorAll('.nav-tab').forEach(btn => btn.addEventListener('click', () => showView(btn.dataset.view)));
  el('theme-toggle').addEventListener('click', toggleTheme);
  el('crm-new-btn').addEventListener('click', openCRMLeadModal);
  el('crm-lead-cancel').addEventListener('click', closeCRMLeadModal);
  el('crm-lead-save').addEventListener('click', saveCRMLead);
  el('crm-lead-modal').addEventListener('click', e => { if (e.target === el('crm-lead-modal')) closeCRMLeadModal(); });
  el('crm-detail-close').addEventListener('click', closeCRMLeadDetail);

  el('crm-detail-stage').addEventListener('change', crmToggleLostReasonField);
  el('crm-detail-modal').addEventListener('click', e => { if (e.target === el('crm-detail-modal')) closeCRMLeadDetail(); });
  el('crm-activity-save').addEventListener('click', saveCRMActivity);
  el('crm-task-save').addEventListener('click', createCRMTaskForSelectedLead);
  initCRMFollowup();
  el('crm-trial-save').addEventListener('click', createCRMTrialForSelectedLead);
  el('crm-detail-save').addEventListener('click', saveCRMLeadDetail);

  el('crm-convert-cancel').addEventListener('click', closeCRMConvertModal);
  el('crm-convert-save').addEventListener('click', convertSelectedLeadToMember);
  el('crm-convert-modal').addEventListener('click', e => {
    if (e.target === el('crm-convert-modal')) closeCRMConvertModal();
  });

  el('prev-month').addEventListener('click', () => { if (--state.curMonth < 0) { state.curMonth = 11; state.curYear--; } renderCalendar(); });
  el('next-month').addEventListener('click', () => { if (++state.curMonth > 11) { state.curMonth = 0;  state.curYear++; } renderCalendar(); });

  el('project-btn-cal').addEventListener('click',   () => { if (state.selectedDate) launchProjection('cal', state.selectedDate); });
  el('project-btn-today').addEventListener('click', () => launchProjection('today', todayKey));

  // Projection controls
  el('proj-play').addEventListener('click',  () => { const s = Timer.getState(); if (s.running) Timer.stop(); else Timer.start(); });
  el('proj-reset').addEventListener('click', () => Timer.reset());
  el('proj-skip').addEventListener('click',  () => Timer.skipRound());

  // Section nav
  el('proj-section-prev').addEventListener('click', () => { if (state.projSectionIdx > 0) loadProjSection(state.projSectionIdx - 1); });
  el('proj-section-next').addEventListener('click', () => { if (state.projSectionIdx < state.projSections.length - 1) loadProjSection(state.projSectionIdx + 1); });

  // Class nav
  el('proj-class-prev').addEventListener('click', () => { if (state.projClassIdx > 0) loadProjClass(state.projClassIdx - 1); });
  el('proj-class-next').addEventListener('click', () => { if (state.projClassIdx < state.projClasses.length - 1) loadProjClass(state.projClassIdx + 1); });

  el('close-proj-btn').addEventListener('click', closeProjection);

  document.addEventListener('keydown', e => {
    const inProj = !el('projection').classList.contains('hidden');
    if (e.key === 'Escape') closeProjection();
    if (e.key === ' ' && inProj) { e.preventDefault(); el('proj-play').click(); }
    if (e.key === 'ArrowRight' && inProj) el('proj-section-next').click();
    if (e.key === 'ArrowLeft'  && inProj) el('proj-section-prev').click();
    if (e.key === 'ArrowUp'    && inProj) el('proj-class-prev').click();
    if (e.key === 'ArrowDown'  && inProj) el('proj-class-next').click();
  });

  // Auto-refresh token every 20 minutes
  setInterval(async () => {
    if (Auth.isLoggedIn()) {
      await Auth.refreshSession();
      console.log('[Auth] Token refreshed');
    }
  }, 20 * 60 * 1000);

  // Refresh when app comes back to foreground.
  // A temporary network failure must not throw the user back to login.
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible' && Auth.isLoggedIn()) {
      const refreshed = await Auth.refreshSession();
      if (!refreshed) {
        console.warn('[Auth] Foreground refresh failed; keeping saved session for retry');
      }
    }
  });

  // Refresh on user interaction after inactivity
  let lastActivity = Date.now();
  document.addEventListener('touchstart', async () => {
    const now = Date.now();
    if (now - lastActivity > 30 * 60 * 1000) { // 30 min inactive
      if (Auth.isLoggedIn()) await Auth.refreshSession();
    }
    lastActivity = now;
  });

  // Push notifications setup
  setupPushNotifications();

  Timer.onTick = updateTimerUI;
  Timer.onDone = () => { showToast('¡Tiempo!', 3000); if (navigator.vibrate) navigator.vibrate([200, 100, 200]); };

  // Login
  el('login-btn').addEventListener('click', async () => {
    const email    = el('login-email').value.trim();
    const password = el('login-password').value;
    const remember = el('remember-me').checked;
    const errEl    = el('login-error');
    const btn      = el('login-btn');
    errEl.classList.add('hidden');
    btn.textContent = 'Entrando...'; btn.disabled = true;
    try {
      await Auth.signIn(email, password, remember);
      const role = await RoleAPI.getRole();
      if (role === 'atleta') await showAtleta();
      else if (['master_admin','admin','coach','sales'].includes(role)) await showApp();
      else throw new Error('Tu usuario no tiene un rol válido en esta organización');
    }
    catch(e) { errEl.textContent = e.message; errEl.classList.remove('hidden'); }
    finally { btn.innerHTML = '<i class="ti ti-login"></i> Entrar'; btn.disabled = false; }
  });
  el('login-password').addEventListener('keydown', e => { if (e.key === 'Enter') el('login-btn').click(); });

  // Logout admin/coach
  el('logout-btn').addEventListener('click', async () => { await Auth.signOut(); showLogin(); });
  // Logout atleta
  el('logout-atleta').addEventListener('click', async () => { await Auth.signOut(); showLogin(); });

  // Theme toggle atleta
  el('theme-toggle-atleta').addEventListener('click', toggleTheme);

  // Create user button
  el('create-user-btn').addEventListener('click', () => {
    el('cu-name').value = '';
    el('cu-email').value = '';
    el('cu-password').value = '';
    configureCreateUserRoles();
    el('cu-error').classList.add('hidden');
    el('cu-result').classList.add('hidden');
    el('create-user-modal').classList.remove('hidden');
  });
  el('cu-cancel').addEventListener('click', () => el('create-user-modal').classList.add('hidden'));
  el('cu-save').addEventListener('click', async () => {
    const name     = el('cu-name').value.trim();
    const email    = el('cu-email').value.trim();
    const password = el('cu-password').value.trim();
    const role     = state.role === 'master_admin' ? el('cu-role').value : 'atleta';
    if (!canCreateRole(state.role, role)) {
      el('cu-error').textContent = 'No tienes permisos para crear ese rol';
      el('cu-error').classList.remove('hidden');
      return;
    }
    const errEl    = el('cu-error');
    const resEl    = el('cu-result');
    const btn      = el('cu-save');

    errEl.classList.add('hidden');
    resEl.classList.add('hidden');

    if (!email || !password) {
      errEl.textContent = 'Email y contraseña son obligatorios';
      errEl.classList.remove('hidden');
      return;
    }
    if (password.length < 12) {
      errEl.textContent = 'La contraseña inicial debe tener al menos 12 caracteres y ser única para cada usuario';
      errEl.classList.remove('hidden');
      return;
    }

    btn.textContent = 'Creando...'; btn.disabled = true;
    try {
      const data = await AdminAPI.createUser(email, password, role, name);
      resEl.textContent = `✓ Usuario creado: ${email}`;
      resEl.className = 'cu-result show';
      AthleteAPI.clearCache();
      showToast(`✓ ${name || email} creado como ${role}`);
      // Clear form for next user
      el('cu-name').value = '';
      el('cu-email').value = '';
      el('cu-password').value = '';
    } catch(e) {
      errEl.textContent = e.message || 'Error al crear usuario';
      errEl.classList.remove('hidden');
    } finally {
      btn.innerHTML = '<i class="ti ti-user-plus"></i> Crear';
      btn.disabled = false;
    }
  });

  // Change password buttons
  el('change-pass-btn').addEventListener('click', () => showPassModal());
  el('change-pass-atleta').addEventListener('click', () => showPassModal());
  el('pass-cancel').addEventListener('click', () => el('pass-modal').classList.add('hidden'));
  el('pass-modal').addEventListener('click', e => {
    if (e.target === el('pass-modal')) el('pass-modal').classList.add('hidden');
  });
  el('pass-save').addEventListener('click', async () => {
    const np = el('new-password').value;
    const cp = el('confirm-password').value;
    const errEl = el('pass-error');
    errEl.classList.add('hidden');
    if (np.length < 6) { errEl.textContent = 'Mínimo 6 caracteres'; errEl.classList.remove('hidden'); return; }
    if (np !== cp)     { errEl.textContent = 'Las contraseñas no coinciden'; errEl.classList.remove('hidden'); return; }
    try {
      await PasswordAPI.change(np);
      el('pass-modal').classList.add('hidden');
      el('new-password').value = '';
      el('confirm-password').value = '';
      showToast('¡Contraseña actualizada!');
    } catch(e) { errEl.textContent = e.message; errEl.classList.remove('hidden'); }
  });

  // Athlete settings: existing action handlers remain unchanged.
  const athleteSettings=document.querySelector('#app-atleta .topbar-actions');
  const settingsToggle=athleteSettings.querySelector('.athlete-settings-toggle');
  settingsToggle.onclick=()=>{const open=athleteSettings.classList.toggle('settings-open');settingsToggle.setAttribute('aria-expanded',String(open));};
  document.addEventListener('click',e=>{if(!athleteSettings.contains(e.target)){athleteSettings.classList.remove('settings-open');settingsToggle.setAttribute('aria-expanded','false');}});
  // Atleta nav tabs
  const athleteNav = document.querySelector('#app-atleta > .nav-tabs');
  const moreToggle = athleteNav.querySelector('.athlete-more-toggle');
  const closeMore = () => { athleteNav.classList.remove('more-open'); moreToggle.setAttribute('aria-expanded','false'); };
  moreToggle.onclick = () => { const open=athleteNav.classList.toggle('more-open'); moreToggle.setAttribute('aria-expanded',String(open)); };
  document.addEventListener('click', e => { if (!athleteNav.contains(e.target)) closeMore(); });
  document.addEventListener('keydown', e => { if(e.key==='Escape') closeMore(); });
  document.querySelectorAll('[data-aview]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-aview]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      moreToggle.classList.toggle('active',['tomorrow','classes','competitions','hyrox-race'].includes(btn.dataset.aview));
      closeMore();
      document.querySelectorAll('#app-atleta .view').forEach(s => s.classList.remove('active'));
      el(`aview-${btn.dataset.aview}`).classList.add('active');
      if (btn.dataset.aview === 'dashboard')   renderAthleteDashboard();
      if (btn.dataset.aview === 'bookings') BookingUI.render('booking-athlete');
      if (btn.dataset.aview === 'leaderboard') renderGlobalLeaderboard('aview-leaderboard');
      if (btn.dataset.aview === 'classes')     renderClasses('aclasses-list', 'aclasses-date-label');
      if (btn.dataset.aview === 'competitions') CompetitionControl.render('competition-athlete');
      if (btn.dataset.aview === 'hyrox-race') RaceControl.render('race-control-athlete');
    });
  });

  // Profile modal
  el('profile-save-btn').addEventListener('click', async () => {
    const userId   = Auth.getUser()?.id;
    const name     = el('profile-name-input').value.trim();
    const fileInput = el('profile-avatar-input');
    const btn      = el('profile-save-btn');
    const errEl    = el('profile-error');
    errEl.classList.add('hidden');
    btn.textContent = 'Guardando...'; btn.disabled = true;

    let avatarUrl = state.profile?.avatar_url;
    if (fileInput.files[0]) {
      const url = await ProfileAPI.uploadAvatar(userId, fileInput.files[0]);
      if (url) avatarUrl = url;
      else { errEl.textContent = 'Error al subir foto'; errEl.classList.remove('hidden'); btn.innerHTML = '<i class="ti ti-check"></i> Guardar'; btn.disabled = false; return; }
    }

    const gender = el('profile-gender-input').value;
    const ok = await ProfileAPI.save(userId, name, avatarUrl, gender);
    btn.innerHTML = '<i class="ti ti-check"></i> Guardar'; btn.disabled = false;
    if (ok) {
      state.profile = { ...state.profile, full_name: name, avatar_url: avatarUrl, gender };
      AthleteAPI.clearCache();
      updateAtletaTopbar(state.profile);
      el('profile-modal').classList.add('hidden');
      showToast('¡Perfil actualizado!');
      renderAthleteDashboard();
    } else {
      errEl.textContent = 'Error al guardar'; errEl.classList.remove('hidden');
    }
  });

  // Avatar preview
  el('profile-avatar-input').addEventListener('change', e => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
      el('profile-avatar-preview').innerHTML = `<img src="${ev.target.result}" />`;
    };
    reader.readAsDataURL(file);
  });

  el('profile-cancel-btn').addEventListener('click', () => el('profile-modal').classList.add('hidden'));

  const session = Auth.loadSession();
  if (session && Auth.isLoggedIn()) {
    // If the access token expired while the app was closed, renew it first.
    // Only show login when there is no usable saved session.
    if (Auth.isTokenExpired()) {
      const refreshed = await Auth.refreshSession();
      if (!refreshed) {
        console.warn('[Auth] Startup refresh failed');
        showLogin();
        return;
      }
    }
    const role = await RoleAPI.getRole();
    if (role === 'atleta') await showAtleta();
    else await showApp();
  } else {
    showLogin();
  }
}

// ---- CRM (admin only) ----
const CRM_STAGES = [
  { id:'new',             label:'Nuevos' },
  { id:'contacted',       label:'Contactados' },
  { id:'trial_scheduled', label:'Prueba agendada' },
  { id:'trial_completed', label:'Prueba realizada' },
  { id:'negotiating',     label:'Negociación' },
  { id:'won',             label:'Ganados' },
  { id:'lost',            label:'Perdidos' },
];

const CRM_SOURCE_LABELS = {
  walk_in:'Walk-in', instagram:'Instagram', facebook:'Facebook',
  whatsapp:'WhatsApp', website:'Website', referral:'Referido',
  event:'Evento', other:'Otro'
};

const CRM_ACTIVITY_LABELS = {
  call:'Llamada',
  whatsapp:'WhatsApp',
  email:'Email',
  note:'Nota',
  visit:'Visita',
  trial:'Prueba',
  stage_change:'Cambio de etapa'
};

const CRM_OUTCOME_LABELS = {
  no_answer:'No respondió', interested:'Interesado', trial_requested:'Quiere prueba',
  follow_up:'Seguimiento', thinking:'Lo está pensando', not_interested:'No interesado', won:'Ganado',
  price_objection:'Objeción de precio', schedule_objection:'Objeción de horario', location_objection:'Objeción de ubicación'
};
const CRM_OBJECTION_LABELS = {
  price:'Precio', schedule:'Horario', location:'Ubicación', commitment:'Compromiso',
  competition:'Competencia', needs_more_info:'Necesita información', other:'Otra'
};

let crmSelectedLead = null;
let crmStaff = [];
let crmLeadOwnerFilter = 'all';
let crmDashboardPeriod = '30';
let crmSearchQuery = '';
let crmStageFilter = 'all';
let crmSourceFilter = 'all';
let crmAssigneeFilter = 'all';
let crmAttentionFilter = false;

function crmFormatFollowUp(value) {
  if (!value) return '';
  const d = new Date(value);
  return d.toLocaleString('es-MX', {
    day:'2-digit', month:'short', hour:'2-digit', minute:'2-digit'
  });
}

function crmTodayRange() {
  const now = new Date();
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const end = new Date(now);
  end.setHours(23, 59, 59, 999);
  return { start, end };
}

function crmTaskIsDueToday(task) {
  if (!task?.due_at || task.status !== 'pending') return false;
  const due = new Date(task.due_at);
  const now = new Date();
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone:'America/Mexico_City', year:'numeric', month:'2-digit', day:'2-digit' });
  return Number.isFinite(due.getTime()) && due >= now && fmt.format(due) === fmt.format(now);
}

function crmTaskIsOverdue(task) {
  if (!task?.due_at || task.status !== 'pending') return false;
  const due = new Date(task.due_at);
  return Number.isFinite(due.getTime()) && due < new Date();
}

function crmStaffName(userId) {
  if (!userId) return 'Sin asignar';
  return crmStaff.find(s => s.id === userId)?.full_name || 'Usuario';
}

function crmStaffRoleLabel(role) {
  return {
    owner: 'Owner',
    admin: 'Admin',
    coach: 'Coach',
    sales: 'Ventas'
  }[role] || role || '';
}


async function openCRMSalesTeamModal() {
  if (!['master_admin','admin'].includes(state.role)) return;
  const modal = el('crm-sales-team-modal');
  const list = el('crm-sales-team-list');
  if (!modal || !list) return;
  modal.classList.remove('hidden');
  list.innerHTML = '<div class="atleta-loading"><i class="ti ti-loader-2"></i> Cargando equipo...</div>';

  const people = await CRMAPI.listSalesTeamCandidates();
  if (!people.length) {
    list.innerHTML = '<div class="crm-empty">No hay personal disponible.</div>';
    return;
  }

  list.innerHTML = people.map(p => {
    const initials = (p.full_name || 'U').split(/\s+/).slice(0,2).map(x => x[0] || '').join('').toUpperCase();
    return `
      <label class="crm-team-person">
        <div class="crm-team-person-main">
          <div class="crm-team-avatar">${escHtml(initials)}</div>
          <div>
            <div class="crm-team-person-name">${escHtml(p.full_name || 'Sin nombre')}</div>
            <div class="crm-team-person-meta">${escHtml(crmStaffRoleLabel(p.role))}${p.active_leads ? ` · ${p.active_leads} lead${p.active_leads === 1 ? '' : 's'} activo${p.active_leads === 1 ? '' : 's'}` : ''}</div>
          </div>
        </div>
        <span class="crm-team-toggle">
          <input type="checkbox" data-user-id="${p.user_id}" ${p.in_sales_team ? 'checked' : ''}>
          En ventas
        </span>
      </label>`;
  }).join('');

  list.querySelectorAll('input[data-user-id]').forEach(input => {
    input.addEventListener('change', async () => {
      input.disabled = true;
      const enabled = input.checked;
      const ok = await CRMAPI.setSalesTeamMember(input.dataset.userId, enabled);
      if (!ok) {
        input.checked = !enabled;
        showToast('No se pudo actualizar el equipo');
      } else {
        showToast(enabled ? 'Agregado al equipo de ventas' : 'Quitado del equipo de ventas');
        crmStaff = await CRMAPI.listStaff();
        await renderCRM();
      }
      input.disabled = false;
    });
  });
}

function closeCRMSalesTeamModal() {
  el('crm-sales-team-modal')?.classList.add('hidden');
}

function crmAssigneeOptions(selectedId = null, includeUnassigned = true) {
  const unassigned = includeUnassigned
    ? `<option value=""${!selectedId ? ' selected' : ''}>Sin asignar</option>`
    : '';

  return unassigned + crmStaff.map(s => `
    <option value="${s.id}"${s.id === selectedId ? ' selected' : ''}>
      ${escHtml(s.full_name)} · ${escHtml(crmStaffRoleLabel(s.role))}
    </option>
  `).join('');
}


function crmPeriodStart(period) {
  if (period === 'all') return null;
  const days = Number(period) || 30;
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  // Include today as day 1, so a 30-day view spans exactly 30 calendar dates.
  d.setDate(d.getDate() - (days - 1));
  return d;
}

function crmPercent(value) {
  if (!Number.isFinite(value)) return '0%';
  return `${Math.round(value * 100)}%`;
}

function crmDaysBetween(start, end) {
  const a = new Date(start);
  const b = new Date(end);
  const ms = b - a;
  return Number.isFinite(ms) && ms >= 0 ? ms / 86400000 : null;
}

function crmStageLabel(stageId) {
  return CRM_STAGES.find(s => s.id === stageId)?.label || stageId;
}

function renderCRMDashboard(allLeads, tasks, staff) {
  const root = el('crm-dashboard');
  if (!root) return;

  const start = crmPeriodStart(crmDashboardPeriod);

  const periodLeads = start
    ? allLeads.filter(l => {
        const created = new Date(l.created_at);
        return Number.isFinite(created.getTime()) && created >= start && created <= new Date();
      })
    : [...allLeads];

  const won = periodLeads.filter(l => l.stage === 'won');
  const lost = periodLeads.filter(l => l.stage === 'lost');
  const active = periodLeads.filter(l => !['won', 'lost'].includes(l.stage));
  const pipelineActive = allLeads.filter(l => !['won', 'lost'].includes(l.stage)).length;
  const trialsScheduled = periodLeads.filter(l =>
    ['trial_scheduled','trial_completed','negotiating','won'].includes(l.stage)
  ).length;
  const trialsCompleted = periodLeads.filter(l =>
    ['trial_completed','negotiating','won'].includes(l.stage)
  ).length;

  const conversionRate = periodLeads.length ? won.length / periodLeads.length : 0;
  const closedCount = won.length + lost.length;
  const closeRate = closedCount ? won.length / closedCount : 0;

  const cycleDays = won
    .filter(l => l.closed_at)
    .map(l => crmDaysBetween(l.created_at, l.closed_at))
    .filter(v => v !== null);
  const avgCycle = cycleDays.length
    ? cycleDays.reduce((a,b) => a + b, 0) / cycleDays.length
    : null;

  const pendingTasks = tasks.filter(t => t.status === 'pending');
  const overdueTasks = pendingTasks.filter(crmTaskIsOverdue);
  const dueToday = pendingTasks.filter(crmTaskIsDueToday);
  const attentionLeads = allLeads.filter(crmLeadNeedsAttention);

  // Funnel
  const funnelData = CRM_STAGES
    .filter(s => !['lost'].includes(s.id))
    .map(stage => ({
      ...stage,
      count: periodLeads.filter(l => l.stage === stage.id).length
    }));
  const funnelMax = Math.max(1, ...funnelData.map(x => x.count));

  // Sources
  const sourceIds = [...new Set(periodLeads.map(l => l.source || 'other'))];
  const sourceRows = sourceIds.map(source => {
    const rows = periodLeads.filter(l => (l.source || 'other') === source);
    const wins = rows.filter(l => l.stage === 'won').length;
    const losses = rows.filter(l => l.stage === 'lost').length;
    return {
      source,
      label: CRM_SOURCE_LABELS[source] || source,
      leads: rows.length,
      wins,
      losses,
      rate: rows.length ? wins / rows.length : 0
    };
  }).sort((a,b) => b.leads - a.leads);

  const bestSource = [...sourceRows]
    .filter(r => r.leads >= 5)
    .sort((a,b) => (b.rate - a.rate) || (b.wins - a.wins))[0];

  // Staff performance
  const staffRows = (staff || []).map(person => {
    const assigned = periodLeads.filter(l => l.assigned_to === person.id);
    const wins = assigned.filter(l => l.stage === 'won').length;
    const opens = assigned.filter(l => !['won','lost'].includes(l.stage)).length;
    const personTasks = pendingTasks.filter(t => t.assigned_to === person.id);
    const overdue = personTasks.filter(crmTaskIsOverdue).length;
    return {
      ...person,
      leads: assigned.length,
      wins,
      opens,
      rate: assigned.length ? wins / assigned.length : 0,
      pending: personTasks.length,
      overdue
    };
  }).sort((a,b) => (b.wins - a.wins) || (b.leads - a.leads));

  const unassigned = periodLeads.filter(l => !l.assigned_to).length;

  // Lost reasons
  const lostReasonMap = {};
  lost.forEach(lead => {
    const reason = (lead.lost_reason || 'Sin motivo registrado').trim();
    lostReasonMap[reason] = (lostReasonMap[reason] || 0) + 1;
  });

  const lostReasonRows = Object.entries(lostReasonMap)
    .map(([reason, count]) => ({
      reason,
      count,
      rate: lost.length ? count / lost.length : 0
    }))
    .sort((a, b) => b.count - a.count);

  root.innerHTML = `
    <div class="crm-dashboard-top">
      <div>
        <div class="crm-dashboard-title">Dashboard comercial</div>
        <div class="checkins-subtitle">Salud del pipeline y rendimiento de ventas</div>
      </div>
      <div class="crm-period-tabs">
        <button class="crm-period-btn${crmDashboardPeriod === '30' ? ' active' : ''}" data-period="30">30 días</button>
        <button class="crm-period-btn${crmDashboardPeriod === '90' ? ' active' : ''}" data-period="90">90 días</button>
        <button class="crm-period-btn${crmDashboardPeriod === 'all' ? ' active' : ''}" data-period="all">Todo</button>
      </div>
    </div>

    <div class="crm-kpi-grid">
      <div class="crm-kpi-card">
        <div class="crm-kpi-label">Nuevos leads · período</div>
        <div class="crm-kpi-value">${periodLeads.length}</div>
        <div class="crm-kpi-sub">${pipelineActive} activos en pipeline total</div>
      </div>
      <div class="crm-kpi-card">
        <div class="crm-kpi-label">Conversión · cohorte de captación</div>
        <div class="crm-kpi-value">${crmPercent(conversionRate)}</div>
        <div class="crm-kpi-sub">${won.length} ganados de ${periodLeads.length}</div>
      </div>
      <div class="crm-kpi-card">
        <div class="crm-kpi-label">Cierre · cohorte de captación</div>
        <div class="crm-kpi-value">${crmPercent(closeRate)}</div>
        <div class="crm-kpi-sub">${won.length} ganados · ${lost.length} perdidos</div>
      </div>
      <div class="crm-kpi-card">
        <div class="crm-kpi-label">Ciclo de venta registrado</div>
        <div class="crm-kpi-value">${avgCycle === null ? '—' : `${avgCycle.toFixed(1)}d`}</div>
        <div class="crm-kpi-sub">${cycleDays.length} ventas con fecha de cierre</div>
      </div>
      <div class="crm-kpi-card${overdueTasks.length ? ' warning' : ''}">
        <div class="crm-kpi-label">Seguimientos vencidos</div>
        <div class="crm-kpi-value">${overdueTasks.length}</div>
        <div class="crm-kpi-sub">${dueToday.length} pendientes para el resto de hoy · todas las fechas</div>
      </div>
      <div class="crm-kpi-card${attentionLeads.length ? ' warning' : ''}">
        <div class="crm-kpi-label">Atención requerida</div>
        <div class="crm-kpi-value">${attentionLeads.length}</div>
        <div class="crm-kpi-sub">Leads activos estancados / vencidos · total</div>
      </div>
    </div>

    <div class="crm-insight-grid">
      <div class="crm-analytics-card">
        <div class="crm-analytics-head">
          <div>
            <div class="crm-analytics-title">Embudo</div>
            <div class="crm-analytics-sub">Etapa actual de leads captados en el período</div>
          </div>
        </div>
        <div class="crm-funnel-list">
          ${funnelData.map(row => `
            <div class="crm-funnel-row">
              <div class="crm-funnel-label">${escHtml(row.label)}</div>
              <div class="crm-funnel-track">
                <div class="crm-funnel-fill" style="width:${Math.max(row.count ? 6 : 0, (row.count / funnelMax) * 100)}%"></div>
              </div>
              <div class="crm-funnel-count">${row.count}</div>
            </div>
          `).join('')}
          <div class="crm-funnel-row lost">
            <div class="crm-funnel-label">Perdidos</div>
            <div class="crm-funnel-track">
              <div class="crm-funnel-fill" style="width:${Math.max(lost.length ? 6 : 0, (lost.length / funnelMax) * 100)}%"></div>
            </div>
            <div class="crm-funnel-count">${lost.length}</div>
          </div>
        </div>
      </div>

      <div class="crm-analytics-card">
        <div class="crm-analytics-head">
          <div>
            <div class="crm-analytics-title">Fuentes de leads</div>
            <div class="crm-analytics-sub">${bestSource ? `Mejor conversión: ${escHtml(bestSource.label)} · ${crmPercent(bestSource.rate)} (mín. 5 leads)` : 'Se requieren al menos 5 leads por fuente para comparar conversión'}</div>
          </div>
        </div>
        <div class="crm-source-table">
          <div class="crm-source-row crm-source-head">
            <span>Fuente</span><span>Leads</span><span>Ganados</span><span>Conv.</span>
          </div>
          ${sourceRows.length ? sourceRows.map(row => `
            <div class="crm-source-row">
              <span>${escHtml(row.label)}</span>
              <span>${row.leads}</span>
              <span>${row.wins}</span>
              <span><strong>${crmPercent(row.rate)}</strong></span>
            </div>
          `).join('') : `<div class="crm-analytics-empty">Sin leads en este periodo.</div>`}
        </div>
      </div>

      <div class="crm-analytics-card">
        <div class="crm-analytics-head">
          <div>
            <div class="crm-analytics-title">Motivos de pérdida</div>
            <div class="crm-analytics-sub">${lost.length ? `${lost.length} oportunidades perdidas en el periodo` : 'Todavía no hay oportunidades perdidas'}</div>
          </div>
        </div>
        <div class="crm-loss-list">
          ${lostReasonRows.length ? lostReasonRows.map(row => `
            <div class="crm-loss-row">
              <div class="crm-loss-main">
                <span class="crm-loss-reason">${escHtml(row.reason)}</span>
                <span class="crm-loss-count">${row.count}</span>
              </div>
              <div class="crm-loss-track">
                <div class="crm-loss-fill" style="width:${Math.max(5, row.rate * 100)}%"></div>
              </div>
              <div class="crm-loss-percent">${crmPercent(row.rate)}</div>
            </div>
          `).join('') : `<div class="crm-analytics-empty">Cuando un lead se pierda, aquí veremos por qué.</div>`}
        </div>
      </div>

      <div class="crm-analytics-card crm-team-card">
        <div class="crm-analytics-head">
          <div>
            <div class="crm-analytics-title">Equipo comercial</div>
            <div class="crm-analytics-sub">${unassigned} leads captados en el período sin responsable</div>
          </div>
        </div>
        <div class="crm-team-list">
          ${staffRows.length ? staffRows.map(person => `
            <div class="crm-team-row">
              <div class="crm-team-person">
                <div class="crm-team-avatar">${escHtml((person.full_name || '?').split(' ').map(x => x[0]).join('').slice(0,2).toUpperCase())}</div>
                <div>
                  <div class="crm-team-name">${escHtml(person.full_name)}</div>
                  <div class="crm-team-role">${escHtml(crmStaffRoleLabel(person.role))}</div>
                </div>
              </div>
              <div class="crm-team-metric"><strong>${person.leads}</strong><span>leads</span></div>
              <div class="crm-team-metric"><strong>${person.wins}</strong><span>ganados</span></div>
              <div class="crm-team-metric"><strong>${crmPercent(person.rate)}</strong><span>conv.</span></div>
              <div class="crm-team-metric${person.overdue ? ' danger' : ''}"><strong>${person.overdue}</strong><span>vencidas</span></div>
            </div>
          `).join('') : `<div class="crm-analytics-empty">No hay staff comercial disponible.</div>`}
        </div>
      </div>
    </div>
  `;

  root.querySelectorAll('.crm-period-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      crmDashboardPeriod = btn.dataset.period;
      await renderCRM();
    });
  });
}



function crmNormalizeText(value) {
  return (value || '')
    .toString()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}


function crmHoursSince(dateValue) {
  if (!dateValue) return null;
  const d = new Date(dateValue);
  const ms = Date.now() - d.getTime();
  if (!Number.isFinite(ms)) return null;
  return ms / 3600000;
}

function crmLeadNeedsAttention(lead) {
  if (!lead || ['won','lost'].includes(lead.stage)) return false;

  const overdueFollowUp = lead.next_follow_up_at &&
    new Date(lead.next_follow_up_at).getTime() < Date.now();

  const staleHours = crmHoursSince(lead.updated_at || lead.created_at);
  const staleByStage =
    (lead.stage === 'new' && staleHours !== null && staleHours >= 24) ||
    (
      ['contacted','trial_scheduled','trial_completed','negotiating'].includes(lead.stage) &&
      staleHours !== null &&
      staleHours >= 72
    );

  return Boolean(overdueFollowUp || staleByStage);
}

function crmLeadAttentionReason(lead) {
  if (!lead) return '';

  if (lead.next_follow_up_at &&
      new Date(lead.next_follow_up_at).getTime() < Date.now()) {
    return 'Seguimiento vencido';
  }

  const hours = crmHoursSince(lead.updated_at || lead.created_at);

  if (lead.stage === 'new' && hours !== null && hours >= 24) {
    return 'Nuevo sin atender +24h';
  }

  if (
    ['contacted','trial_scheduled','trial_completed','negotiating'].includes(lead.stage) &&
    hours !== null &&
    hours >= 72
  ) {
    return 'Sin movimiento +72h';
  }

  return '';
}

function crmWhatsAppUrl(phone, leadName) {
  const digits = (phone || '').replace(/\D/g, '');
  if (!digits) return null;

  const normalized = digits.length === 10 ? `52${digits}` : digits;
  const message = encodeURIComponent(
    `Hola ${leadName || ''}, soy de Hub Mind. Te escribo para dar seguimiento a tu interés.`
  );

  return `https://wa.me/${normalized}?text=${message}`;
}

function renderCRMAdvancedFilters(allLeads) {
  const wrap = el('crm-advanced-filters');
  if (!wrap) return;

  const sources = [...new Set(allLeads.map(l => l.source).filter(Boolean))]
    .sort((a,b) => (CRM_SOURCE_LABELS[a] || a).localeCompare(CRM_SOURCE_LABELS[b] || b));

  wrap.innerHTML = `
    <div class="crm-search-wrap">
      <i class="ti ti-search"></i>
      <input class="field-input" id="crm-search-input" placeholder="Buscar nombre, teléfono, email o notas..." value="${escHtml(crmSearchQuery)}" />
    </div>

    <select class="field-input crm-filter-select" id="crm-filter-stage">
      <option value="all">Todas las etapas</option>
      ${CRM_STAGES.map(s => `<option value="${s.id}"${crmStageFilter === s.id ? ' selected' : ''}>${escHtml(s.label)}</option>`).join('')}
    </select>

    <select class="field-input crm-filter-select" id="crm-filter-source">
      <option value="all">Todas las fuentes</option>
      ${sources.map(source => `<option value="${source}"${crmSourceFilter === source ? ' selected' : ''}>${escHtml(CRM_SOURCE_LABELS[source] || source)}</option>`).join('')}
    </select>

    <select class="field-input crm-filter-select" id="crm-filter-assignee">
      <option value="all">Todos los responsables</option>
      <option value="unassigned"${crmAssigneeFilter === 'unassigned' ? ' selected' : ''}>Sin asignar</option>
      ${crmStaff.map(person => `<option value="${person.id}"${crmAssigneeFilter === person.id ? ' selected' : ''}>${escHtml(person.full_name)}</option>`).join('')}
    </select>

    <button class="btn-secondary crm-attention-toggle${crmAttentionFilter ? ' active' : ''}" id="crm-attention-filter">
      <i class="ti ti-alert-circle"></i> Requieren atención
    </button>

    <button class="btn-secondary crm-clear-filters" id="crm-clear-filters">
      <i class="ti ti-filter-off"></i> Limpiar
    </button>
  `;

  const searchInput = el('crm-search-input');
  let searchTimer = null;

  searchInput?.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
      crmSearchQuery = searchInput.value;
      await renderCRM();
    }, 180);
  });

  el('crm-filter-stage')?.addEventListener('change', async e => {
    crmStageFilter = e.target.value;
    await renderCRM();
  });

  el('crm-filter-source')?.addEventListener('change', async e => {
    crmSourceFilter = e.target.value;
    await renderCRM();
  });

  el('crm-filter-assignee')?.addEventListener('change', async e => {
    crmAssigneeFilter = e.target.value;
    await renderCRM();
  });

  el('crm-attention-filter')?.addEventListener('click', async () => {
    crmAttentionFilter = !crmAttentionFilter;
    await renderCRM();
  });

  el('crm-clear-filters')?.addEventListener('click', async () => {
    crmSearchQuery = '';
    crmStageFilter = 'all';
    crmSourceFilter = 'all';
    crmAssigneeFilter = 'all';
    crmAttentionFilter = false;
    crmLeadOwnerFilter = 'all';
    await renderCRM();
  });
}

function crmApplyAdvancedFilters(leads) {
  const q = crmNormalizeText(crmSearchQuery);

  return leads.filter(lead => {
    if (crmStageFilter !== 'all' && lead.stage !== crmStageFilter) return false;
    if (crmSourceFilter !== 'all' && lead.source !== crmSourceFilter) return false;

    if (crmAssigneeFilter === 'unassigned' && lead.assigned_to) return false;
    if (
      crmAssigneeFilter !== 'all' &&
      crmAssigneeFilter !== 'unassigned' &&
      lead.assigned_to !== crmAssigneeFilter
    ) return false;

    if (crmAttentionFilter && !crmLeadNeedsAttention(lead)) return false;

    if (q) {
      const haystack = crmNormalizeText([
        lead.full_name,
        lead.phone,
        lead.email,
        lead.notes,
        lead.lost_reason,
        CRM_SOURCE_LABELS[lead.source] || lead.source
      ].filter(Boolean).join(' '));

      if (!haystack.includes(q)) return false;
    }

    return true;
  });
}

function crmToggleLostReasonField() {
  const stage = el('crm-detail-stage')?.value;
  const group = el('crm-lost-reason-group');
  if (!group) return;
  group.classList.toggle('hidden', stage !== 'lost');
}


async function crmChangeLeadStage(lead, nextStage) {
  const previousStage = lead.stage;
  if (!nextStage || nextStage === previousStage) return true;

  let lostReason = null;

  if (nextStage === 'lost') {
    lostReason = prompt('¿Por qué se perdió este lead?');
    if (lostReason === null) return false;

    lostReason = lostReason.trim();
    if (!lostReason) {
      showToast('Escribe un motivo de pérdida');
      return false;
    }
  }

  const result = await CRMAPI.updateLead(lead.id, {
    stage: nextStage,
    lost_reason: nextStage === 'lost' ? lostReason : null
  });

  if (!result) {
    showToast('Error al mover lead');
    return false;
  }

  const fromLabel = CRM_STAGES.find(s => s.id === previousStage)?.label || previousStage;
  const toLabel = CRM_STAGES.find(s => s.id === nextStage)?.label || nextStage;
  const reasonSuffix = nextStage === 'lost' && lostReason
    ? ` · Motivo: ${lostReason}`
    : '';

  await CRMAPI.createActivity(
    lead.id,
    'stage_change',
    `${fromLabel} → ${toLabel}${reasonSuffix}`
  );

  showToast(`✓ ${lead.full_name} → ${toLabel}`);
  return true;
}

function crmPriorityMeta(level) {
  const map = {
    hot: { label: 'HOT', icon: 'ti-flame' },
    warm: { label: 'WARM', icon: 'ti-bolt' },
    attention: { label: 'ATTENTION', icon: 'ti-alert-triangle' },
    normal: { label: 'ACTIVE', icon: 'ti-circle-check' }
  };
  return map[level] || map.normal;
}

function renderCRMSalesCommandCenter(queue, allLeads, autopilot = {}) {
  const root = el('crm-sales-command-center');
  if (!root) return;

  const openQueue = (queue || []).filter(item => !['won','lost'].includes(item.stage));
  const top = openQueue.slice(0, 6);
  const hotCount = openQueue.filter(item => item.priority_level === 'hot').length;
  const urgentCount = openQueue.filter(item => Number(item.priority_score || 0) >= 70).length;

  root.innerHTML = `
    <div class="crm-command-head">
      <div>
        <div class="crm-command-eyebrow">SALES COMMAND CENTER</div>
        <div class="crm-command-title"><i class="ti ti-target-arrow"></i> Prioridad hoy</div>
        <div class="crm-command-sub">Tu siguiente acción comercial, ordenada por urgencia.</div>
      </div>
      <div class="crm-command-summary">
        <span><strong>${hotCount}</strong> hot</span>
        <span><strong>${urgentCount}</strong> prioritarios</span>
        <span><strong>${Number(autopilot.overdue || 0)}</strong> tareas vencidas</span>
        <span><strong>${Number(autopilot.overdue_leads || 0)}</strong> leads vencidos</span>
        <span><strong>${Number(autopilot.without_next_followup || 0)}</strong> sin próxima fecha</span>
        <span><strong>${Number(autopilot.trials_next_7d || 0)}</strong> pruebas / 7d</span>
        <span><strong>${Number(autopilot.unassigned || 0)}</strong> sin asignar</span>
      </div>
    </div>
    <div class="crm-priority-grid">
      ${top.length ? top.map(item => {
        const meta = crmPriorityMeta(item.priority_level);
        const owner = crmStaffName(item.assigned_to);
        return `
          <button class="crm-priority-card level-${escHtml(item.priority_level || 'normal')}" data-lead-id="${escHtml(item.lead_id)}">
            <div class="crm-priority-top">
              <span class="crm-priority-badge"><i class="ti ${meta.icon}"></i>${meta.label}</span>
              <span class="crm-priority-score">${Number(item.priority_score || 0)}</span>
            </div>
            <div class="crm-priority-name">${escHtml(item.full_name || 'Lead')}</div>
            <div class="crm-priority-reason">${escHtml(item.priority_reason || 'Seguimiento activo')}</div>
            <div class="crm-priority-action"><i class="ti ti-arrow-right"></i>${escHtml(item.recommended_action || 'Continuar seguimiento')}</div>
            <div class="crm-priority-owner"><i class="ti ti-user"></i>${escHtml(owner)}</div>
          </button>`;
      }).join('') : `
        <div class="crm-command-empty">
          <i class="ti ti-circle-check"></i>
          <div><strong>Sin prioridades pendientes</strong><span>La cola comercial está limpia por ahora.</span></div>
        </div>`}
    </div>
  `;

  root.querySelectorAll('.crm-priority-card').forEach(card => {
    card.addEventListener('click', () => {
      const lead = allLeads.find(l => l.id === card.dataset.leadId);
      if (lead) openCRMLeadDetail(lead);
    });
  });
}

function renderCRMRevenueRecovery(data = {}) {
  const root = el('crm-revenue-recovery');
  if (!root) return;
  const m = data.metrics || {};
  const recovery = Array.isArray(data.recovery) ? data.recovery : [];
  const sellers = Array.isArray(data.sellers) ? data.sellers : [];
  const objections = Array.isArray(data.objections) ? data.objections : [];
  const fmt = v => (v === null || v === undefined || Number.isNaN(Number(v))) ? '—' : Number(v).toFixed(Number(v) < 10 ? 1 : 0);

  root.innerHTML = `
    <div class="crm-recovery-head">
      <div>
        <div class="crm-command-eyebrow">REVENUE & RECOVERY ENGINE</div>
        <div class="crm-command-title"><i class="ti ti-chart-arrows-vertical"></i> Conversión y recuperación</div>
        <div class="crm-command-sub">Detecta fugas del pipeline y convierte señales comerciales en acciones.</div>
      </div>
      <span class="crm-engine-live"><i class="ti ti-activity-heartbeat"></i> Motor activo</span>
    </div>
    <div class="crm-recovery-kpis">
      <div><span>1er contacto</span><strong>${fmt(m.avg_first_contact_hours)}h</strong><small>promedio · 30d</small></div>
      <div><span>Prueba → venta</span><strong>${fmt(m.trial_to_won_pct)}%</strong><small>${Number(m.trials_won || 0)} cierres</small></div>
      <div><span>No-shows</span><strong>${Number(m.no_shows_30d || 0)}</strong><small>últimos 30 días</small></div>
      <div><span>Recuperables</span><strong>${Number(m.recoverable_now || 0)}</strong><small>requieren acción</small></div>
    </div>
    <div class="crm-recovery-columns">
      <div class="crm-recovery-box">
        <div class="crm-recovery-box-title"><i class="ti ti-lifebuoy"></i> Recuperar ahora</div>
        ${recovery.length ? recovery.slice(0,5).map(x => `
          <button class="crm-recovery-row" data-lead-id="${escHtml(x.lead_id)}">
            <span><strong>${escHtml(x.full_name || 'Lead')}</strong><small>${escHtml(x.reason || 'Seguimiento pendiente')}</small></span>
            <b>${escHtml(x.action || 'Contactar')}</b>
          </button>`).join('') : '<div class="crm-mini-empty">Sin fugas críticas detectadas.</div>'}
      </div>
      <div class="crm-recovery-box">
        <div class="crm-recovery-box-title"><i class="ti ti-users-group"></i> Carga comercial</div>
        ${sellers.length ? sellers.slice(0,5).map(x => `
          <div class="crm-seller-load"><span><strong>${escHtml(x.full_name || 'Ventas')}</strong><small>${Number(x.open_leads || 0)} leads · ${Number(x.overdue_tasks || 0)} vencidos</small></span><b>${Number(x.won_30d || 0)} ganados</b></div>`).join('') : '<div class="crm-mini-empty">Sin vendedores activos.</div>'}
      </div>
      <div class="crm-recovery-box">
        <div class="crm-recovery-box-title"><i class="ti ti-message-exclamation"></i> Objeciones · 30d</div>
        ${objections.length ? objections.slice(0,5).map(x => `
          <div class="crm-objection-row"><span>${escHtml(crmObjectionLabel(x.objection))}</span><b>${Number(x.count || 0)}</b></div>`).join('') : '<div class="crm-mini-empty">Aún no hay objeciones registradas.</div>'}
      </div>
    </div>`;

  root.querySelectorAll('.crm-recovery-row').forEach(row => row.addEventListener('click', () => {
    const lead = (data.recovery_leads || []).find(l => l.id === row.dataset.leadId);
    if (lead) openCRMLeadDetail(lead);
  }));
}


let crmTrialsPeriod = 'month';
async function renderCRMTrialsCommandCenter(leads) {
  const root = el('crm-trials-command-center');
  if (!root) return;
  root.innerHTML = '<div class="ctcc-empty">Cargando clases de prueba...</div>';
  const now = new Date();
  const localDate = d => [d.getFullYear(), String(d.getMonth()+1).padStart(2,'0'), String(d.getDate()).padStart(2,'0')].join('-');
  let start = null, end = null;
  if (crmTrialsPeriod === 'today') { start = localDate(now); end = start; }
  if (crmTrialsPeriod === 'week') {
    const first = new Date(now); first.setDate(now.getDate() - ((now.getDay()+6)%7));
    const last = new Date(first); last.setDate(first.getDate()+6);
    start = localDate(first); end = localDate(last);
  }
  try {
    const data = await CRMAPI.getTrialsDashboard(start, end);
    const m = data?.metrics || {};
    const safe = v => escHtml(String(v ?? ''));
    const fmt = date => date ? new Date(date).toLocaleString('es-MX',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'}) : '';
    const metrics = [
      ['Pruebas',m.total_trials],['Agendadas',m.scheduled],['Asistieron',m.attended],
      ['No-shows',m.no_shows],['Canceladas',m.cancelled],['Show rate', (m.show_rate ?? 0)+'%'],
      ['Conversiones registradas',m.converted],['Conversión registrada',(m.conversion_rate ?? 0)+'%']
    ];
    const items = (rows, empty) => rows?.length ? rows.map(x => {
      const label = x.status === 'no_show' ? 'No-show' : x.status === 'attended' ? 'Asistió · pendiente de cierre' : x.status === 'scheduled' ? 'Prueba pendiente' : x.status;
      return '<button class="ctcc-item" data-lead-id="'+safe(x.lead_id)+'"><strong>'+safe(x.lead_name || 'Sin nombre')+'</strong><small>'+safe(label)+' · '+safe(fmt(x.scheduled_at))+(x.class_name ? ' · '+safe(x.class_name) : '')+'</small></button>';
    }).join('') : '<div class="ctcc-empty">'+empty+'</div>';
    root.innerHTML = '<div class="ctcc-head"><div><h3>Trial Command Center</h3><p>Agenda y seguimiento comercial · '+safe(data?.period?.start || '')+' a '+safe(data?.period?.end || '')+'</p></div><div class="ctcc-filters">'+
      [['today','Hoy'],['week','Semana'],['month','Mes']].map(([key,label])=>'<button data-trials-period="'+key+'" class="'+(crmTrialsPeriod===key?'active':'')+'">'+label+'</button>').join('')+
      '</div></div><div class="ctcc-metrics">'+metrics.map(([label,value])=>'<div class="ctcc-metric"><strong>'+safe(value ?? 0)+'</strong><span>'+label+'</span></div>').join('')+
      '</div><p class="checkins-subtitle">Conversiones: solo las registradas en Trials; aún no vinculadas automáticamente a membresías.</p>'+
      '<div class="ctcc-columns"><div><h4>Próximas pruebas</h4><div class="ctcc-list">'+items(data?.upcoming,'No hay próximas pruebas en este periodo.')+
      '</div></div><div><h4>Requieren acción</h4><div class="ctcc-list">'+items(data?.action_required,'No hay acciones pendientes en este periodo.')+'</div></div></div>';
    root.querySelectorAll('[data-trials-period]').forEach(btn=>btn.addEventListener('click',()=>{crmTrialsPeriod=btn.dataset.trialsPeriod;renderCRMTrialsCommandCenter(leads);}));
    root.querySelectorAll('[data-lead-id]').forEach(btn=>btn.addEventListener('click',()=>{const lead=leads.find(l=>l.id===btn.dataset.leadId);if(lead)openCRMLeadDetail(lead);else showToast('No se encontró el lead');}));
  } catch (e) {
    console.error('Trials Command Center:',e);
    root.innerHTML='<div class="ctcc-empty">No se pudo cargar el dashboard de pruebas. Revisa los permisos o la conexión.</div>';
  }
}

async function renderCRM() {
  const board = el('crm-board');
  const stats = el('crm-stats');
  if (!board) return;

  board.innerHTML = '<div class="atleta-loading"><i class="ti ti-loader-2"></i> Cargando CRM...</div>';

  await CRMAPI.runRecoveryEngine();

  const [allLeads, tasks, staff, salesQueue, autopilot, revenueRecovery] = await Promise.all([
    CRMAPI.listLeads(),
    CRMAPI.listTasks({ status: 'pending' }),
    CRMAPI.listStaff(),
    CRMAPI.listSalesQueue(),
    CRMAPI.getAutopilotSummary(),
    CRMAPI.getRevenueRecoveryDashboard()
  ]);

  crmStaff = staff || [];
  renderCRMSalesCommandCenter(salesQueue, allLeads, autopilot);
  renderCRMRevenueRecovery({ ...revenueRecovery, recovery_leads: allLeads });

  const currentUserId = Auth.getUser()?.id || null;

  let leads = allLeads;
  if (crmLeadOwnerFilter === 'mine') {
    leads = allLeads.filter(l => l.assigned_to === currentUserId);
  } else if (crmLeadOwnerFilter === 'unassigned') {
    leads = allLeads.filter(l => !l.assigned_to);
  }

  leads = crmApplyAdvancedFilters(leads);

  const leadMap = Object.fromEntries(allLeads.map(l => [l.id, l]));
  const dueToday = tasks.filter(crmTaskIsDueToday);
  const overdueTasks = tasks.filter(crmTaskIsOverdue);

  renderCRMDashboard(allLeads, tasks, crmStaff);
  renderCRMTrialsCommandCenter(allLeads);
  renderCRMAdvancedFilters(allLeads);
  renderCRMOwnerFilters(allLeads, currentUserId);

  if (stats) {
    const open = allLeads.filter(l => !['won','lost'].includes(l.stage)).length;
    const won = allLeads.filter(l => l.stage === 'won').length;
    stats.innerHTML = `
      <span><strong>${allLeads.length}</strong> leads</span>
      <span><strong>${open}</strong> activos</span>
      <span><strong>${won}</strong> ganados</span>
      <span><strong>${dueToday.length}</strong> tareas hoy</span>
      <span><strong>${overdueTasks.length}</strong> vencidas</span>
      ${(crmLeadOwnerFilter !== 'all' || crmSearchQuery || crmStageFilter !== 'all' || crmSourceFilter !== 'all' || crmAssigneeFilter !== 'all' || crmAttentionFilter) ? `<span><strong>${leads.length}</strong> visibles</span>` : ''}`;
  }

  renderCRMTodayTasks([...overdueTasks, ...dueToday], leadMap);

  board.innerHTML = '';

  CRM_STAGES.forEach(stage => {
    const stageLeads = leads.filter(l => l.stage === stage.id);
    const col = document.createElement('div');
    col.className = `crm-column crm-stage-${stage.id}`;
    col.innerHTML = `
      <div class="crm-column-header">
        <span>${stage.label}</span>
        <span class="crm-count">${stageLeads.length}</span>
      </div>
      <div class="crm-column-body"></div>`;

    const body = col.querySelector('.crm-column-body');
    body.dataset.stage = stage.id;

    body.addEventListener('dragover', e => {
      e.preventDefault();
      body.classList.add('drag-over');
    });

    body.addEventListener('dragleave', e => {
      if (!body.contains(e.relatedTarget)) {
        body.classList.remove('drag-over');
      }
    });

    body.addEventListener('drop', async e => {
      e.preventDefault();
      body.classList.remove('drag-over');

      const leadId = e.dataTransfer.getData('text/crm-lead-id');
      if (!leadId) return;

      const draggedLead = leads.find(l => l.id === leadId) || allLeads.find(l => l.id === leadId);
      if (!draggedLead || draggedLead.stage === stage.id) return;

      body.classList.add('drop-saving');
      const ok = await crmChangeLeadStage(draggedLead, stage.id);
      body.classList.remove('drop-saving');

      if (ok) await renderCRM();
    });

    if (!stageLeads.length) {
      body.innerHTML = '<div class="crm-empty">Arrastra un lead aquí</div>';
    }

    stageLeads.forEach(lead => {
      const card = document.createElement('div');
      card.className = 'crm-card';
      card.draggable = true;
      card.dataset.leadId = lead.id;

      card.addEventListener('dragstart', e => {
        card.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/crm-lead-id', lead.id);
      });

      card.addEventListener('dragend', () => {
        card.classList.remove('dragging');
        document.querySelectorAll('.crm-column-body.drag-over').forEach(node => {
          node.classList.remove('drag-over');
        });
      });

      const followUpDue = lead.next_follow_up_at &&
        new Date(lead.next_follow_up_at) <= new Date() &&
        !['won','lost'].includes(lead.stage);

      card.innerHTML = `
        <div class="crm-card-name">${escHtml(lead.full_name)}</div>
        <div class="crm-card-source">
          <i class="ti ti-bolt"></i> ${escHtml(CRM_SOURCE_LABELS[lead.source] || lead.source || 'Otro')}
        </div>
        ${lead.phone ? `<div class="crm-card-line"><i class="ti ti-phone"></i>${escHtml(lead.phone)}</div>` : ''}
        ${lead.email ? `<div class="crm-card-line"><i class="ti ti-mail"></i>${escHtml(lead.email)}</div>` : ''}
        ${lead.next_follow_up_at ? `
          <div class="crm-followup${followUpDue ? ' overdue' : ''}">
            <i class="ti ti-calendar-time"></i>
            ${followUpDue ? 'Pendiente · ' : ''}${escHtml(crmFormatFollowUp(lead.next_follow_up_at))}
          </div>` : ''}
        <div class="crm-card-assignee">
          <i class="ti ti-user"></i>
          ${escHtml(crmStaffName(lead.assigned_to))}
        </div>
        ${crmLeadNeedsAttention(lead) ? `
          <div class="crm-attention-badge">
            <i class="ti ti-alert-triangle"></i>${escHtml(crmLeadAttentionReason(lead))}
          </div>
        ` : ''}

        ${lead.stage === 'lost' && lead.lost_reason ? `
          <div class="crm-lost-badge"><i class="ti ti-x"></i>${escHtml(lead.lost_reason)}</div>
        ` : ''}
        ${lead.notes ? `<div class="crm-card-notes">${escHtml(lead.notes)}</div>` : ''}
        <div class="crm-card-actions">
          <select class="field-input crm-stage-select" aria-label="Mover etapa">
            ${CRM_STAGES.map(s => `<option value="${s.id}"${s.id === lead.stage ? ' selected' : ''}>${s.label}</option>`).join('')}
          </select>
          ${lead.phone ? `<button class="icon-btn crm-whatsapp-btn" title="Abrir WhatsApp"><i class="ti ti-brand-whatsapp"></i></button>` : ''}
          <button class="icon-btn crm-delete-btn" title="Eliminar lead"><i class="ti ti-trash"></i></button>
        </div>`;

      const stageSelect = card.querySelector('.crm-stage-select');
      const deleteBtn = card.querySelector('.crm-delete-btn');
      const whatsappBtn = card.querySelector('.crm-whatsapp-btn');

      stageSelect.addEventListener('pointerdown', () => {
        card.draggable = false;
      });
      stageSelect.addEventListener('pointerup', () => {
        card.draggable = true;
      });
      stageSelect.addEventListener('click', e => e.stopPropagation());
      stageSelect.addEventListener('change', async e => {
        e.stopPropagation();
        const nextStage = e.target.value;
        const previousStage = lead.stage;

        e.target.disabled = true;
        const ok = await crmChangeLeadStage(lead, nextStage);

        if (ok) {
          await renderCRM();
        } else {
          e.target.disabled = false;
          e.target.value = previousStage;
        }
      });

      if (whatsappBtn) {
        whatsappBtn.addEventListener('pointerdown', () => {
          card.draggable = false;
        });
        whatsappBtn.addEventListener('pointerup', () => {
          card.draggable = true;
        });
        whatsappBtn.addEventListener('click', e => {
          e.stopPropagation();
          const url = crmWhatsAppUrl(lead.phone, lead.full_name);
          if (url) window.open(url, '_blank', 'noopener');
        });
      }

      deleteBtn.addEventListener('pointerdown', () => {
        card.draggable = false;
      });
      deleteBtn.addEventListener('pointerup', () => {
        card.draggable = true;
      });

      deleteBtn.addEventListener('click', async e => {
        e.stopPropagation();
        if (!confirm(`¿Eliminar a ${lead.full_name} del CRM?`)) return;
        const ok = await CRMAPI.deleteLead(lead.id);
        if (ok) {
          showToast('Lead eliminado');
          await renderCRM();
        } else {
          showToast('Error al eliminar lead');
        }
      });

      card.addEventListener('click', () => openCRMLeadDetail(lead));

      body.appendChild(card);
    });

    board.appendChild(col);
  });
}




function renderCRMOwnerFilters(allLeads, currentUserId) {
  const wrap = el('crm-owner-filters');
  if (!wrap) return;

  const mine = allLeads.filter(l => l.assigned_to === currentUserId).length;
  const unassigned = allLeads.filter(l => !l.assigned_to).length;

  wrap.innerHTML = `
    <button class="crm-filter-btn${crmLeadOwnerFilter === 'all' ? ' active' : ''}" data-filter="all">
      Todos <span>${allLeads.length}</span>
    </button>
    <button class="crm-filter-btn${crmLeadOwnerFilter === 'mine' ? ' active' : ''}" data-filter="mine">
      Mis leads <span>${mine}</span>
    </button>
    <button class="crm-filter-btn${crmLeadOwnerFilter === 'unassigned' ? ' active' : ''}" data-filter="unassigned">
      Sin asignar <span>${unassigned}</span>
    </button>`;

  wrap.querySelectorAll('.crm-filter-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      crmLeadOwnerFilter = btn.dataset.filter;
      await renderCRM();
    });
  });
}

// One completion flow for the daily queue and the prospect detail.
let crmFollowupContext = null;
let crmFollowupSaving = false;
function crmLocalDateTime(date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0,16);
}
function crmFollowupPayload({ channel, outcome, note, nextValue, stage }, now = Date.now()) {
  const closed = ['won','lost'].includes(stage);
  if (!channel || !outcome) throw new Error('Selecciona canal y resultado');
  if (outcome === 'won' && stage !== 'won') throw new Error('Registra primero la conversión del prospecto');
  const next = closed ? null : new Date(nextValue);
  if (!closed && (!nextValue || !Number.isFinite(next.getTime()) || next.getTime() <= now ||
      next.getTime() > now + 365 * 86400000)) throw new Error('El próximo contacto debe ser una fecha futura, dentro de un año');
  return { channel, outcome, note: note.trim(), nextAt: next?.toISOString() || null };
}
function openCRMFollowup(task, lead) {
  if (!lead || lead.id !== task.lead_id || task.status !== 'pending') {
    showToast('Actualiza el CRM para consultar este seguimiento'); return;
  }
  const dialog = el('crm-followup-dialog');
  if (dialog.open || crmFollowupSaving) return;
  crmFollowupContext = { task, lead };
  const closed = ['won','lost'].includes(lead.stage);
  el('crm-followup-form').reset();
  el('crm-followup-name').textContent = lead.full_name || 'Prospecto';
  el('crm-followup-task').textContent = task.title;
  const outcome = el('crm-followup-outcome');
  outcome.querySelector('[value="won"]').hidden = lead.stage !== 'won';
  const next = el('crm-followup-next');
  next.required = !closed;
  next.disabled = closed;
  next.min = crmLocalDateTime(new Date());
  next.value = closed ? '' : crmLocalDateTime(new Date(Date.now() + 48 * 3600000));
  el('crm-followup-date-group').hidden = closed;
  el('crm-followup-help').textContent = closed
    ? 'Prospecto cerrado: no se programará otro contacto.'
    : 'Las demás tareas pendientes se conservan. Si deseas cerrar al prospecto, hazlo desde su ficha.';
  el('crm-followup-error').hidden = true;
  dialog.showModal();
}
function initCRMFollowup() {
  const dialog = el('crm-followup-dialog');
  const save = el('crm-followup-save');
  const cancel = el('crm-followup-cancel');
  const error = el('crm-followup-error');
  cancel.addEventListener('click', () => { if (!crmFollowupSaving) dialog.close(); });
  dialog.addEventListener('cancel', e => { if (crmFollowupSaving) e.preventDefault(); });
  dialog.addEventListener('close', () => { if (!dialog.open) crmFollowupContext = null; });
  el('crm-followup-form').addEventListener('submit', async e => {
    e.preventDefault();
    if (crmFollowupSaving || !crmFollowupContext) return;
    const { task, lead } = crmFollowupContext;
    let payload;
    try {
      payload = crmFollowupPayload({
        channel: el('crm-followup-channel').value,
        outcome: el('crm-followup-outcome').value,
        note: el('crm-followup-note').value,
        nextValue: el('crm-followup-next').value,
        stage: lead.stage
      });
    } catch (err) { error.textContent = err.message; error.hidden = false; return; }
    crmFollowupSaving = true;
    save.disabled = true; cancel.disabled = true;
    save.textContent = 'Guardando…'; error.hidden = true;
    let result;
    try {
      result = await CRMAPI.completeFollowupV2(task.id, payload);
    } catch (err) {
      error.textContent = err.message || 'No se pudo guardar. Intenta nuevamente.';
      error.hidden = false;
      return;
    } finally {
      crmFollowupSaving = false; save.disabled = false; cancel.disabled = false;
      save.innerHTML = '<i class="ti ti-check"></i> Guardar seguimiento';
    }
    dialog.close();
    showToast(result.already_completed ? 'El seguimiento ya estaba completado' : '✓ Seguimiento y resultado registrados');
    // Refresh without reopening or clearing any unsaved inputs in the prospect detail.
    if (crmSelectedLead?.id === lead.id) {
      const fresh = (await CRMAPI.listLeads()).find(l => l.id === lead.id);
      if (fresh && crmSelectedLead?.id === lead.id) {
        const old = crmSelectedLead;
        const stageInput = el('crm-detail-stage');
        if (stageInput.value === old.stage) stageInput.value = fresh.stage;
        const followupInput = el('crm-detail-followup');
        const oldValue = old.next_follow_up_at ? crmLocalDateTime(new Date(old.next_follow_up_at)) : '';
        if (followupInput.value === oldValue) followupInput.value = fresh.next_follow_up_at ? crmLocalDateTime(new Date(fresh.next_follow_up_at)) : '';
        crmSelectedLead = fresh;
        crmToggleLostReasonField();
        await Promise.all([renderCRMActivities(lead.id), renderCRMLeadTasks(lead.id)]);
      }
    }
    await renderCRM();
  });
}

async function renderCRMTodayTasks(tasks, leadMap = {}) {
  const wrap = el('crm-today-tasks');
  if (!wrap) return;

  wrap.innerHTML = '';

  if (!tasks.length) {
    wrap.innerHTML = `
      <div class="crm-tasks-empty">
        <i class="ti ti-circle-check"></i>
        Sin seguimientos pendientes para hoy.
      </div>`;
    return;
  }

  tasks.forEach(task => {
    const lead = leadMap[task.lead_id];
    const row = document.createElement('div');
    row.className = 'crm-task-row' + (crmTaskIsOverdue(task) ? ' overdue' : '');

    const dueLabel = new Date(task.due_at).toLocaleString('es-MX', {
      day:'2-digit',
      month:'short',
      hour:'2-digit',
      minute:'2-digit'
    });

    row.innerHTML = `
      <button class="crm-task-check" title="Completar seguimiento">
        <i class="ti ti-circle"></i>
      </button>
      <div class="crm-task-main">
        <div class="crm-task-title">${escHtml(task.title)}</div>
        <div class="crm-task-meta">
          ${lead ? `<span>${escHtml(lead.full_name)}</span>` : ''}
          <span><i class="ti ti-user"></i> ${escHtml(crmStaffName(task.assigned_to))}</span>
          <span>${escHtml(dueLabel)}</span>
          ${crmTaskIsOverdue(task) ? '<span class="crm-task-overdue-label">Vencida</span>' : ''}
        </div>
        ${task.note ? `<div class="crm-task-note">${escHtml(task.note)}</div>` : ''}
      </div>
      ${lead ? `<button class="icon-btn crm-task-open" title="Abrir lead"><i class="ti ti-arrow-up-right"></i></button>` : ''}`;

    row.querySelector('.crm-task-check').addEventListener('click', () => {
      openCRMFollowup(task, lead);
    });

    const openBtn = row.querySelector('.crm-task-open');
    if (openBtn && lead) {
      openBtn.addEventListener('click', () => openCRMLeadDetail(lead));
    }

    wrap.appendChild(row);
  });
}

async function renderCRMLeadTasks(leadId) {
  const wrap = el('crm-lead-task-list');
  if (!wrap) return;

  wrap.innerHTML = '<div class="crm-activity-empty">Cargando seguimientos...</div>';

  const tasks = await CRMAPI.listTasks({ leadId });

  if (!tasks.length) {
    wrap.innerHTML = '<div class="crm-activity-empty">Este lead no tiene seguimientos.</div>';
    return;
  }

  wrap.innerHTML = '';

  tasks.forEach(task => {
    const row = document.createElement('div');
    row.className = 'crm-lead-task-item' + (task.status === 'completed' ? ' completed' : '');

    const dueLabel = new Date(task.due_at).toLocaleString('es-MX', {
      day:'2-digit',
      month:'short',
      year:'numeric',
      hour:'2-digit',
      minute:'2-digit'
    });

    row.innerHTML = `
      <button class="crm-task-check" ${!['pending','completed'].includes(task.status) ? 'disabled' : ''} title="${task.status === 'completed' ? 'Reabrir' : task.status === 'pending' ? 'Completar' : 'Cancelada'}">
        <i class="ti ti-${task.status === 'completed' ? 'circle-check-filled' : 'circle'}"></i>
      </button>
      <div class="crm-task-main">
        <div class="crm-task-title">${escHtml(task.title)}</div>
        <div class="crm-task-meta">
          <span><i class="ti ti-user"></i> ${escHtml(crmStaffName(task.assigned_to))}</span>
          <span>${escHtml(dueLabel)}</span>
          <span>${task.status === 'completed' ? 'Completada' : task.status === 'pending' ? 'Pendiente' : 'Cancelada'}</span>
        </div>
        ${task.note ? `<div class="crm-task-note">${escHtml(task.note)}</div>` : ''}
      </div>
      <button class="icon-btn crm-task-delete" title="Eliminar seguimiento">
        <i class="ti ti-trash"></i>
      </button>`;

    row.querySelector('.crm-task-check').addEventListener('click', async () => {
      if (task.status === 'pending') {
        openCRMFollowup(task, crmSelectedLead?.id === leadId ? crmSelectedLead : null);
        return;
      }
      if (task.status !== 'completed') return;
      const result = await CRMAPI.reopenTask(task.id);
      if (!result) { showToast('Error al reabrir seguimiento'); return; }
      showToast('Seguimiento reabierto');
      await renderCRMLeadTasks(leadId);
      await renderCRM();
    });

    row.querySelector('.crm-task-delete').addEventListener('click', async () => {
      if (!confirm('¿Eliminar este seguimiento?')) return;
      const ok = await CRMAPI.deleteTask(task.id);
      if (!ok) {
        showToast('Error al eliminar seguimiento');
        return;
      }
      showToast('Seguimiento eliminado');
      await renderCRMLeadTasks(leadId);
      await renderCRM();
    });

    wrap.appendChild(row);
  });
}

async function createCRMTaskForSelectedLead() {
  if (!crmSelectedLead) return;

  const title = el('crm-task-title').value.trim();
  const dueRaw = el('crm-task-due').value;
  const note = el('crm-task-note').value.trim();
  const assignedTo = el('crm-task-assignee').value || null;

  if (!title || !dueRaw) {
    showToast('Escribe título y fecha del seguimiento');
    return;
  }

  const btn = el('crm-task-save');
  btn.disabled = true;
  btn.innerHTML = '<i class="ti ti-loader-2"></i> Guardando...';

  const result = await CRMAPI.createTask({
    lead_id: crmSelectedLead.id,
    title,
    due_at: new Date(dueRaw).toISOString(),
    assigned_to: assignedTo,
    note: note || null
  });

  btn.disabled = false;
  btn.innerHTML = '<i class="ti ti-plus"></i> Crear seguimiento';

  if (!result) {
    showToast('Error al crear seguimiento');
    return;
  }

  el('crm-task-title').value = '';
  el('crm-task-due').value = '';
  el('crm-task-note').value = '';
  el('crm-task-assignee').innerHTML = crmAssigneeOptions(
    crmSelectedLead?.assigned_to || Auth.getUser()?.id || null
  );

  await CRMAPI.createActivity(
    crmSelectedLead.id,
    'note',
    `Seguimiento creado: ${title}`
  );

  showToast('✓ Seguimiento creado');
  await renderCRMLeadTasks(crmSelectedLead.id);
  await renderCRMActivities(crmSelectedLead.id);
  await renderCRM();
}


let crmConvertPlans = [];

async function openCRMConvertModal(lead) {
  if (!lead) return;
  if (!lead.email) {
    showToast('Agrega un email al lead antes de convertirlo');
    return;
  }
  crmSelectedLead = lead;
  crmConvertPlans = [];
  el('crm-convert-name').textContent = lead.full_name || 'Lead';
  el('crm-convert-email').textContent = lead.email || '';
  el('crm-convert-password').value = '';
  el('crm-convert-channel').value = '';
  el('crm-convert-plan').innerHTML = '<option value="">Selecciona un canal primero</option>';
  el('crm-convert-start').value = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
  el('crm-convert-expires').value = '';
  el('crm-convert-amount').value = '';
  el('crm-convert-error').classList.add('hidden');
  el('crm-convert-modal').classList.remove('hidden');
  el('crm-convert-channel').onchange = refreshCRMConvertPlan;
  el('crm-convert-plan').onchange = refreshCRMConvertPlanDetails;
  el('crm-convert-save').disabled = true;
  try {
    // Fail closed: do not offer a misleading plan picker if catalog cannot load.
    crmConvertPlans = await MembershipEngineAPI.listPlansStrict();
    refreshCRMConvertPlan();
    el('crm-convert-save').disabled = false;
  } catch (error) {
    el('crm-convert-error').textContent = 'No se pudo cargar el catálogo de planes: ' + error.message;
    el('crm-convert-error').classList.remove('hidden');
  }
}

function refreshCRMConvertPlan() {
  const channel = el('crm-convert-channel').value;
  const select = el('crm-convert-plan');
  const isDirect = channel === 'hubmind';
  el('crm-convert-plan-group').style.display = isDirect ? '' : 'none';
  el('crm-convert-amount-group').style.display = isDirect ? '' : 'none';
  select.innerHTML = '<option value="">Seleccionar plan real</option>' +
    crmConvertPlans.map(p => `<option value="${escHtml(p.id)}">${escHtml(p.name)}</option>`).join('');
  refreshCRMConvertPlanDetails();
}

function refreshCRMConvertPlanDetails() {
  const plan = crmConvertPlans.find(p => p.id === el('crm-convert-plan').value);
  const detail = el('crm-convert-plan-details');
  detail.textContent = plan
    ? [plan.access_type === 'class_pack' ? `${plan.included_classes ?? '—'} clases` : (plan.access_type || 'Acceso'),
       plan.duration_days ? `${plan.duration_days} días` : null,
       plan.weekly_limit ? `${plan.weekly_limit} clases/semana` : null].filter(Boolean).join(' · ')
    : 'Selecciona un plan del catálogo de membresías.';
  if (plan?.duration_days && el('crm-convert-start').value) {
    const date = new Date(el('crm-convert-start').value + 'T12:00:00Z');
    date.setUTCDate(date.getUTCDate() + Number(plan.duration_days) - 1);
    el('crm-convert-expires').value = date.toISOString().slice(0, 10);
  }
}

function closeCRMConvertModal() {
  el('crm-convert-modal').classList.add('hidden');
}

async function convertSelectedLeadToMember() {
  const lead = crmSelectedLead;
  if (!lead) return;
  const password = el('crm-convert-password').value;
  const channel = el('crm-convert-channel').value;
  const planId = el('crm-convert-plan').value;
  const startsAt = el('crm-convert-start').value;
  const expiresAt = el('crm-convert-expires').value || null;
  const amountPaid = el('crm-convert-amount').value;
  const err = el('crm-convert-error');
  err.classList.add('hidden');

  const fail = message => { err.textContent = message; err.classList.remove('hidden'); };
  if (!lead.email) return fail('El lead necesita un email.');
  if (password.length < 8) return fail('Usa una contraseña inicial de al menos 8 caracteres.');
  if (channel && !startsAt) return fail('Selecciona la fecha de inicio.');
  if (channel === 'hubmind' && !crmConvertPlans.some(p => p.id === planId)) return fail('Selecciona un plan válido del catálogo.');
  if (expiresAt && expiresAt < startsAt) return fail('El vencimiento no puede ser anterior al inicio.');
  if (amountPaid && (!Number.isFinite(Number(amountPaid)) || Number(amountPaid) < 0)) return fail('El importe no es válido.');

  const btn = el('crm-convert-save');
  btn.disabled = true;
  btn.innerHTML = '<i class="ti ti-loader-2"></i> Creando...';
  let createdUserId = null;
  try {
    const created = await AdminAPI.createUser(
      lead.email, password, 'atleta', lead.full_name,
      { phone: lead.phone || null, lead_id: lead.id }
    );
    if (!created?.id) throw new Error('La función no devolvió el usuario creado');
    createdUserId = created.id;

    if (channel) {
      await MembershipEngineAPI.saveAccess({
        userId: created.id, channel, planId: channel === 'hubmind' ? planId : null,
        startsAt, expiresAt, amountPaid: channel === 'hubmind' ? amountPaid : null
      });
    }
    AthleteAPI.clearCache();
    ProfileAPI.clearCache();
    closeCRMConvertModal();
    closeCRMLeadDetail();
    showToast(channel ? '✓ Miembro y acceso registrados' : '✓ Cuenta creada sin membresía');
    await renderCRM();
  } catch (e) {
    console.error('convertSelectedLeadToMember:', e);
    fail(createdUserId
      ? 'La cuenta se creó, pero NO se pudo activar la membresía. No vuelvas a crear el usuario. Asígnale el acceso desde Miembros. Detalle: ' + (e.message || 'Error')
      : (e.message || 'No se pudo crear el miembro.'));
    if (createdUserId) {
      btn.disabled = true;
      btn.textContent = 'Cuenta creada · revisar acceso';
    }
  } finally {
    if (!createdUserId) {
      btn.disabled = false;
      btn.innerHTML = '<i class="ti ti-user-check"></i> Crear miembro';
    }
  }
}

async function openCRMLeadDetail(lead) {
  crmSelectedLead = lead;

  el('crm-detail-modal').classList.remove('hidden');
  el('crm-detail-name').textContent = lead.full_name || 'Lead';
  el('crm-detail-meta').textContent = [
    CRM_SOURCE_LABELS[lead.source] || lead.source || 'Otro',
    lead.phone || null,
    lead.email || null
  ].filter(Boolean).join(' · ');

  el('crm-detail-full-name').value = lead.full_name || '';
  el('crm-detail-phone').value = lead.phone || '';
  el('crm-detail-email').value = lead.email || '';
  el('crm-detail-source').value = lead.source || 'other';
  el('crm-detail-stage').value = lead.stage || 'new';
  el('crm-detail-assignee').innerHTML = crmAssigneeOptions(lead.assigned_to);
  el('crm-detail-lost-reason').value = lead.lost_reason || '';
  crmToggleLostReasonField();

  const attentionBox = el('crm-detail-attention');
  if (attentionBox) {
    if (crmLeadNeedsAttention(lead)) {
      attentionBox.classList.remove('hidden');
      attentionBox.innerHTML = `<i class="ti ti-alert-triangle"></i><span>${escHtml(crmLeadAttentionReason(lead))}</span>`;
    } else {
      attentionBox.classList.add('hidden');
      attentionBox.innerHTML = '';
    }
  }

  const detailWhatsApp = el('crm-detail-whatsapp');
  if (detailWhatsApp) {
    detailWhatsApp.style.display = lead.phone ? '' : 'none';
    detailWhatsApp.onclick = () => {
      const url = crmWhatsAppUrl(lead.phone, lead.full_name);
      if (url) window.open(url, '_blank', 'noopener');
    };
  }
  el('crm-detail-followup').value = lead.next_follow_up_at
    ? new Date(new Date(lead.next_follow_up_at).getTime() - new Date().getTimezoneOffset() * 60000)
        .toISOString().slice(0,16)
    : '';

  el('crm-detail-notes').value = lead.notes || '';
  el('crm-activity-note').value = '';
  el('crm-activity-type').value = 'whatsapp';

  const convertBox = el('crm-convert-box');
  const convertBtn = el('crm-convert-open');

  if (lead.converted_user_id) {
    convertBox.classList.add('converted');
    convertBox.innerHTML = `
      <div class="crm-convert-success">
        <i class="ti ti-circle-check-filled"></i>
        Este lead ya fue convertido a miembro.
      </div>`;
  } else {
    convertBox.classList.remove('converted');
    convertBox.innerHTML = `
      <div>
        <div class="crm-convert-title">Convertir a miembro</div>
        <div class="crm-convert-sub">
          Crea su acceso de atleta y lo agrega automáticamente a Hub Mind.
        </div>
      </div>
      <button class="save-btn" id="crm-convert-open">
        <i class="ti ti-user-check"></i> Convertir
      </button>`;

    const freshBtn = el('crm-convert-open');
    freshBtn.disabled = !lead.email;
    freshBtn.title = lead.email ? '' : 'Este lead necesita email para crear acceso';
    freshBtn.addEventListener('click', () => openCRMConvertModal(lead));
  }

  el('crm-task-title').value = '';
  el('crm-task-due').value = '';
  el('crm-task-note').value = '';

  await loadCRMTrialForm(lead);
  await Promise.all([
    renderCRMTrials(lead.id),
    renderCRMActivities(lead.id),
    renderCRMLeadTasks(lead.id)
  ]);
}

async function loadCRMTrialForm(lead) {
  const classSel = el('crm-trial-class');
  const assigneeSel = el('crm-trial-assignee');
  const atInput = el('crm-trial-at');
  if (!classSel || !assigneeSel || !atInput) return;

  assigneeSel.innerHTML = crmAssigneeOptions(lead.assigned_to);
  const schedule = await ScheduleAPI.getAll().catch(e=>{showToast(e.message||'Horario no disponible');return [];});

  const renderTrialScheduleOptions = () => {
    // datetime-local uses the browser's local calendar date. class_schedule uses
    // 0=domingo ... 6=sábado, so only show classes that actually run that day.
    const raw = atInput.value;
    const selectedDay = raw ? new Date(raw).getDay() : null;
    const rows = selectedDay === null
      ? (schedule || []).filter(c=>ScheduleAPI.isActive(c,cdmxDateStr()))
      : ScheduleAPI.forDate(schedule || [],raw.slice(0,10));

    const dayNames = ['Dom','Lun','Mar','Mié','Jue','Vie','Sáb'];
    classSel.innerHTML = '<option value="">Seleccionar clase / horario</option>' + rows.map(c => {
      const info = CLASS_TYPE_INFO[c.class_type] || { label: c.class_type || 'Clase' };
      const time = c.start_time ? fmtTime(c.start_time) : 'Sin hora';
      const day = dayNames[Number(c.day_of_week)] || '';
      const label = `${day} ${time} · ${info.label}`.trim();
      return `<option value="${escHtml(c.id)}" data-label="${escHtml(label)}">${escHtml(label)}</option>`;
    }).join('');
  };

  atInput.value = '';
  el('crm-trial-notes').value = '';
  renderTrialScheduleOptions();
  atInput.onchange = renderTrialScheduleOptions;
  atInput.oninput = renderTrialScheduleOptions;
}

async function createCRMTrialForSelectedLead() {
  if (!crmSelectedLead) return;
  const at = el('crm-trial-at').value;
  if (!at) { showToast('Selecciona fecha y hora de la prueba'); return; }
  const sel = el('crm-trial-class');
  const opt = sel.options[sel.selectedIndex];
  const btn = el('crm-trial-save'); btn.disabled = true;
  const trial = await CRMAPI.createTrial({
    lead_id: crmSelectedLead.id,
    scheduled_at: new Date(at).toISOString(),
    schedule_id: sel.value || null,
    class_name: opt?.dataset?.label || null,
    assigned_to: el('crm-trial-assignee').value || crmSelectedLead.assigned_to || null,
    notes: el('crm-trial-notes').value.trim() || null
  });
  btn.disabled = false;
  if (!trial) { showToast('No se pudo agendar la prueba'); return; }
  await CRMAPI.updateLead(crmSelectedLead.id, { stage:'trial_scheduled' });
  await CRMAPI.createActivity(crmSelectedLead.id, 'trial', `Prueba agendada: ${crmFormatFollowUp(trial.scheduled_at)}${trial.class_name ? ' · '+trial.class_name : ''}`);
  crmSelectedLead.stage = 'trial_scheduled'; el('crm-detail-stage').value = 'trial_scheduled';
  await loadCRMTrialForm(crmSelectedLead); await renderCRMTrials(crmSelectedLead.id); await renderCRM();
  showToast('✓ Prueba agendada');
}

async function renderCRMTrials(leadId) {
  const wrap = el('crm-trial-list'); if (!wrap) return;
  const rows = await CRMAPI.listTrials(leadId);
  if (!rows.length) { wrap.innerHTML = '<div class="crm-activity-empty">Sin clases de prueba todavía.</div>'; return; }
  const labels={scheduled:'Agendada',attended:'Asistió',no_show:'No-show',cancelled:'Cancelada'};
  wrap.innerHTML = rows.map(t => `<div class="crm-trial-item" data-trial-id="${t.id}">
    <div class="crm-trial-top"><div><div class="crm-trial-title">${escHtml(labels[t.status]||t.status)}</div><div class="crm-trial-meta">${escHtml(crmFormatFollowUp(t.scheduled_at))}${t.class_name?' · '+escHtml(t.class_name):''}</div></div></div>
    ${t.notes?`<div class="crm-task-note">${escHtml(t.notes)}</div>`:''}
    <div class="crm-trial-actions">
      ${t.status==='scheduled'?`<button class="btn-secondary" data-trial-action="attended">✓ Asistió</button><button class="btn-secondary" data-trial-action="no_show">No-show</button><button class="btn-secondary" data-trial-action="cancelled">Cancelar</button>`:''}
      <button class="icon-btn" data-trial-action="delete" title="Eliminar"><i class="ti ti-trash"></i></button>
    </div></div>`).join('');
  wrap.querySelectorAll('[data-trial-action]').forEach(btn=>btn.onclick=async()=>{
    const box=btn.closest('[data-trial-id]'), id=box.dataset.trialId, action=btn.dataset.trialAction;
    if(action==='delete'){ if(!confirm('¿Eliminar esta prueba?')) return; await CRMAPI.deleteTrial(id); }
    else {
      const updated=await CRMAPI.updateTrial(id,{status:action}); if(!updated) return;
      const note=action==='attended'?'Asistió a la clase de prueba':action==='no_show'?'No se presentó a la clase de prueba':'Clase de prueba cancelada';
      await CRMAPI.createActivity(leadId,'trial',note);
      if(action==='attended'){ await CRMAPI.updateLead(leadId,{stage:'trial_completed'}); crmSelectedLead.stage='trial_completed'; el('crm-detail-stage').value='trial_completed'; }
    }
    await renderCRMTrials(leadId); await renderCRM();
  });
}

function closeCRMLeadDetail() {
  crmSelectedLead = null;
  el('crm-detail-modal').classList.add('hidden');
}

async function renderCRMActivities(leadId) {
  const wrap = el('crm-activity-list');
  wrap.innerHTML = '<div class="crm-activity-empty">Cargando historial...</div>';

  const rows = await CRMAPI.listActivities(leadId);

  if (!rows.length) {
    wrap.innerHTML = '<div class="crm-activity-empty">Todavía no hay actividades.</div>';
    return;
  }

  wrap.innerHTML = '';

  rows.forEach(activity => {
    const item = document.createElement('div');
    item.className = 'crm-activity-item';

    const when = new Date(activity.created_at).toLocaleString('es-MX', {
      day:'2-digit',
      month:'short',
      year:'numeric',
      hour:'2-digit',
      minute:'2-digit'
    });

    item.innerHTML = `
      <div class="crm-activity-dot"></div>
      <div class="crm-activity-content">
        <div class="crm-activity-top">
          <strong>${escHtml(CRM_ACTIVITY_LABELS[activity.type] || activity.type)}</strong>
          <span>${escHtml(when)}</span>
        </div>
        ${activity.note ? `<div class="crm-activity-note">${escHtml(activity.note)}</div>` : ''}
        ${(activity.outcome || activity.objection || activity.next_action_at) ? `<div class="crm-activity-meta">
          ${activity.outcome ? `<span>Resultado: <b>${escHtml(CRM_OUTCOME_LABELS[activity.outcome] || activity.outcome)}</b></span>` : ''}
          ${activity.objection ? `<span>Objeción: <b>${escHtml(CRM_OBJECTION_LABELS[activity.objection] || activity.objection)}</b></span>` : ''}
          ${activity.next_action_at ? `<span>Siguiente: <b>${escHtml(crmFormatFollowUp(activity.next_action_at))}</b></span>` : ''}
        </div>` : ''}
      </div>
      <button class="icon-btn crm-activity-delete" title="Eliminar actividad">
        <i class="ti ti-trash"></i>
      </button>`;

    item.querySelector('.crm-activity-delete').addEventListener('click', async () => {
      const ok = await CRMAPI.deleteActivity(activity.id);
      if (ok) {
        showToast('Actividad eliminada');
        await renderCRMActivities(leadId);
      } else {
        showToast('Error al eliminar actividad');
      }
    });

    wrap.appendChild(item);
  });
}

async function saveCRMActivity() {
  if (!crmSelectedLead) return;

  const type = el('crm-activity-type').value;
  const note = el('crm-activity-note').value.trim();
  const outcome = el('crm-activity-outcome').value || null;
  const objection = el('crm-activity-objection').value || null;
  const nextLocal = el('crm-activity-next-action').value;
  const nextActionAt = nextLocal ? new Date(nextLocal).toISOString() : null;
  const btn = el('crm-activity-save');

  if (!note && !outcome && !objection && !nextActionAt && type !== 'visit' && type !== 'trial') {
    showToast('Registra una nota, resultado o siguiente acción');
    return;
  }

  btn.disabled = true;
  btn.innerHTML = '<i class="ti ti-loader-2"></i> Guardando...';

  const result = await CRMAPI.createActivity(
    crmSelectedLead.id, type, note || null,
    { outcome, objection, next_action_at: nextActionAt }
  );

  if (result && nextActionAt) {
    const updated = await CRMAPI.updateLead(crmSelectedLead.id, { next_follow_up_at: nextActionAt });
    if (updated) crmSelectedLead = { ...crmSelectedLead, ...updated };
  }

  btn.disabled = false;
  btn.innerHTML = '<i class="ti ti-plus"></i> Registrar actividad';

  if (!result) {
    showToast('Error al registrar actividad');
    return;
  }

  el('crm-activity-note').value = '';
  el('crm-activity-outcome').value = '';
  el('crm-activity-objection').value = '';
  el('crm-activity-next-action').value = '';
  showToast(nextActionAt ? '✓ Actividad + seguimiento registrados' : '✓ Actividad registrada');
  await renderCRMActivities(crmSelectedLead.id);
  await renderCRM();
}

async function saveCRMLeadDetail() {
  if (!crmSelectedLead) return;

  const fullName = el('crm-detail-full-name').value.trim();
  const phone = el('crm-detail-phone').value.trim();
  const email = el('crm-detail-email').value.trim();
  const source = el('crm-detail-source').value || 'other';
  const stage = el('crm-detail-stage').value;
  const assignedTo = el('crm-detail-assignee').value || null;
  const followupRaw = el('crm-detail-followup').value;
  const notes = el('crm-detail-notes').value.trim();
  const lostReason = el('crm-detail-lost-reason').value.trim();

  if (!fullName) {
    showToast('El nombre del lead es obligatorio');
    return;
  }

  if (stage === 'lost' && !lostReason) {
    showToast('Agrega el motivo de pérdida');
    el('crm-detail-lost-reason').focus();
    return;
  }

  const changes = {
    full_name: fullName,
    phone: phone || null,
    email: email || null,
    source,
    stage,
    assigned_to: assignedTo,
    next_follow_up_at: followupRaw ? new Date(followupRaw).toISOString() : null,
    notes: notes || null,
    lost_reason: stage === 'lost' ? lostReason : null
  };

  const previousStage = crmSelectedLead.stage;
  const result = await CRMAPI.updateLead(crmSelectedLead.id, changes);

  if (!result) {
    showToast('Error al guardar cambios');
    return;
  }

  if (previousStage !== stage) {
    const fromLabel = CRM_STAGES.find(s => s.id === previousStage)?.label || previousStage;
    const toLabel = CRM_STAGES.find(s => s.id === stage)?.label || stage;
    const reasonSuffix = stage === 'lost' && lostReason ? ` · Motivo: ${lostReason}` : '';
    await CRMAPI.createActivity(
      crmSelectedLead.id,
      'stage_change',
      `${fromLabel} → ${toLabel}${reasonSuffix}`
    );
  }

  if ((crmSelectedLead.assigned_to || null) !== assignedTo) {
    await CRMAPI.createActivity(
      crmSelectedLead.id,
      'note',
      `Responsable asignado: ${crmStaffName(assignedTo)}`
    );
  }

  crmSelectedLead = { ...crmSelectedLead, ...result };

  el('crm-detail-name').textContent = crmSelectedLead.full_name || 'Lead';
  el('crm-detail-meta').textContent = [
    CRM_SOURCE_LABELS[crmSelectedLead.source] || crmSelectedLead.source || 'Otro',
    crmSelectedLead.phone || null,
    crmSelectedLead.email || null
  ].filter(Boolean).join(' · ');

  showToast('✓ Lead actualizado');
  await renderCRM();
  await renderCRMActivities(crmSelectedLead.id);
}

function openCRMLeadModal() {
  el('crm-lead-modal').classList.remove('hidden');
  el('crm-lead-error').classList.add('hidden');
  el('crm-name').value = '';
  el('crm-phone').value = '';
  el('crm-email').value = '';
  el('crm-source').value = 'other';
  el('crm-followup').value = '';
  el('crm-notes').value = '';
  setTimeout(() => el('crm-name').focus(), 50);
}

function closeCRMLeadModal() {
  el('crm-lead-modal').classList.add('hidden');
}

async function saveCRMLead() {
  const name = el('crm-name').value.trim();
  const err = el('crm-lead-error');
  if (!name) {
    err.textContent = 'Escribe el nombre del lead.';
    err.classList.remove('hidden');
    return;
  }

  const btn = el('crm-lead-save');
  btn.disabled = true;
  btn.innerHTML = '<i class="ti ti-loader-2"></i> Guardando...';
  err.classList.add('hidden');

  const result = await CRMAPI.createLead({
    full_name: name,
    phone: el('crm-phone').value.trim() || null,
    email: el('crm-email').value.trim() || null,
    source: el('crm-source').value,
    stage: 'new',
    next_follow_up_at: el('crm-followup').value
      ? new Date(el('crm-followup').value).toISOString()
      : null,
    notes: el('crm-notes').value.trim() || null
  });

  btn.disabled = false;
  btn.innerHTML = '<i class="ti ti-user-plus"></i> Crear lead';

  if (!result) {
    err.textContent = 'No se pudo crear el lead.';
    err.classList.remove('hidden');
    return;
  }

  closeCRMLeadModal();
  showToast('✓ Lead creado');
  await renderCRM();
}

// ---- MEMBERS (admin only) ----
const ROLE_PERMISSIONS = {
  master_admin: [
    'Acceso total', 'Crear y editar WODs', 'Crear usuarios', 'Gestionar CRM',
    'Ver y gestionar check-ins', 'Gestionar miembros y roles',
  ],
  admin: [
    'Crear y editar WODs', 'Crear usuarios', 'Ver y gestionar check-ins',
    'Vincular ZK IDs', 'Editar/borrar cualquier score', 'Mover WODs entre días',
    'Ver panel de administración', 'Gestionar miembros', 'Gestionar CRM',
  ],
  coach: [
    'Crear y editar WODs', 'Mover WODs entre días', 'Agregar scores de atletas',
    'Editar/borrar scores', 'Ver check-ins', 'Proyectar WODs',
  ],
  atleta: [
    'Ver su WOD del día', 'Subir su propio score', 'Ver rankings',
    'Editar su perfil',
  ],
};

const ROLE_LABELS = { master_admin: 'Admin Maestro', admin: 'Admin', coach: 'Coach', sales: 'Ventas', atleta: 'Atleta', member: 'Atleta' };
const ROLE_COLORS = { admin: 'purple', coach: 'blue', atleta: 'green' };

function retentionRiskLabel(level) {
  return ({critical:'Crítico',high:'Alto',medium:'Medio',low:'Bajo'})[level] || 'Estable';
}
function retentionReasonLabel(reason) {
  return ({expired:'Membresía vencida',no_visit_14:'Sin visitas 14+ días',attendance_drop:'Asistencia cayó ≥50%',renew_7:'Renueva en ≤7 días',renew_14:'Renueva en ≤14 días',renew_30:'Renueva en ≤30 días',stable:'Estable'})[reason] || reason || 'Estable';
}
function showMember360(m) {
  const modal = document.createElement('div');
  modal.className = 'modal-overlay';
  const last = m.last_checkin ? new Date(m.last_checkin).toLocaleString('es-MX',{dateStyle:'medium',timeStyle:'short'}) : 'Sin check-ins';
  const expiry = m.membership_expires || 'Sin fecha';
  modal.innerHTML = `<div class="modal-box member360-modal">
    <div class="modal-title"><i class="ti ti-user-circle"></i> Member 360</div>
    <div class="member360-name">${escHtml(m.full_name || 'Miembro')}</div>
    <div class="member360-email">${escHtml(m.email || '')}</div>
    <div class="member360-grid">
      <div><span>Riesgo</span><strong>${retentionRiskLabel(m.risk_level)}</strong><small>${escHtml(retentionReasonLabel(m.risk_reason))}</small></div>
      <div><span>Membresía</span><strong>${escHtml(m.membership_channel || 'Sin asignar')}</strong><small>${escHtml(m.membership_subtype || '')}</small></div>
      <div><span>Vencimiento</span><strong>${escHtml(expiry)}</strong><small>${m.days_to_expiry == null ? '—' : `${m.days_to_expiry} días`}</small></div>
      <div><span>Último check-in</span><strong>${escHtml(last)}</strong><small>${m.days_since_checkin == null ? 'Sin historial' : `Hace ${m.days_since_checkin} días`}</small></div>
      <div><span>Últimos 14 días</span><strong>${Number(m.visits_14d||0)}</strong><small>visitas</small></div>
      <div><span>14 días anteriores</span><strong>${Number(m.visits_prev_14d||0)}</strong><small>visitas</small></div>
    </div>
    <div class="modal-actions"><button class="save-btn" id="m360-close">Cerrar</button></div>
  </div>`;
  document.body.appendChild(modal);
  modal.querySelector('#m360-close').onclick=()=>modal.remove();
  modal.addEventListener('click',e=>{if(e.target===modal)modal.remove()});
}
function renderRetentionDashboard(data) {
  const host=el('retention-dashboard'); if(!host) return;
  const metrics=data?.metrics||{}, rows=Array.isArray(data?.members)?data.members:[];
  const attention=rows.filter(x=>['critical','high','medium'].includes(x.risk_level)).slice(0,8);
  host.innerHTML=`<div class="retention-head"><div><div class="retention-title"><i class="ti ti-heart-rate-monitor"></i> Retention Engine</div><div class="retention-sub">Renovaciones, asistencia y riesgo de abandono</div></div><span class="retention-live">● ACTIVO</span></div>
  <div class="retention-kpis">
    <div><span>Renuevan ≤7d</span><strong>${Number(metrics.renew_7||0)}</strong><small>acción inmediata</small></div>
    <div><span>Renuevan ≤30d</span><strong>${Number(metrics.renew_30||0)}</strong><small>incluye próximos 7d</small></div>
    <div><span>En riesgo</span><strong>${Number(metrics.at_risk||0)}</strong><small>asistencia / vencimiento</small></div>
    <div><span>Sin visita 14d+</span><strong>${Number(metrics.no_visit_14||0)}</strong><small>miembros activos</small></div>
  </div>
  <div class="retention-attention"><div class="retention-box-title">Prioridad de retención</div>${attention.length?attention.map(x=>`<button class="retention-row" data-id="${x.user_id}"><span><strong>${escHtml(x.full_name||x.email||'Miembro')}</strong><small>${escHtml(retentionReasonLabel(x.risk_reason))}</small></span><span class="retention-risk ${x.risk_level}">${retentionRiskLabel(x.risk_level)}</span></button>`).join(''):'<div class="retention-empty">No hay miembros que requieran atención ahora.</div>'}</div>`;
  host.querySelectorAll('.retention-row').forEach(btn=>btn.onclick=()=>{const m=rows.find(x=>x.user_id===btn.dataset.id);if(m)showMember360(m)});
}

async function renderMembers() {
  const listEl = el('members-list');
  listEl.innerHTML = '<div class="atleta-loading"><i class="ti ti-loader-2"></i> Cargando...</div>';

  const excelBtn = el('members-excel-export');
  if (excelBtn) {
    excelBtn.style.display = ['master_admin','admin'].includes(state.role) ? '' : 'none';
    excelBtn.onclick = async () => {
      if (excelBtn.disabled) return;
      excelBtn.disabled = true;
      const old = excelBtn.innerHTML;
      excelBtn.textContent = 'Preparando Excel completo...';
      try {
        const result = await MembershipExcel.download();
        showToast('Excel listo: ' + result.members + ' miembros, ' + result.memberships + ' membresías');
      } catch (error) {
        console.error('Membership Excel:', error);
        alert('No se pudo exportar: ' + error.message);
      } finally {
        excelBtn.disabled = false;
        excelBtn.innerHTML = old;
      }
    };
  }

  const [members, plans, memberships] = await Promise.all([
    MemberAPI.list(),
    MembershipEngineAPI.listPlans(),
    MembershipEngineAPI.listMemberships(),
  ]);
  RenewalUI.mount(el('retention-dashboard'));

  const planMap = Object.fromEntries(plans.map(p => [p.id, p]));
  const membershipsByUser = {};
  memberships.forEach(mm => {
    if (!membershipsByUser[mm.user_id]) membershipsByUser[mm.user_id] = [];
    membershipsByUser[mm.user_id].push(mm);
  });

  const todayStr = MembershipDates.today();
  const todayDate = new Date(todayStr + 'T00:00:00Z');

  function daysUntil(dateStr) {
    if (!dateStr) return null;
    return Math.round((new Date(dateStr + 'T00:00:00Z') - todayDate) / 86400000);
  }

  function accessFor(userId) { return MembershipDates.select(membershipsByUser[userId]||[],todayStr); }
  function currentMembership(userId) { return accessFor(userId).effective; }
  function membershipState(mm,scheduled) {
    if (!mm) return scheduled?'scheduled':'none';
    if (mm.status==='cancelled'||mm.status==='paused') return 'inactive';
    const days = daysUntil(mm.expires_at);
    if (mm.status === 'expired' || (days !== null && days < 0)) return 'expired';
    if (mm.status!=='active') return 'inactive';
    if (days !== null && days <= 7) return 'soon';
    return 'active';
  }

  function legacyExternalChannel(m) {
    const channel = (m.membership_channel || '').toLowerCase();
    return ['wellhub','totalpass','fitpass'].includes(channel) ? channel : null;
  }

  const planFilter = el('members-plan-filter');
  planFilter.innerHTML = '<option value="all">Todos los planes</option>' +
    plans.map(p => `<option value="${escHtml(p.id)}">${escHtml(p.name)}</option>`).join('');

  function render() {
    const search = (el('members-search')?.value || '').trim().toLowerCase();
    const selectedPlan = planFilter?.value || 'all';
    const selectedStatus = el('members-status-filter')?.value || 'all';
    const selectedAccess = el('members-access-filter')?.value || 'all';

    const enriched = members.map(m => {
      const selected = accessFor(m.id);
      const mm = selected.effective;
      const plan = mm?.plan_id ? planMap[mm.plan_id] || null : null;
      const external = mm && ['wellhub','totalpass','fitpass'].includes(mm.channel) ? mm.channel : (!mm ? legacyExternalChannel(m) : null);
      return { ...m, _membership: mm, _plan: plan, _external: external, _scheduled: selected.scheduled, _state: membershipState(mm,selected.scheduled) };
    });

    const filtered = enriched.filter(m => {
      const planName = m._plan?.name || '';
      const haystack = [m.full_name, m.email, ROLE_LABELS[m.role] || m.role, planName, m._external]
        .filter(Boolean).join(' ').toLowerCase();
      if (search && !haystack.includes(search)) return false;
      if (selectedPlan !== 'all' && m._plan?.id !== selectedPlan) return false;
      if (selectedStatus==='scheduled' ? !m._scheduled : selectedStatus !== 'all' && m._state !== selectedStatus) return false;
      if (selectedAccess !== 'all') {
        if (selectedAccess === 'external') {
          if (!m._external) return false;
        } else if (m._plan?.access_type !== selectedAccess) return false;
      }
      return true;
    });

    const activeCount = enriched.filter(m => m._state === 'active' || m._state === 'soon').length;
    const soonCount = enriched.filter(m => m._state === 'soon').length;
    const expiredCount = enriched.filter(m => m._state === 'expired').length;
    const noMembershipCount = enriched.filter(m => !m._membership && !m._external && !m._scheduled).length;
    el('members-stats').innerHTML = `
      <div class="checkin-stat"><span class="checkin-stat-num">${activeCount}</span><span class="checkin-stat-label">Vigentes</span></div>
      <div class="checkin-stat"><span class="checkin-stat-num">${soonCount}</span><span class="checkin-stat-label">Por vencer</span></div>
      <div class="checkin-stat"><span class="checkin-stat-num">${expiredCount}</span><span class="checkin-stat-label">Vencidas</span></div>
      <div class="checkin-stat"><span class="checkin-stat-num">${noMembershipCount}</span><span class="checkin-stat-label">Sin plan</span></div>`;

    if (!filtered.length) {
      listEl.innerHTML = '<div class="lb-empty" style="padding:32px;text-align:center">Sin miembros que coincidan con los filtros.</div>';
      return;
    }

    listEl.innerHTML = '';
    filtered.forEach(m => {
      const name = m.full_name || m.email?.split('@')[0] || '—';
      const initials = ProfileAPI.getInitials(m.full_name, m.email);
      const avatarHTML = m.avatar_url
        ? `<img src="${m.avatar_url}" class="checkin-avatar-img" />`
        : `<div class="checkin-avatar-placeholder">${escHtml(initials)}</div>`;
      const perms = (ROLE_PERMISSIONS[m.role] || []).map(p =>
        `<span class="member-perm"><i class="ti ti-check"></i> ${escHtml(p)}</span>`).join('');

      const zkBadge = `
        <div class="member-zk-edit">
          <input class="member-zk-input" type="text" inputmode="numeric"
                 value="${escHtml(m.zk_user_id || '')}" placeholder="ZK ID"
                 data-user="${m.id}" data-name="${escHtml(m.full_name || '')}" />
          <button class="member-zk-save" data-user="${m.id}"><i class="ti ti-device-floppy"></i></button>
        </div>`;

      let membershipHTML = '';
      if (m._membership && m._plan) {
        const days = daysUntil(m._membership.expires_at);
        let statusText = 'Vigente';
        if (m._state === 'inactive') statusText = m._membership.status==='paused'?'Pausada':'Cancelada';
        else if (m._state === 'expired') statusText = days === null ? 'Vencida' : `Vencida hace ${Math.abs(days)}d`;
        else if (m._state === 'soon') statusText = days === 0 ? 'Vence hoy' : `Vence en ${days}d`;

        const accessText = m._plan.access_type === 'weekly_frequency'
          ? `${m._plan.weekly_limit || '—'} días por semana`
          : m._plan.access_type === 'class_pack'
            ? `${Number(m._membership.credit_balance || 0)} clases restantes`
            : 'Acceso ilimitado';

        membershipHTML = `
          <div class="member-v2-membership">
            <div class="member-v2-plan">
              <i class="ti ti-id-badge-2"></i>
              <div><strong>${escHtml(m._plan.name)}</strong><span>${escHtml(accessText)}</span></div>
            </div>
            <div class="member-v2-expiry">
              <span class="mem-expiry-tag ${['expired','inactive'].includes(m._state) ? 'expired' : m._state === 'soon' ? 'soon' : 'ok'}">${statusText}</span>
              <small>${m._membership.expires_at ? 'Vence ' + new Date(m._membership.expires_at + 'T12:00:00').toLocaleDateString('es-MX', { day:'numeric', month:'short', year:'numeric' }) : 'Sin vencimiento registrado'}</small>
            </div>
          </div>`;
      } else if (m._external) {
        const labels = { wellhub:'WellHub', totalpass:'Total Pass', fitpass:'FitPass' };
        membershipHTML = `
          <div class="member-v2-membership external">
            <div class="member-v2-plan"><i class="ti ti-building-community"></i><div><strong>${labels[m._external]}</strong><span>Convenio externo</span></div></div>
            <span class="member-v2-external-badge">Externo</span>
          </div>`;
      } else {
        membershipHTML = `
          <div class="member-v2-membership empty">
            <div class="member-v2-plan"><i class="ti ti-alert-circle"></i><div><strong>${m._scheduled?'Sin acceso vigente todavía':'Sin membresía V2'}</strong><span>${m._scheduled?'Tiene una membresía futura':'Pendiente de asignar o vincular'}</span></div></div>
          </div>`;
      }

      if(m._scheduled){
        const nextPlan=planMap[m._scheduled.plan_id]?.name||m._scheduled.channel;
        membershipHTML+=`<div class="renewal-upcoming"><i class="ti ti-calendar"></i> Próximo acceso: ${escHtml(nextPlan||'Hub Mind')} · inicia ${escHtml(m._scheduled.starts_at)}</div>`;
      }
      const card = document.createElement('div');
      card.className = 'member-card' + (m.is_active === false ? ' member-inactive' : '');
      card.innerHTML = `
        <div class="member-head">
          <div class="checkin-avatar">${avatarHTML}</div>
          <div class="member-info">
            <div class="member-name">${escHtml(name)}
              <span class="member-role-badge ${ROLE_COLORS[m.role] || 'green'}">${ROLE_LABELS[m.role] || m.role}</span>
              ${m.is_active === false ? '<span class="member-inactive-badge">Inactivo</span>' : ''}
            </div>
            <div class="member-email">${escHtml(m.email || '')}</div>
          </div>
          <button class="member-membership-btn" data-user="${m.id}" title="Gestionar acceso manualmente"><i class="ti ti-id-badge-2"></i></button>
          ${state.role === 'master_admin' && m._membership && m._plan?.access_type === 'class_pack' ? `<button class="member-credit-edit-btn btn-secondary" data-membership="${escHtml(m._membership.id)}" data-balance="${Number(m._membership.credit_balance || 0)}" data-name="${escHtml(m.full_name || m.email || '')}" title="Editar clases restantes"><i class="ti ti-adjustments"></i> Saldo</button>` : ''}
          <button class="member-edit-btn" data-user="${m.id}" title="Editar"><i class="ti ti-dots-vertical"></i></button>
          ${zkBadge}
        </div>
        ${membershipHTML}
        <div class="member-perms">${perms}</div>`;
      Athlete360.attach(card,m.id,name,null);
      const perf=document.createElement('button');perf.type='button';perf.className='a360-btn';perf.textContent='ATHLETE 360';perf.onclick=()=>Athlete360.profile(m.id,name);card.append(perf);
      listEl.appendChild(card);
    });

    listEl.querySelectorAll('.member-credit-edit-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (state.role !== 'master_admin') return;
        const current = Number(btn.dataset.balance || 0);
        const raw = prompt('Clases restantes de ' + btn.dataset.name + ' (actual: ' + current + '):', String(current));
        if (raw === null) return;
        const next = Number(raw);
        if (!/^\d+$/.test(raw.trim()) || !Number.isSafeInteger(next) || next > 10000) {
          alert('Introduce un número entero entre 0 y 10000.'); return;
        }
        if (next === current) return;
        if (!confirm('¿Establecer ' + next + ' clases restantes para ' + btn.dataset.name + '?')) return;
        btn.disabled = true;
        try {
          await sbReq('POST','rpc/master_set_membership_credit_balance',{
            p_membership_id:btn.dataset.membership,p_balance:next
          });
          showToast('Saldo actualizado a ' + next + ' clases');
          await renderMembers();
        } catch (err) {
          alert('No se pudo cambiar el saldo: ' + err.message);
          btn.disabled = false;
        }
      });
    });

    listEl.querySelectorAll('.member-zk-save').forEach(btn => {
      btn.addEventListener('click', async () => {
        const userId = btn.dataset.user;
        const input = listEl.querySelector(`.member-zk-input[data-user="${userId}"]`);
        const zkId = input.value.trim();
        const name = input.dataset.name;
        if (!zkId) { showToast('Escribe un ZK ID'); return; }
        const inUseBy = await MemberAPI.zkIdInUse(zkId, userId);
        if (inUseBy && !confirm(`El ZK ID ${zkId} ya está asignado a ${inUseBy}. ¿Reasignarlo a ${name || 'este miembro'}?`)) return;
        btn.disabled = true;
        btn.innerHTML = '<i class="ti ti-loader-2"></i>';
        const ok = await MemberAPI.setZkId(userId, zkId, name);
        btn.disabled = false;
        btn.innerHTML = '<i class="ti ti-device-floppy"></i>';
        if (ok) {
          showToast(`✓ ZK#${zkId} asignado. Asistencias históricas sin modificar.`);
          AthleteAPI.clearCache();
        } else showToast('Error al asignar ZK ID');
      });
    });
  }

  render();

  ['members-search','members-plan-filter','members-status-filter','members-access-filter'].forEach(id => {
    const node = el(id);
    if (!node) return;
    node.oninput = render;
    node.onchange = render;
  });

  listEl.onclick = (e) => {
    const membershipBtn = e.target.closest('.member-membership-btn');
    if (membershipBtn) {
      const m = members.find(x => x.id === membershipBtn.dataset.user);
      if (m) showMembershipModal(m, currentMembership(m.id), plans, renderMembers);
      return;
    }
    const btn = e.target.closest('.member-edit-btn');
    if (!btn) return;
    const m = members.find(x => x.id === btn.dataset.user);
    if (m) showEditMemberModal(m, renderMembers);
  };
}

function showMembershipModal(member, membership, plans, onSaved) {
  const modal = document.createElement('div');
  modal.className = 'modal-overlay';
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
  const legacyChannel = (member.membership_channel || '').toLowerCase();
  const initialChannel = membership?.channel || (['wellhub','totalpass','fitpass'].includes(legacyChannel) ? legacyChannel : 'hubmind');
  const selectedPlanId = membership?.plan_id || plans[0]?.id || '';
  const channelLabels = { hubmind:'Hub Mind', wellhub:'WellHub', totalpass:'Total Pass', fitpass:'FitPass' };

  modal.innerHTML = `
    <div class="modal-box membership-manage-modal">
      <div class="modal-title"><i class="ti ti-id-badge-2" style="color:var(--blue)"></i> Gestionar acceso</div>
      <div class="membership-manage-member"><strong>${escHtml(member.full_name || member.email || 'Miembro')}</strong><span>${escHtml(member.email || '')}</span></div>
      <div class="field-group">
        <label class="field-label">Origen / canal</label>
        <select class="field-input" id="mm-channel">
          ${Object.entries(channelLabels).map(([v,l]) => `<option value="${v}"${v === initialChannel ? ' selected' : ''}>${l}</option>`).join('')}
        </select>
      </div>
      <div class="field-group" id="mm-plan-group">
        <label class="field-label">Plan Hub Mind</label>
        <select class="field-input" id="mm-plan">
          ${plans.map(p => `<option value="${p.id}"${p.id === selectedPlanId ? ' selected' : ''}>${escHtml(p.name)}</option>`).join('')}
        </select>
      </div>
      <div class="em-row-2">
        <div class="field-group"><label class="field-label">Inicio</label><input class="field-input" type="date" id="mm-start" value="${membership?.starts_at || today}" /></div>
        <div class="field-group"><label class="field-label">Vencimiento</label><input class="field-input" type="date" id="mm-expiry" value="${membership?.expires_at || ''}" /></div>
      </div>
      <div class="field-group" id="mm-amount-group"><label class="field-label">Monto pagado</label><input class="field-input" type="number" min="0" step="0.01" id="mm-amount" value="${membership?.amount_paid ?? ''}" placeholder="0.00" /></div>
      <div class="membership-manage-note" id="mm-note"></div>
      <div class="login-error hidden" id="mm-error"></div>
      <div class="modal-actions"><button class="btn-secondary" id="mm-cancel">Cancelar</button><button class="save-btn" id="mm-save"><i class="ti ti-check"></i> Guardar acceso</button></div>
    </div>`;
  document.body.appendChild(modal);

  const errorEl = modal.querySelector('#mm-error');
  const showError = msg => { errorEl.textContent = msg; errorEl.classList.remove('hidden'); };
  const syncChannel = () => {
    const isHub = modal.querySelector('#mm-channel').value === 'hubmind';
    modal.querySelector('#mm-plan-group').classList.toggle('hidden', !isHub);
    modal.querySelector('#mm-amount-group').classList.toggle('hidden', !isHub);
    modal.querySelector('#mm-note').textContent = isHub
      ? 'Gestión manual: esta acción no genera un ingreso en Finanzas. Para cobrar una renovación, utiliza Renewal Command Center.'
      : 'Los convenios externos no usan subtipos ni créditos de Hub Mind.';
  };
  modal.querySelector('#mm-channel').onchange = syncChannel;
  syncChannel();
  modal.querySelector('#mm-cancel').onclick = () => modal.remove();
  modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });

  modal.querySelector('#mm-save').onclick = async () => {
    const channel = modal.querySelector('#mm-channel').value;
    const planId = channel === 'hubmind' ? modal.querySelector('#mm-plan').value : null;
    const startsAt = modal.querySelector('#mm-start').value;
    const expiresAt = modal.querySelector('#mm-expiry').value;
    const amountPaid = channel === 'hubmind' ? modal.querySelector('#mm-amount').value : '';
    if (!startsAt || (channel === 'hubmind' && !planId)) { showError('Completa el canal, plan y fecha de inicio'); return; }
    if (expiresAt && expiresAt < startsAt) { showError('El vencimiento no puede ser anterior al inicio'); return; }
    const btn = modal.querySelector('#mm-save');
    btn.disabled = true; btn.textContent = 'Guardando...'; errorEl.classList.add('hidden');
    try {
      await MembershipEngineAPI.saveAccess({ userId: member.id, channel, planId, startsAt, expiresAt, amountPaid });
      showToast('✓ Acceso actualizado');
      modal.remove();
      if (onSaved) await onSaved();
    } catch (err) {
      btn.disabled = false; btn.innerHTML = '<i class="ti ti-check"></i> Guardar acceso';
      showError(err.message || 'No se pudo guardar el acceso');
    }
  };
}

// ---- CLASSES SCHEDULE VIEW ----
const CLASS_TYPE_INFO = {
  crossfit: { label: 'HUB X',        color: 'blue'   },
  hyrox:    { label: 'HYROX',        color: 'yellow' },
  strength: { label: 'Strength Lab', color: 'purple' },
  athx:     { label: 'ATHX',         color: 'orange' },
  openbox:  { label: 'Open Gym',     color: 'green'  },
};

function timeToMinutes(t) {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}
function fmtTime(t) {
  // '17:00:00' -> '5:00 PM'
  const [h, m] = t.split(':').map(Number);
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2,'0')} ${ampm}`;
}

async function renderClasses(listId = 'classes-list', labelId = 'classes-date-label') {
  const listEl = el(listId);
  if (!listEl) return;
  listEl.innerHTML = '<div class="atleta-loading"><i class="ti ti-loader-2"></i> Cargando...</div>';
  
  // Fecha/hora actual en CDMX
  const now = new Date();
  const cdmxStr = now.toLocaleString('en-US', { timeZone: 'America/Mexico_City' });
  const cdmx = new Date(cdmxStr);
  const dayOfWeek = cdmx.getDay();
  const nowMin = cdmx.getHours() * 60 + cdmx.getMinutes();

 const labelEl = el(labelId);
  if (labelEl) labelEl.textContent = cdmx.toLocaleDateString('es-MX', { weekday:'long', day:'numeric', month:'long' });

  let classes;
  try {
    const date = cdmxDateStr(now);
    const [catalog,regular] = await Promise.all([ScheduleAPI.getActivityDay(date),ScheduleAPI.getAll().catch(()=>[])]);
    const effective=ScheduleAPI.forDate(regular,date);
    classes = catalog.activities.map(c=>{
      const matched=effective.filter(r=>r.class_type===c.class_type && r.start_time===c.start_time && r.end_time===c.end_time);
      return {...c,rosterId:c.kind==='regular'?c.id:matched.length===1?matched[0].id:null};
    }).sort((a,b)=>timeToMinutes(a.start_time)-timeToMinutes(b.start_time));
  } catch(e) {
    listEl.textContent = e.message || 'Horario no disponible';
    return;
  }

  if (!classes.length) {
    listEl.innerHTML = '<div class="lb-empty" style="padding:32px;text-align:center">No hay clases programadas para hoy.</div>';
    return;
  }

  listEl.innerHTML = '';
  if (classes.some(c=>c.class_type==='openbox')) {
    const note=document.createElement('p');
    note.style.cssText='font-size:12px;color:var(--text2);padding:8px';
    note.textContent='Horario publicado de Open Gym: 11:40–16:30. Consulta todos los bloques reservables en Reservas.';
    listEl.append(note);
  }
  classes.forEach(c => {
    const startMin = timeToMinutes(c.start_time);
    const endMin   = timeToMinutes(c.end_time);
    const info     = CLASS_TYPE_INFO[c.class_type] || { label: c.class_type, color: 'green' };

    let status, statusLabel;
    if (nowMin >= startMin && nowMin < endMin) { status = 'live';     statusLabel = 'En curso'; }
    else if (nowMin >= endMin)                  { status = 'past';     statusLabel = 'Terminada'; }
    else                                        { status = 'upcoming'; statusLabel = 'Próxima'; }

    const card = document.createElement('div');
    card.className = `class-card class-${status}`;
    card.innerHTML = `
      <div class="class-time-col">
        <div class="class-time-start">${fmtTime(c.start_time)}</div>
        <div class="class-time-end">${fmtTime(c.end_time)}</div>
      </div>
      <div class="class-info-col">
        <span class="class-type-badge ${info.color}">${escHtml(info.label)}</span>
      </div>
      <div class="class-status-col">
        ${status === 'live' ? '<span class="class-live-dot"></span>' : ''}
        <span class="class-status-label class-status-${status}">${statusLabel}</span>
      </div>`;
    if(c.rosterId&&listId==='classes-list'&&['coach','admin','master_admin'].includes(state.role)){
      const b=document.createElement('button');b.type='button';b.className='a360-btn';b.textContent='Atletas y lesiones';b.onclick=()=>Athlete360.classRoster(c.rosterId,cdmxDateStr(now),info.label,c.class_type);card.append(b);
    }
    if(c.kind==='booking'){
      const b=document.createElement('button');b.type='button';b.className='a360-btn';
      b.textContent=c.blocked?'Bloqueado · Ver reservas':'Ver reservas';
      b.onclick=()=>document.querySelector(listId==='aclasses-list'?'[data-aview="bookings"]':'[data-view="bookings"]')?.click();
      card.append(b);
    }
    listEl.appendChild(card);
  });

  // Auto-refresh cada minuto para actualizar el estado en curso/pasada
  clearTimeout(window._classesTimer);
  window._classesTimer = setTimeout(() => {
    if (el(listId) && el(listId).offsetParent !== null) renderClasses(listId, labelId);
  }, 60000);
}
// ---- REPORTS (admin only) ----
function cdmxDateStr(d = new Date()) {
  return d.toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
}

async function renderReports() {
  const contentEl = el('reports-content');

  // Rango por defecto: últimos 30 días
  if (!el('reports-start').value) {
    const end = new Date();
    const start = new Date(); start.setDate(start.getDate() - 29);
    el('reports-start').value = cdmxDateStr(start);
    el('reports-end').value   = cdmxDateStr(end);
  }

async function load() {
    const startDate = el('reports-start').value;
    const endDate   = el('reports-end').value;
    if (!startDate || !endDate) return;

    contentEl.innerHTML = '<div class="atleta-loading"><i class="ti ti-loader-2"></i> Cargando...</div>';
    const [checkins, profiles, lastCheckins] = await Promise.all([
      ReportAPI.checkinsInRange(startDate, endDate),
      ReportAPI.profilesWithMembership(),
      ReportAPI.lastCheckinPerUser(),
    ]);
    const profileMap = {};
    profiles.forEach(p => { profileMap[p.id] = p; });

    // Agrupar por día (en hora CDMX)
    const byDay = {};
    checkins.forEach(c => {
      const day = new Date(c.timestamp).toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
      byDay[day] = (byDay[day] || 0) + 1;
    });

    // Construir array de todos los días del rango (incluyendo los de 0)
    const days = [];
    const cur = new Date(startDate + 'T12:00:00');
    const last = new Date(endDate + 'T12:00:00');
    while (cur <= last) {
      const key = cdmxDateStr(cur);
      days.push({ date: key, count: byDay[key] || 0 });
      cur.setDate(cur.getDate() + 1);
    }

    // Métricas resumen
    const total = checkins.length;
    const uniqueAthletes = new Set(checkins.filter(c => c.user_id).map(c => c.user_id)).size;
    const avgPerDay = days.length ? (total / days.length).toFixed(1) : 0;
    const maxCount = Math.max(...days.map(d => d.count), 1);
    const bestDay = days.reduce((a, b) => b.count > a.count ? b : a, days[0] || { count: 0 });

    // Barras del gráfico
    const bars = days.map(d => {
      const h = Math.round((d.count / maxCount) * 100);
      const dt = new Date(d.date + 'T12:00:00');
      const label = dt.toLocaleDateString('es-MX', { day: 'numeric', month: 'short' });
      return `<div class="chart-bar-wrap" title="${label}: ${d.count} check-ins">
        <div class="chart-bar" style="height:${h}%"><span class="chart-bar-val">${d.count || ''}</span></div>
        <div class="chart-bar-label">${dt.getDate()}</div>
      </div>`;
    }).join('');

    // Volumen por canal
    const CHANNEL_INFO = {
      membresia: { label: 'Membresía',  color: '#3B82F6' },
      wellhub:   { label: 'WellHub',    color: '#22C55E' },
      totalpass: { label: 'Total Pass', color: '#8B5CF6' },
      fitpass:   { label: 'FitPass',    color: '#EAB308' },
      _none:     { label: 'Sin asignar', color: '#94A3B8' },
    };
    const byChannel = {};
    checkins.forEach(c => {
      if (!c.user_id) return;
      const ch = profileMap[c.user_id]?.membership_channel || '_none';
      byChannel[ch] = (byChannel[ch] || 0) + 1;
    });
    const chTotal = Object.values(byChannel).reduce((a, b) => a + b, 0) || 1;
    const chSorted = Object.entries(byChannel).sort((a, b) => b[1] - a[1]);
    const channelRows = chSorted.length ? chSorted.map(([ch, count]) => {
      const info = CHANNEL_INFO[ch] || { label: ch, color: '#94A3B8' };
      const pct = Math.round((count / chTotal) * 100);
      return `<div class="channel-row">
        <div class="channel-head">
          <span class="channel-dot" style="background:${info.color}"></span>
          <span class="channel-name">${escHtml(info.label)}</span>
          <span class="channel-count">${count} <span class="channel-pct">(${pct}%)</span></span>
        </div>
        <div class="channel-bar-track"><div class="channel-bar-fill" style="width:${pct}%;background:${info.color}"></div></div>
      </div>`;
    }).join('') : '<div class="lb-empty">Sin datos de canal en este rango.</div>';

    // Membresías vencidas / por vencer
    const todayCdmx = new Date(cdmxDateStr() + 'T00:00:00');
    const withExpiry = profiles.filter(p => p.membership_expires);
    const expiryList = withExpiry.map(p => {
      const exp = new Date(p.membership_expires + 'T00:00:00');
      const daysLeft = Math.round((exp - todayCdmx) / 86400000);
      return { ...p, daysLeft, exp };
    }).filter(p => p.daysLeft <= 14) // vencidas o por vencer en 14 días
      .sort((a, b) => a.daysLeft - b.daysLeft);

    const expiredCount = expiryList.filter(p => p.daysLeft < 0).length;
    const soonCount    = expiryList.filter(p => p.daysLeft >= 0).length;

    const expiryRows = expiryList.length ? expiryList.map(p => {
      const name = p.full_name || '—';
      const chLabel = CHANNEL_INFO[p.membership_channel]?.label || '';
      const sub = p.membership_subtype ? ` · ${escHtml(p.membership_subtype)}` : '';
      const fmtExp = p.exp.toLocaleDateString('es-MX', { day: 'numeric', month: 'short' });
      let tag, cls;
      if (p.daysLeft < 0)       { tag = `Vencida hace ${-p.daysLeft}d`; cls = 'expired'; }
      else if (p.daysLeft === 0){ tag = 'Vence hoy';                    cls = 'soon'; }
      else                      { tag = `Vence en ${p.daysLeft}d`;      cls = 'soon'; }
      return `<div class="expiry-row">
        <div class="expiry-info">
          <div class="expiry-name">${escHtml(name)}</div>
          <div class="expiry-meta">${escHtml(chLabel)}${sub} · ${fmtExp}</div>
        </div>
        <span class="mem-expiry-tag ${cls}">${tag}</span>
      </div>`;
}).join('') : '<div class="lb-empty">Ninguna membresía vencida o por vencer. 👌</div>';

    // Atletas inactivos (sin check-in en 14+ días)
    const athletesList = await AthleteAPI.list();
    const nowMs = Date.now();
    const inactiveList = athletesList.map(a => {
      const lastTs = lastCheckins[a.id];
      const daysSince = lastTs ? Math.floor((nowMs - new Date(lastTs).getTime()) / 86400000) : null;
      return { ...a, lastTs, daysSince };
    }).filter(a => a.daysSince === null || a.daysSince >= 14)
      .sort((a, b) => {
        if (a.daysSince === null) return 1;
        if (b.daysSince === null) return -1;
        return b.daysSince - a.daysSince;
      });

    const neverCame = inactiveList.filter(a => a.daysSince === null).length;
    const inactiveRows = inactiveList.length ? inactiveList.slice(0, 30).map(a => {
      const name = a.display_name || '—';
      let tag, cls;
      if (a.daysSince === null) { tag = 'Nunca ha venido'; cls = 'expired'; }
      else if (a.daysSince >= 30) { tag = `${a.daysSince} días`; cls = 'expired'; }
      else { tag = `${a.daysSince} días`; cls = 'soon'; }
      const lastLabel = a.lastTs
        ? new Date(a.lastTs).toLocaleDateString('es-MX', { day:'numeric', month:'short', year:'numeric' })
        : 'Sin registro';
      return `<div class="expiry-row">
        <div class="expiry-info">
          <div class="expiry-name">${escHtml(name)}</div>
          <div class="expiry-meta">Última visita: ${lastLabel}</div>
        </div>
        <span class="mem-expiry-tag ${cls}">${tag}</span>
      </div>`;
    }).join('') : '<div class="lb-empty">Todos los atletas han venido recientemente. 🔥</div>';

    contentEl.innerHTML = `
      <div class="reports-stats-grid">
        <div class="admin-stat-card blue"><i class="ti ti-scan"></i><div class="admin-stat-num">${total}</div><div class="admin-stat-label">Check-ins totales</div></div>
        <div class="admin-stat-card green"><i class="ti ti-users"></i><div class="admin-stat-num">${uniqueAthletes}</div><div class="admin-stat-label">Atletas únicos</div></div>
        <div class="admin-stat-card yellow"><i class="ti ti-chart-line"></i><div class="admin-stat-num">${avgPerDay}</div><div class="admin-stat-label">Promedio/día</div></div>
        <div class="admin-stat-card purple"><i class="ti ti-trophy"></i><div class="admin-stat-num">${bestDay.count}</div><div class="admin-stat-label">Mejor día</div></div>
      </div>

      <div class="report-section-title">Asistencia diaria</div>
      <div class="chart-wrap">
        <div class="chart-bars">${bars}</div>
      </div>

   <div class="report-section-title">Volumen por canal</div>
      <div class="channel-list">${channelRows}</div>

      <div class="report-section-title">Membresías
        ${expiredCount ? `<span class="report-badge expired">${expiredCount} vencida${expiredCount === 1 ? '' : 's'}</span>` : ''}
        ${soonCount ? `<span class="report-badge soon">${soonCount} por vencer</span>` : ''}
      </div>
  <div class="expiry-list">${expiryRows}</div>

      <div class="report-section-title">Atletas inactivos
        <span class="report-badge expired">${inactiveList.length}</span>
        ${neverCame ? `<span class="report-badge soon">${neverCame} nunca</span>` : ''}
      </div>
      <div class="expiry-list">${inactiveRows}</div>`;
  }
  // Listeners de rango y presets
  el('reports-start').onchange = load;
  el('reports-end').onchange = load;
  document.querySelectorAll('.reports-preset-btn').forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll('.reports-preset-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const days = parseInt(btn.dataset.days);
      const end = new Date();
      const start = new Date(); start.setDate(start.getDate() - (days - 1));
      el('reports-start').value = cdmxDateStr(start);
      el('reports-end').value   = cdmxDateStr(end);
      load();
    };
  });

  await load();
}
// ---- MODAL DE EDICIÓN DE MIEMBRO (admin) ----
function showEditMemberModal(m, onSaved) {
  const modal = document.createElement('div');
  modal.className = 'modal-overlay';
  const isActive = m.is_active !== false;

  modal.innerHTML = `
    <div class="modal-box" style="max-width:420px">
      <div class="modal-title"><i class="ti ti-user-edit" style="color:var(--blue)"></i> Editar miembro</div>

      <div class="field-group">
        <label class="field-label">Nombre completo</label>
        <input class="field-input" id="em-name" value="${escHtml(m.full_name || '')}" placeholder="Nombre" />
      </div>

      <div class="field-group">
        <label class="field-label">Email</label>
        <input class="field-input" value="${escHtml(m.email || '')}" disabled style="opacity:.6;cursor:not-allowed" />
        ${state.role === "master_admin" && m.role !== "master_admin" ? `<button type="button" class="btn-secondary" id="em-change-email">Cambiar correo de acceso</button>` : `<span style="font-size:11px;color:var(--text3)">Correo de acceso protegido</span>`}
      </div>

      <div class="field-group">
        <label class="field-label">Género</label>
        <select class="field-input" id="em-gender">
          <option value=""${!m.gender ? ' selected' : ''}>Sin especificar</option>
          <option value="H"${m.gender === 'H' ? ' selected' : ''}>Hombre</option>
          <option value="M"${m.gender === 'M' ? ' selected' : ''}>Mujer</option>
        </select>
      </div>

            <div class="em-row-2">
        <div class="field-group">
          <label class="field-label">Fecha de nacimiento</label>
          <input class="field-input" type="date" id="em-birth" value="${m.birth_date || ''}" />
        </div>
        <div class="field-group">
          <label class="field-label">Teléfono</label>
          <input class="field-input" type="tel" id="em-phone" value="${escHtml(m.phone || '')}" placeholder="55 1234 5678" />
        </div>
      </div>
      ${m.birth_date ? `<div class="em-bday-hint"><i class="ti ti-cake"></i> ${fmtBirthday(m.birth_date)}</div>` : ''}

      ${canChangeMemberRole(state.role) ? `<div class="field-group">
        <label class="field-label">Rol</label>
        <select class="field-input" id="em-role">
          ${['atleta','coach','sales','admin','master_admin'].map(r => `<option value="${r}"${m.role === r ? ' selected' : ''}>${STAFF_ROLE_LABELS[r]}</option>`).join('')}
        </select>
      </div>` : `<div class="field-group"><label class="field-label">Rol</label><div class="field-input">${STAFF_ROLE_LABELS[m.role] || m.role}</div></div>`}

      <div class="em-status-row">
        <div>
          <div class="em-status-label">Estado de la cuenta</div>
          <div class="em-status-value ${isActive ? 'active' : 'inactive'}">
            ${isActive ? '● Activa' : '○ Inactiva'}
          </div>
        </div>
        <button class="em-toggle-btn ${isActive ? 'deactivate' : 'activate'}" id="em-toggle">
          ${isActive ? 'Desactivar' : 'Reactivar'}
        </button>
      </div>

      <div class="login-error hidden" id="em-error"></div>

      <div class="modal-actions">
        <button class="btn-secondary" id="em-cancel">Cancelar</button>
        <button class="save-btn" id="em-save"><i class="ti ti-check"></i> Guardar</button>
      </div>
    </div>`;
  document.body.appendChild(modal);

  const errEl = modal.querySelector('#em-error');
  const showErr = (msg) => { errEl.textContent = msg; errEl.classList.remove('hidden'); };

  modal.querySelector('#em-cancel').addEventListener('click', () => modal.remove());
  modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });

  const emailBtn = modal.querySelector('#em-change-email');
  if(emailBtn) emailBtn.onclick = async () => {
    const value = prompt('Nuevo correo de acceso:', m.email || '');
    if(value === null) return;
    const email = value.trim().toLowerCase();
    if(!email || email === (m.email || '').toLowerCase()) return;
    if(!confirm('Cambiar el correo de inicio de sesión a '+email+'?')) return;
    emailBtn.disabled = true;
    try {
      await MemberAPI.updateEmail(m.id,email);
      ProfileAPI.clearCache(); AthleteAPI.clearCache();
      modal.remove(); showToast('Correo actualizado');
      if(onSaved) onSaved();
    } catch(e) { showErr(e.message || 'No se pudo cambiar el correo'); }
    finally { emailBtn.disabled = false; }
  };

  // Activar / desactivar
  modal.querySelector('#em-toggle').addEventListener('click', async () => {
    const btn = modal.querySelector('#em-toggle');
    const newState = !(m.is_active !== false);
    const verb = newState ? 'reactivar' : 'desactivar';
    if (!confirm(`¿Seguro que quieres ${verb} a ${m.full_name || 'este miembro'}?`)) return;

    btn.disabled = true; btn.textContent = '...';
    const ok = await MemberAPI.setActive(m.id, newState);
    btn.disabled = false;

    if (ok) {
      showToast(`✓ Cuenta ${newState ? 'reactivada' : 'desactivada'}`);
      modal.remove();
      if (onSaved) onSaved();
    } else {
      btn.textContent = newState ? 'Reactivar' : 'Desactivar';
      showErr('Error al cambiar el estado');
    }
  });

  // Guardar cambios
  modal.querySelector('#em-save').addEventListener('click', async () => {
    const btn = modal.querySelector('#em-save');
    const name   = modal.querySelector('#em-name').value.trim();
    const gender = modal.querySelector('#em-gender').value;
    const role   = canChangeMemberRole(state.role) ? modal.querySelector('#em-role').value : m.role;
    const birth  = modal.querySelector('#em-birth').value;
    const phone  = modal.querySelector('#em-phone').value.trim();

    if (!name) { showErr('El nombre no puede estar vacío'); return; }
    errEl.classList.add('hidden');
    btn.disabled = true; btn.textContent = 'Guardando...';

    const tasks = [];
    if (name  !== (m.full_name  || '') || gender !== (m.gender || '') ||
        birth !== (m.birth_date || '') || phone  !== (m.phone  || '')) {
      tasks.push(MemberAPI.updateProfile(m.id, {
        full_name: name,
        gender: gender || null,
        birth_date: birth || null,
        phone: phone || null,
      }));
    }
    if (role !== m.role && !canChangeMemberRole(state.role)) { showErr('Solo el Admin Maestro puede cambiar roles'); btn.disabled = false; return; }
    if (role !== m.role) {
      tasks.push(
        MemberAPI.setRole(m.id, role).then(ok => {
          if (!ok) throw new Error('No se pudo cambiar el rol');
          return true;
        })
      );
    }

    if (!tasks.length) { modal.remove(); return; }

    try {
      const results = await Promise.all(tasks);
      btn.disabled = false; btn.innerHTML = '<i class="ti ti-check"></i> Guardar';

      if (results.every(Boolean)) {
        showToast('✓ Miembro actualizado');
        ProfileAPI.clearCache();
        AthleteAPI.clearCache();
        modal.remove();
        if (onSaved) onSaved();
      } else {
        showErr('Error al guardar algunos cambios');
      }
    } catch (e) {
      btn.disabled = false; btn.innerHTML = '<i class="ti ti-check"></i> Guardar';
      showErr(e.message || 'Error al guardar cambios');
    }
  });
}

  // Texto amigable de cumpleaños: edad y cuántos días faltan
function fmtBirthday(dateStr) {
  if (!dateStr) return '';
  const b   = new Date(dateStr + 'T12:00:00');
  const hoy = new Date(cdmxDateStr() + 'T12:00:00');

  // Próximo cumpleaños
  let prox = new Date(hoy.getFullYear(), b.getMonth(), b.getDate(), 12);
  if (prox < hoy) {
    prox = new Date(hoy.getFullYear() + 1, b.getMonth(), b.getDate(), 12);
  }

  // Edad que cumplirá en esa fecha
  const edadProx = prox.getFullYear() - b.getFullYear();
  const dias  = Math.round((prox - hoy) / 86400000);
  const fecha = b.toLocaleDateString('es-MX', { day: 'numeric', month: 'long' });

  if (dias === 0)  return `¡Hoy cumple ${edadProx} años! 🎉`;
  if (dias === 1)  return `Mañana cumple ${edadProx} años · ${fecha}`;
  if (dias <= 30)  return `Cumple en ${dias} días (${edadProx}) · ${fecha}`;
  return `${fecha} · ${edadProx - 1} años`;
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();


// CRM Sales Team V1 bindings
el('crm-sales-team-btn')?.addEventListener('click', openCRMSalesTeamModal);
el('crm-sales-team-close')?.addEventListener('click', closeCRMSalesTeamModal);
el('crm-sales-team-cancel')?.addEventListener('click', closeCRMSalesTeamModal);
el('crm-sales-team-modal')?.addEventListener('click', e => {
  if (e.target?.id === 'crm-sales-team-modal') closeCRMSalesTeamModal();
});
if (!['master_admin','admin'].includes(state.role)) {
  el('crm-sales-team-btn')?.classList.add('hidden');
}