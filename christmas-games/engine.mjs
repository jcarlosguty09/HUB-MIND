export const games = [
  { id: 'sacos', name: 'Carrera de sacos', size: 2 },
  { id: 'hockey', name: 'Hockey', size: 1 },
  { id: 'futbolito', name: 'Futbolito', size: 2 },
  { id: 'jenga', name: 'Jenga', size: 2 },
  { id: 'basket', name: 'Basket', unit: 'canastas' },
  { id: 'dona', name: 'Dona con hilo', unit: 's' }
];

export const requiredGames = 3;
export const labels = { idle: 'Por iniciar', running: 'En juego', paused: 'En pausa', finished: 'Finalizado' };
export const stages = { qualifying: 'Clasificación', semi1: 'Semifinal 1', semi2: 'Semifinal 2', final: 'Final', bronze: 'Tercer lugar' };

export function initialState() {
  return {
    guests: [],
    closed: false,
    games: Object.fromEntries(games.map(({ id }) => [id, {
      status: 'idle', phase: 'qualifying', minimum: 3, pairs: [], matches: [], attempts: []
    }]))
  };
}

function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

export function nameOf(state, id) {
  return state.guests.find(guest => guest.id === id)?.name ?? '—';
}

export function entries(state, game) {
  return game.size === 2 ? state.games[game.id].pairs : state.guests.map(({ id }) => ({ id, members: [id] }));
}

export function entryName(state, game, id) {
  const entry = entries(state, game).find(item => item.id === id);
  return entry?.name || entry?.members.map(member => nameOf(state, member)).join(' + ') || '—';
}

export function busyGuests(state) {
  return new Set(games.flatMap(game => {
    const record = state.games[game.id];
    return [
      ...record.matches.filter(match => match.started && !match.winner).flatMap(match => match.members),
      ...record.attempts.filter(attempt => attempt.value === null).map(attempt => attempt.guest)
    ];
  }));
}

export function participation(state, id) {
  return games.filter(game => {
    const record = state.games[game.id];
    return record.matches.some(match => match.winner && match.members.includes(id))
      || record.attempts.some(attempt => attempt.guest === id && attempt.value !== null && attempt.valid);
  }).length;
}

export function tournamentRanks(state, game) {
  const record = state.games[game.id];
  return entries(state, game).map(entry => {
    const matches = record.matches.filter(match => match.stage === 'qualifying' && match.winner && match.sides.includes(entry.id));
    const wins = matches.filter(match => match.winner === entry.id).length;
    return { id: entry.id, played: matches.length, wins, rate: matches.length ? wins / matches.length : 0, eligible: matches.length >= record.minimum };
  }).sort((a, b) => b.rate - a.rate || b.played - a.played || a.id.localeCompare(b.id));
}

export function attemptRanks(state, game) {
  const best = new Map();
  const direction = game.id === 'basket' ? -1 : 1;
  for (const attempt of state.games[game.id].attempts) {
    if (attempt.value === null || !attempt.valid) continue;
    const previous = best.get(attempt.guest);
    if (!previous || direction * (attempt.value - previous.value) < 0) best.set(attempt.guest, attempt);
  }
  return [...best.values()].sort((a, b) => direction * (a.value - b.value) || a.started - b.started || a.id.localeCompare(b.id));
}

export function matchSuggestion(state, game) {
  const busy = busyGuests(state);
  const ranks = new Map(tournamentRanks(state, game).map(row => [row.id, row.played]));
  const candidates = entries(state, game).filter(entry => entry.members.every(id => !busy.has(id)))
    .sort((a, b) => ranks.get(a.id) - ranks.get(b.id)
      || Math.min(...a.members.map(id => participation(state, id))) - Math.min(...b.members.map(id => participation(state, id))));
  for (const first of candidates) {
    const second = candidates.find(entry => entry.id !== first.id && entry.members.every(id => !first.members.includes(id)));
    if (second) return [first.id, second.id];
  }
  return [];
}

export function elapsed(attempt, now) {
  return attempt.elapsed + (attempt.resumed === null ? 0 : Math.max(0, now - attempt.resumed));
}

function refreshMedalMatches(record) {
  const first = record.matches.find(match => match.stage === 'semi1');
  const second = record.matches.find(match => match.stage === 'semi2');
  if (!first?.winner || !second?.winner) return;
  const medal = (stage, sides) => {
    const existing = record.matches.find(match => match.stage === stage);
    if (!existing) record.matches.push({ id: stage, stage, sides, started: false });
    else if (existing.sides.some((id, i) => id !== sides[i])) {
      requireThat(!existing.started, 'Cancela primero el partido de medalla afectado.');
      existing.sides = sides;
    }
  };
  medal('final', [first.winner, second.winner]);
  medal('bronze', [first.sides.find(id => id !== first.winner), second.sides.find(id => id !== second.winner)]);
}

