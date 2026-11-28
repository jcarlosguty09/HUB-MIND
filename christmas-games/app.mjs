import {
  games, requiredGames, labels, stages, initialState, nameOf, entries, entryName,
  busyGuests, participation, matchSuggestion, randomPairs, elapsed, publicBoard, change
} from './engine.mjs';

const content = document.querySelector('#content');
const connection = document.querySelector('#connection');
const feedback = document.querySelector('#feedback');
const tv = location.pathname.replace(/\/$/, '').endsWith('/tv') || new URLSearchParams(location.search).has('tv');
const event = 'christmas_games_2026_event';
const board = 'christmas_games_2026_board';
let state = initialState();
let revision = -1;
let selected = games[0].id;
let waiting = false;
let reading = false;
let tvRows = [];
let tvPage = 0;
const tvPageSize = 6;

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);
const button = (label, action, id = '', value = '') =>
  '<button type="button" class="secondary" data-action="' + action + '" data-id="' + escape(id)
  + '" data-value="' + escape(value) + '">' + escape(label) + '</button>';
const option = (value, label, current) =>
  '<option value="' + escape(value) + '"' + (value === current ? ' selected' : '') + '>' + escape(label) + '</option>';
const select = (name, label, choices) => '<label>' + label + '<select aria-label="' + label + '" name="' + name + '" required>' + choices + '</select></label>';
const form = (action, id, fields, label) =>
  '<form data-action="' + action + '" data-id="' + escape(id) + '">' + fields + '<button>' + label + '</button></form>';
const scoreText = (game, value) => game.id === 'basket' ? Number(value) + ' canastas' : Number(value).toFixed(2) + ' s';

function report(message = '') {
  feedback.hidden = !message;
  feedback.textContent = message;
}

function renderBoard(rows, limit = Infinity, page = 0) {
  return '<div class="board-grid">' + rows.map(item => {
    const game = games.find(candidate => candidate.id === item.id);
    const pages = Math.ceil(item.rows.length / limit);
    const start = page ? (page % Math.max(1, pages)) * limit : 0;
    return '<article class="board"><h2>' + game.name + '</h2><p class="meta">' + labels[item.status]
      + (game.size && item.status !== 'finished' ? ' · ' + (item.phase === 'playoffs' ? 'Eliminatorias' : 'Clasificación') : '') + '</p>'
      + (item.podium.length ? '<h3>Podio</h3><ol class="medals">' + item.podium.map(name => '<li>' + escape(name) + '</li>').join('') + '</ol>' : '')
      + (item.rows.length ? '<ol class="board-list" start="' + (start + 1) + '">' + item.rows.slice(start, start + limit).map(row => '<li><strong>' + escape(row.name)
        + '</strong><span class="meta">' + (game.size
          ? Math.round(row.rate * 100) + '% · ' + Number(row.wins) + '/' + Number(row.played) + (row.eligible ? '' : ' · mínimo ' + Number(item.minimum))
          : scoreText(game, row.value)) + '</span></li>').join('') + '</ol>'
        + (pages > 1 ? '<p class="meta">Página ' + (start / limit + 1) + ' de ' + pages + '</p>' : '')
        : '<p class="meta">Sin resultados todavía</p>') + '</article>';
  }).join('') + '</div>';
}

function guestOptions(current, excludeBusy = false) {
  const busy = busyGuests(state);
  return option('', 'Selecciona', current) + state.guests.filter(guest => !excludeBusy || !busy.has(guest.id))
    .map(guest => option(guest.id, guest.name, current)).join('');
}

function guestPanel() {
  const incomplete = state.guests.filter(guest => participation(state, guest.id) < requiredGames).length;
  const register = !state.closed && games.some(game => state.games[game.id].phase === 'qualifying' && state.games[game.id].status !== 'finished');
  const nameInput = (name = '') => '<label>Nombre<input name="name" maxlength="80" required value="' + escape(name) + '"></label>';
  return '<details data-key="guests" open><summary>Participantes · ' + state.guests.length + '</summary>'
    + (register ? '<p class="meta">Usa el nombre que la persona acepta mostrar en la pantalla pública.</p>'
      + form('guest', '', nameInput(), 'Registrar') : '')
    + '<p class="meta">' + incomplete + ' pendientes de completar ' + requiredGames + ' juegos distintos.</p>'
    + (state.guests.length ? '<details data-key="guest-list"><summary>Ver y editar participantes</summary><ul class="list">'
      + state.guests.map(guest => '<li><p>' + escape(guest.name) + ' · ' + participation(state, guest.id)
        + '/' + requiredGames + ' juegos</p>' + form('guest', guest.id, nameInput(guest.name), 'Guardar nombre') + '</li>').join('')
      + '</ul></details>' : '') + '</details>';
}

function pairPanel(game, record) {
  if (game.size !== 2) return '';
  const edit = !state.closed && record.phase === 'qualifying' && record.status !== 'finished';
  const fields = (first, second) => select('first', 'Integrante 1', guestOptions(first)) + select('second', 'Integrante 2', guestOptions(second));
  return '<details data-key="pairs-' + game.id + '"><summary>Parejas · ' + record.pairs.length + '</summary>'
    + (edit ? form('pair', '', fields(), 'Crear pareja') + button('Sortear parejas disponibles', 'random') : '')
    + '<ul class="list">' + record.pairs.map(pair => '<li><strong>' + escape(entryName(state, game, pair.id)) + '</strong>'
      + (pair.name ? '<p class="meta">' + pair.members.map(id => escape(nameOf(state, id))).join(' + ') + '</p>' : '')
      + form('pair-name', pair.id, '<label>Nombre de pareja<input name="name" maxlength="80" value="'
        + escape(pair.name) + '"></label>', 'Guardar nombre')
      + (edit && !record.matches.some(match => match.sides.includes(pair.id) && !match.winner) ? form('pair', pair.id, fields(...pair.members), 'Cambiar integrantes') : '')
      + '</li>').join('') + '</ul></details>';
}

function renderMatch(game, record, match) {
  const matchName = id => entryName(state, game, id);
  const editable = match.started && (match.winner || record.status === 'running')
    && (record.phase === 'qualifying' || match.stage !== 'qualifying');
  return '<li><strong>' + stages[match.stage] + ' · ' + match.sides.map(id => escape(matchName(id))).join(' vs. ') + '</strong>'
    + (match.winner ? '<p>Ganó ' + escape(matchName(match.winner)) + '</p>' : '')
    + (editable ? form('result', match.id,
      select('winner', 'Ganador', option('', 'Selecciona') + match.sides.map(id => option(id, matchName(id), match.winner)).join('')),
      match.winner ? 'Corregir resultado' : 'Guardar resultado') : '')
    + (!match.started && !state.closed && record.status === 'running' ? button('Iniciar partido', 'match', match.id) : '')
    + (match.started && !match.winner ? button('Cancelar partido', 'cancel-match', match.id) : '') + '</li>';
}

function tournament(game, record) {
  const offer = matchSuggestion(state, game);
  const blocked = busyGuests(state);
  const available = entries(state, game).filter(entry => entry.members.every(id => !blocked.has(id)));
  const picks = current => option('', 'Selecciona') + available.map(entry => option(entry.id, entryName(state, game, entry.id), current)).join('');
  const qualifying = !state.closed && record.phase === 'qualifying';
  const active = record.matches.filter(match => match.stage !== 'qualifying' || !match.winner);
  const history = record.matches.filter(match => match.stage === 'qualifying' && match.winner).reverse();
  const pending = active.some(match => match.started && !match.winner);
  return pairPanel(game, record)
    + (qualifying ? form('minimum', '', '<label>Mínimo clasificatorio<input name="value" type="number" min="3" step="1" required value="' + record.minimum + '"></label>', 'Guardar mínimo') : '')
    + (qualifying && record.status === 'running' && !pending
      ? form('match', '', select('first', 'Lado A', picks(offer[0])) + select('second', 'Lado B', picks(offer[1])), 'Iniciar partido')
        + '<p class="meta">La sugerencia da prioridad a quienes tienen menos partidos.</p>' + button('Abrir semifinales', 'playoffs') : '')
    + (active.length ? '<ul class="list">' + active.map(match => renderMatch(game, record, match)).join('') + '</ul>' : '')
    + (history.length ? '<details data-key="history-' + game.id + '"><summary>Historial de clasificación · ' + history.length + '</summary><ul class="list">'
      + history.map(match => renderMatch(game, record, match)).join('') + '</ul></details>' : '')
    + (!state.closed && record.phase === 'playoffs' && !pending
      ? '<div class="actions">' + button('Volver a clasificación', 'reset-playoffs')
        + (active.some(match => ['final', 'bronze'].includes(match.stage) && match.winner) ? button('Reiniciar partidos de medalla', 'reset-medals') : '') + '</div>' : '');
}