export function podium(state, game) {
  const record = state.games[game.id];
  if (!game.size) return record.status === 'finished' ? attemptRanks(state, game).slice(0, 3).map(attempt => nameOf(state, attempt.guest)) : [];
  const final = record.matches.find(match => match.stage === 'final');
  const bronze = record.matches.find(match => match.stage === 'bronze');
  if (!final?.winner || !bronze?.winner) return [];
  return [final.winner, final.sides.find(id => id !== final.winner), bronze.winner].map(id => entryName(state, game, id));
}

export function publicBoard(state) {
  return games.map(game => {
    const record = state.games[game.id];
    return {
      id: game.id, status: record.status, phase: record.phase, minimum: record.minimum,
      rows: game.size ? tournamentRanks(state, game).filter(row => row.played).map(row => ({
        name: entryName(state, game, row.id), played: row.played, wins: row.wins, rate: row.rate, eligible: row.eligible
      })) : attemptRanks(state, game).map(row => ({ name: nameOf(state, row.guest), value: row.value })),
      podium: podium(state, game)
    };
  });
}

function guestName(value) {
  const name = String(value ?? '').trim();
  requireThat(name.length && name.length <= 80, 'Escribe un nombre de hasta 80 caracteres.');
  return name;
}

function updatePair(state, game, record, action) {
  requireThat(game.size === 2 && record.phase === 'qualifying' && record.status !== 'finished', 'Las parejas se crean durante la clasificación.');
  const { members, id } = action;
  requireThat(members.length === 2 && new Set(members).size === 2 && members.every(member => state.guests.some(guest => guest.id === member)), 'Elige dos participantes distintos.');
  const pair = record.pairs.find(entry => entry.id === id);
  requireThat(!record.pairs.some(entry => entry.id !== id && entry.members.some(member => members.includes(member))), 'Cada participante puede tener una pareja por juego.');
  if (!pair) {
    record.pairs.push({ id, members });
    return;
  }
  const matches = record.matches.filter(match => match.sides.includes(id));
  requireThat(matches.every(match => match.winner), 'Resuelve el partido activo antes de cambiar esta pareja.');
  pair.members = members;
  for (const match of matches) {
    match.members = match.sides.flatMap(side => record.pairs.find(entry => entry.id === side).members);
  }
}

export function randomPairs(state, game, random = Math.random) {
  const busy = busyGuests(state);
  const paired = new Set(state.games[game.id].pairs.flatMap(pair => pair.members));
  const available = state.guests.map(guest => guest.id).filter(id => !busy.has(id) && !paired.has(id));
  for (let i = available.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [available[i], available[j]] = [available[j], available[i]];
  }
  const pairs = [];
  for (let i = 1; i < available.length; i += 2) pairs.push([available[i - 1], available[i]]);
  return pairs;
}