function attemptForm(game, attempt) {
  const current = attempt.value !== null;
  const input = current || game.id === 'basket'
    ? '<label>' + (game.id === 'basket' ? 'Canastas' : 'Segundos') + '<input name="value" type="number" required min="'
      + (game.id === 'basket' ? '0" step="1' : '0.01" step="0.01') + '" value="' + escape(attempt.value) + '"></label>' : '';
  return form('score', attempt.id, input + '<label class="check"><input type="checkbox" name="valid"'
    + (current && !attempt.valid ? '' : ' checked') + '> Intento válido</label>',
    current ? 'Corregir intento' : game.id === 'basket' ? 'Guardar canastas' : 'Detener y guardar tiempo');
}

function attempts(game, record) {
  const active = record.attempts.find(attempt => attempt.value === null);
  const history = record.attempts.filter(attempt => attempt.value !== null).reverse();
  return (game.id === 'dona' ? '<p>El cronómetro mide cuánto tardas en desatar el hilo y dejar la dona en el plato usando las manos. '
    + 'Retira el hilo por completo antes de comer. Come a tu ritmo, sentado y bajo supervisión. Revisa los alérgenos. '
    + 'Si tienes dificultad para tragar o prefieres omitir la comida, puedes participar solo en el reto cronometrado.</p>'
    : '<p>Cuenta las canastas de un participante en 60 segundos.</p>')
    + (active ? '<p><strong>' + escape(nameOf(state, active.guest)) + '</strong></p><p class="clock" id="clock" aria-label="Cronómetro"></p>'
      + (record.status === 'running' ? attemptForm(game, active) : '') + button('Cancelar intento', 'cancel-attempt', active.id) : '')
    + (!active && !state.closed && record.status === 'running' ? form('attempt', '', select('guest', 'Participante', guestOptions('', true)), 'Iniciar intento') : '')
    + (history.length ? '<details data-key="attempts-' + game.id + '"><summary>Historial de intentos · ' + history.length + '</summary><ul class="list">'
      + history.map(attempt => '<li><strong>' + escape(nameOf(state, attempt.guest)) + '</strong> · ' + scoreText(game, attempt.value)
        + (attempt.valid ? '' : ' · Inválido') + attemptForm(game, attempt) + '</li>').join('') + '</ul></details>' : '');
}

function tick() {
  const clock = document.querySelector('#clock');
  if (!clock) return;
  const active = state.games[selected].attempts.find(attempt => attempt.value === null);
  const seconds = elapsed(active, Date.now()) / 1000;
  clock.textContent = selected === 'basket' ? Math.max(0, Math.ceil(60 - seconds)) + ' s' : seconds.toFixed(1) + ' s';
}

function render() {
  const open = new Map([...content.querySelectorAll('details[data-key]')].map(node => [node.dataset.key, node.open]));
  const game = games.find(item => item.id === selected);
  const record = state.games[selected];
  content.innerHTML = guestPanel()
    + '<section class="panel" aria-label="Control de juego"><label>Juego<select id="game" aria-label="Juego">'
    + games.map(item => option(item.id, item.name, selected)).join('') + '</select></label><h2>' + game.name + '</h2>'
    + '<p class="meta">' + labels[record.status] + '</p><div class="actions">'
    + (state.closed ? '' : [
      ['idle', 'paused'].includes(record.status) ? button(record.status === 'idle' ? 'Iniciar juego' : 'Reanudar juego', 'start') : '',
      record.status === 'running' ? button('Pausar juego', 'pause') : '',
      ['running', 'paused'].includes(record.status) ? button('Finalizar juego', 'finish') : '',
      !game.size && record.status === 'finished' ? button('Reabrir juego', 'reset-attempt-game') : ''
    ].join('')) + '</div>'
    + (game.size ? tournament(game, record) : attempts(game, record)) + '</section>'
    + renderBoard(publicBoard(state).filter(item => item.id === selected))
    + '<section class="panel"><h2>Evento</h2><p class="meta">Cada persona debe completar al menos tres juegos distintos.</p>'
    + (state.closed ? button('Reabrir evento', 'reopen')
      : games.every(item => state.games[item.id].status === 'finished') ? button('Cerrar evento', 'close') : '') + '</section>';
  for (const details of content.querySelectorAll('details[data-key]')) {
    if (open.has(details.dataset.key)) details.open = open.get(details.dataset.key);
  }
  tick();
}

async function sync(force = false) {
  if (reading || (waiting && !force)) return;
  reading = true;
  try {
    let rows;
    if (tv) {
      const res = await fetch(SUPABASE_URL + '/rest/v1/' + board + '?select=revision,board&id=eq.2026', {
        headers: { apikey: SUPABASE_ANON, Authorization: 'Bearer ' + SUPABASE_ANON }, cache: 'no-store'
      });
      if (!res.ok) throw new Error('No se pudo cargar la pantalla pública.');
      rows = await res.json();
    } else {
      Auth.loadSession();
      if (!Auth.isLoggedIn()) {
        content.innerHTML = '<p>Inicia sesión en <a href="/">HUB MIND</a> y vuelve a esta página.</p>';
        connection.textContent = 'Se requiere una cuenta de organización.';
        revision = -1;
        return;
      }
      rows = await sbReq('GET', event + '?select=revision,state&id=eq.2026');
    }
    if (!rows.length) {
      revision = -1;
      content.textContent = tv ? 'La pantalla pública aún no está disponible.' : 'Pide que agreguen tu cuenta a la lista de operadores.';
      connection.textContent = 'Sin acceso al evento.';
      return;
    }
    const row = rows[0];
    connection.textContent = 'Datos en vivo';
    // Leave an in-progress form intact. Its eventual save still checks the revision.
    if (row.revision <= revision || (waiting && !force)
      || (!force && document.activeElement?.closest('form'))) return;
    revision = row.revision;
    if (tv) {
      tvRows = row.board ?? publicBoard(initialState());
      content.innerHTML = renderBoard(tvRows, tvPageSize, tvPage);
    } else {
      state = row.state ?? initialState();
      render();
    }
  } catch (error) {
    connection.textContent = error.message + ' Reintentando…';
  } finally {
    reading = false;
  }
}

const confirms = {
  'reset-playoffs': 'Se eliminarán los resultados de las eliminatorias. ¿Continuar?',
  'reset-medals': 'Se eliminarán los resultados de la final y tercer lugar. ¿Continuar?',
  'cancel-match': '¿Cancelar este partido?',
  'cancel-attempt': '¿Cancelar este intento?'
};

async function submit(type, id, data) {
  if (waiting || reading || revision < 0) {
    report('Espera a que termine la sincronización e inténtalo de nuevo.');
    return;
  }
  if (confirms[type] && !window.confirm(confirms[type])) return;
  if (type === 'pair' && id && state.games[selected].matches.some(match => match.sides.includes(id))
    && !window.confirm('El cambio corregirá los integrantes de esta pareja en sus partidos anteriores. ¿Continuar?')) return;
  const now = Date.now();
  const attempt = state.games[selected].attempts.find(item => item.id === id);
  const generatedId = id || crypto.randomUUID();
  const action = {
    id: generatedId, type, game: selected,
    name: data.get('name'), members: [data.get('first'), data.get('second')],
    sides: [data.get('first'), data.get('second')], guest: data.get('guest'), winner: data.get('winner'),
    valid: data.has('valid'), value: Number(data.get('value'))
  };
  if (type === 'random') action.pairs = randomPairs(state, games.find(game => game.id === selected))
    .map(members => ({ id: crypto.randomUUID(), members }));
  if (type === 'score' && data.get('value') === null && attempt) action.value = Math.max(.01, Math.round(elapsed(attempt, now) / 10) / 100);

  report();
  let next;
  try {
    next = change(state, action, now);
  } catch (error) {
    report(error.message);
    return;
  }
  waiting = true;
  const buttons = [...content.querySelectorAll('button')];
  for (const item of buttons) item.disabled = true;
  try {
    revision = await sbReq('POST', 'rpc/christmas_games_2026_save', {
      expected_revision: revision, next_state: next, next_board: publicBoard(next)
    });
    state = next;
    render();
  } catch (error) {
    report(error.message);
    await sync(true);
  } finally {
    waiting = false;
    for (const item of buttons) item.disabled = false;
  }
}

if (tv) {
  document.body.classList.add('tv');
  document.querySelector('header nav').hidden = true;
  document.querySelector('header nav').style.display = 'none';
  setInterval(() => {
    if (!tvRows.some(game => game.rows.length > tvPageSize)) return;
    tvPage += 1;
    content.innerHTML = renderBoard(tvRows, tvPageSize, tvPage);
  }, 10000);
} else {
  content.addEventListener('change', event => {
    if (event.target.id !== 'game') return;
    selected = event.target.value;
    report();
    render();
  });
  content.addEventListener('submit', event => {
    event.preventDefault();
    const form = event.target;
    submit(form.dataset.action, form.dataset.id, new FormData(form));
  });
  content.addEventListener('click', event => {
    const control = event.target.closest('button[data-action]');
    if (control) submit(control.dataset.action, control.dataset.id, new FormData());
  });
  setInterval(tick, 100);
}
sync();
setInterval(sync, 2500);