export function change(previous, action, now = Date.now()) {
  const state = structuredClone(previous);
  const { type, id } = action;
  requireThat(!state.closed || ['guest', 'pair-name', 'result', 'score', 'reopen'].includes(type), 'El evento está cerrado.');
  if (type === 'reopen' || type === 'close') {
    if (type === 'close') {
      requireThat(games.every(game => state.games[game.id].status === 'finished'), 'Finaliza los seis juegos antes de cerrar el evento.');
      requireThat(state.guests.every(guest => participation(state, guest.id) >= requiredGames), 'Cada participante debe completar al menos tres juegos distintos.');
    }
    state.closed = type === 'close';
    return state;
  }
  if (type === 'guest') {
    const guest = state.guests.find(item => item.id === id);
    const name = guestName(action.name);
    if (guest) guest.name = name;
    else {
      requireThat(!state.closed && games.some(game => {
        const record = state.games[game.id];
        return record.phase === 'qualifying' && record.status !== 'finished';
      }), 'La inscripción está cerrada.');
      state.guests.push({ id, name });
    }
    return state;
  }

  const game = games.find(item => item.id === action.game);
  requireThat(game, 'Juego desconocido.');
  const record = state.games[game.id];
  const pending = record.matches.some(match => match.started && !match.winner)
    || record.attempts.some(attempt => attempt.value === null);
  const activeAttempt = record.attempts.find(attempt => attempt.value === null);
  const match = record.matches.find(item => item.id === id);
  const attempt = record.attempts.find(item => item.id === id);

  switch (type) {
    case 'start':
      requireThat(['idle', 'paused'].includes(record.status), 'No se puede iniciar este juego.');
      record.status = 'running';
      if (activeAttempt) activeAttempt.resumed = now;
      break;
    case 'pause':
      requireThat(record.status === 'running', 'El juego debe estar en marcha.');
      record.status = 'paused';
      if (activeAttempt) {
        activeAttempt.elapsed = elapsed(activeAttempt, now);
        activeAttempt.resumed = null;
      }
      break;
    case 'finish':
      requireThat(['running', 'paused'].includes(record.status) && !pending, 'Resuelve los partidos o intentos activos.');
      requireThat(!game.size || podium(state, game).length === 3, 'Completa las semifinales, la final y el tercer lugar.');
      record.status = 'finished';
      break;
    case 'reset-attempt-game':
      requireThat(!game.size && !pending && record.status === 'finished', 'Solo se puede reabrir un juego de intentos finalizado.');
      record.status = 'paused';
      break;
    case 'minimum':
      requireThat(game.size && record.phase === 'qualifying' && Number.isSafeInteger(action.value) && action.value >= 3, 'Indica un mínimo de tres partidos o más.');
      record.minimum = action.value;
      break;
    case 'pair':
      updatePair(state, game, record, action);
      break;
    case 'pair-name': {
      const pair = record.pairs.find(entry => entry.id === id);
      requireThat(pair, 'Pareja desconocida.');
      pair.name = action.name?.trim() ? guestName(action.name) : '';
      break;
    }
    case 'random':
      requireThat(action.pairs.length, 'Se necesitan dos participantes libres sin pareja.');
      for (const pair of action.pairs) updatePair(state, game, record, pair);
      break;
    case 'playoffs': {
      requireThat(game.size && record.status === 'running' && record.phase === 'qualifying' && !pending, 'Termina los partidos activos antes de abrir las semifinales.');
      const seeds = tournamentRanks(state, game).filter(row => row.eligible).slice(0, 4);
      requireThat(seeds.length === 4, 'Se necesitan cuatro clasificados con el mínimo de partidos.');
      record.phase = 'playoffs';
      record.matches.push(
        { id: 'semi1', stage: 'semi1', sides: [seeds[0].id, seeds[3].id], started: false },
        { id: 'semi2', stage: 'semi2', sides: [seeds[1].id, seeds[2].id], started: false }
      );
      break;
    }
    case 'reset-playoffs':
      requireThat(record.phase === 'playoffs' && !pending, 'Resuelve los partidos activos antes de volver a la clasificación.');
      record.matches = record.matches.filter(item => item.stage === 'qualifying');
      record.phase = 'qualifying';
      record.status = 'paused';
      break;
    case 'match': {
      requireThat(game.size && record.status === 'running' && !pending, 'El juego debe estar listo para un partido.');
      const sides = record.phase === 'qualifying' ? action.sides : match?.sides;
      requireThat(sides?.length === 2 && sides[0] !== sides[1] && (!match || !match.started), 'Elige dos rivales distintos.');
      const roster = entries(state, game);
      const both = sides.map(side => roster.find(entry => entry.id === side));
      requireThat(both.every(Boolean), 'Rivales inválidos.');
      const members = both.flatMap(entry => entry.members);
      const busy = busyGuests(state);
      requireThat(new Set(members).size === members.length && members.every(member => !busy.has(member)), 'Hay un participante repetido u ocupado en otro juego.');
      if (match) Object.assign(match, { started: true, members });
      else record.matches.push({ id, sides, stage: 'qualifying', started: true, members });
      break;
    }
    case 'result':
      requireThat(match?.started && (match.winner || record.status === 'running') && match.sides.includes(action.winner), 'El resultado no corresponde a un partido activo.');
      requireThat(record.phase === 'qualifying' || match.stage !== 'qualifying', 'La clasificación ya está cerrada.');
      match.winner = action.winner;
      if (record.phase === 'playoffs') refreshMedalMatches(record);
      break;
    case 'reset-medals':
      requireThat(record.phase === 'playoffs' && !pending, 'Resuelve los partidos activos antes de reiniciar las medallas.');
      record.matches = record.matches.filter(item => !['final', 'bronze'].includes(item.stage));
      refreshMedalMatches(record);
      record.status = 'paused';
      break;
    case 'cancel-match':
      requireThat(match?.started && !match.winner, 'Solo se puede cancelar un partido activo.');
      if (match.stage === 'qualifying') record.matches = record.matches.filter(item => item.id !== id);
      else Object.assign(match, { started: false, members: [] });
      break;
    case 'attempt':
      requireThat(!game.size && record.status === 'running' && !pending && state.guests.some(guest => guest.id === action.guest), 'Elige un participante para iniciar el intento.');
      requireThat(!busyGuests(state).has(action.guest), 'El participante está ocupado en otro juego.');
      record.attempts.push({ id, guest: action.guest, started: now, resumed: now, elapsed: 0, value: null, valid: false });
      break;
    case 'score': {
      requireThat(attempt && (attempt.value !== null || record.status === 'running'), 'Reanuda el juego antes de guardar el intento.');
      const value = Number(action.value);
      requireThat(Number.isFinite(value) && (game.id === 'basket' ? Number.isSafeInteger(value) && value >= 0 : value > 0), 'Resultado inválido.');
      requireThat(!action.valid || game.id !== 'basket' || elapsed(attempt, now) >= 60000, 'Espera a que terminen los 60 segundos.');
      Object.assign(attempt, { value, valid: action.valid === true, elapsed: elapsed(attempt, now), resumed: null });
      if (state.closed) requireThat(state.guests.every(guest => participation(state, guest.id) >= requiredGames), 'Reabre el evento antes de reducir la participación por debajo del mínimo.');
      break;
    }
    case 'cancel-attempt':
      requireThat(attempt?.value === null, 'Solo se puede cancelar un intento activo.');
      record.attempts = record.attempts.filter(item => item.id !== id);
      break;
    default:
      throw new Error('Acción desconocida.');
  }
  return state;
}
