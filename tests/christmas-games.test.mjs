import assert from 'node:assert/strict';
import test from 'node:test';
import { change, games, initialState, matchSuggestion, participation, publicBoard, randomPairs } from '../christmas-games/engine.mjs';

const act = (state, type, fields = {}, now = 1000) => change(state, { type, ...fields }, now);
const add = (state, count) => {
  for (let i = 1; i <= count; i += 1) state = act(state, 'guest', { id: String(i), name: 'Guest ' + i });
  return state;
};
const play = (state, game, id, sides, winner) => act(act(state, 'match', { game, id, sides }), 'result', { game, id, winner });

test('late names, manual and random pairs, first-time ranking priority, and cross-game locks', () => {
  let state = add(initialState(), 8);
  state = act(state, 'start', { game: 'hockey' });
  state = act(state, 'start', { game: 'sacos' });
  state = play(state, 'hockey', 'm1', ['1', '2'], '1');
  assert.deepEqual(matchSuggestion(state, games[1]), ['3', '4']);
  state = act(state, 'guest', { id: '10', name: ' Late ' });
  state = act(state, 'guest', { id: '10', name: 'Late guest' });
  assert.equal(state.guests.at(-1).name, 'Late guest');
  state = act(state, 'pair', { game: 'sacos', id: 'p1', members: ['1', '2'] });
  state = act(state, 'pair', { game: 'sacos', id: 'p1', members: ['1', '3'] });
  assert.throws(() => act(state, 'pair', { game: 'sacos', id: 'duplicate', members: ['1', '4'] }), /una pareja/);
  const pairs = randomPairs(state, games[0], () => .5).map((members, i) => ({ id: 'r' + i, members }));
  assert.equal(pairs.length, 3);
  state = act(state, 'random', { game: 'sacos', pairs });
  state = act(state, 'match', { game: 'hockey', id: 'm2', sides: ['1', '2'] });
  assert.throws(() => act(state, 'match', { game: 'sacos', id: 'm3', sides: ['p1', 'r0'] }), /ocupado/);
  state = act(state, 'pause', { game: 'hockey' });
  assert.throws(() => act(state, 'match', { game: 'sacos', id: 'm3', sides: ['p1', 'r0'] }), /ocupado/);
  state = act(state, 'cancel-match', { game: 'hockey', id: 'm2' });
  state = play(state, 'sacos', 'm3', ['p1', 'r0'], 'p1');
  assert.equal(participation(state, '1'), 2);
  assert.equal(publicBoard(state)[0].rows[0].wins, 1);
  state = act(state, 'pair-name', { game: 'sacos', id: 'p1', name: 'Los renos' });
  state = act(state, 'pair', { game: 'sacos', id: 'p1', members: [state.guests.find(guest => !state.games.sacos.pairs.some(pair => pair.members.includes(guest.id))).id, '3'] });
  assert.equal(publicBoard(state)[0].rows[0].name, 'Los renos');
  assert.equal(participation(state, '1'), 1);
  assert.equal(participation(state, '3'), 1);
});

test('minimum, unlimited qualifying matches, corrected winners, and medal bracket', () => {
  let state = add(initialState(), 4);
  state = act(state, 'start', { game: 'hockey' });
  assert.throws(() => act(state, 'minimum', { game: 'hockey', value: 2 }), /tres/);
  state = act(state, 'minimum', { game: 'hockey', value: 4 });
  const matches = [['1', '2'], ['1', '3'], ['1', '4'], ['2', '3'], ['2', '4'], ['3', '4']];
  for (const [i, sides] of matches.entries()) state = play(state, 'hockey', 'm' + i, sides, sides[0]);
  assert.throws(() => act(state, 'playoffs', { game: 'hockey' }), /cuatro clasificados/);
  state = play(state, 'hockey', 'm6', ['1', '2'], '2');
  state = play(state, 'hockey', 'm7', ['3', '4'], '3');
  state = act(state, 'result', { game: 'hockey', id: 'm6', winner: '1' });
  state = act(state, 'playoffs', { game: 'hockey' });
  assert.deepEqual(state.games.hockey.matches.slice(-2).map(match => match.sides), [['1', '4'], ['2', '3']]);
  for (const [id, winner] of [['semi1', '1'], ['semi2', '2'], ['final', '2'], ['bronze', '4']]) {
    state = act(state, 'match', { game: 'hockey', id });
    state = act(state, 'result', { game: 'hockey', id, winner });
  }
  state = act(state, 'finish', { game: 'hockey' });
  assert.deepEqual(publicBoard(state)[1].podium, ['Guest 2', 'Guest 1', 'Guest 4']);
  state = act(state, 'result', { game: 'hockey', id: 'final', winner: '1' });
  assert.deepEqual(publicBoard(state)[1].podium, ['Guest 1', 'Guest 2', 'Guest 4']);
  assert.throws(() => act(state, 'result', { game: 'hockey', id: 'semi1', winner: '4' }), /medalla/);
  state = act(state, 'reset-medals', { game: 'hockey' });
  state = act(state, 'result', { game: 'hockey', id: 'semi1', winner: '4' });
  assert.deepEqual(state.games.hockey.matches.find(match => match.id === 'final').sides, ['4', '2']);
});

test('60-second basketball with pause, best valid scores and times, and corrections', () => {
  let state = add(initialState(), 2);
  state = act(state, 'start', { game: 'basket' });
  state = act(state, 'start', { game: 'dona' });
  state = act(state, 'attempt', { game: 'basket', id: 'b', guest: '1' }, 1000);
  assert.throws(() => act(state, 'attempt', { game: 'dona', id: 'd', guest: '1' }), /ocupado/);
  state = act(state, 'pause', { game: 'basket' }, 11000);
  state = act(state, 'start', { game: 'basket' }, 30000);
  const basket = { game: 'basket', id: 'b', value: 10, valid: true };
  assert.throws(() => act(state, 'score', basket, 79999), /60 segundos/);
  const early = act(state, 'score', { ...basket, valid: false }, 79999);
  assert.throws(() => act(early, 'score', basket, 90000), /60 segundos/);
  state = act(state, 'score', basket, 80000);
  state = act(state, 'attempt', { game: 'basket', id: 'b2', guest: '1' }, 90000);
  state = act(state, 'score', { ...basket, id: 'b2', value: 12 }, 150000);
  state = act(state, 'score', { ...basket, id: 'b2', value: 12, valid: false }, 150000);
  for (const [i, guest, value, valid] of [[1, '1', 3, true], [2, '1', 1, false], [3, '2', 2, true], [4, '1', 1.5, true]]) {
    state = act(state, 'attempt', { game: 'dona', id: 'd' + i, guest });
    state = act(state, 'score', { game: 'dona', id: 'd' + i, value, valid });
  }
  state = act(state, 'finish', { game: 'basket' });
  state = act(state, 'finish', { game: 'dona' });
  const [basketBoard, donutBoard] = publicBoard(state).slice(-2);
  assert.deepEqual(basketBoard.rows, [{ name: 'Guest 1', value: 10 }]);
  assert.deepEqual(donutBoard.rows, [{ name: 'Guest 1', value: 1.5 }, { name: 'Guest 2', value: 2 }]);
  assert.deepEqual(donutBoard.podium, ['Guest 1', 'Guest 2']);
  assert.equal(participation(state, '1'), 2);
});

test('event closure requires three distinct games and cannot be invalidated by editing a score', () => {
  let state = add(initialState(), 2);
  for (const game of games) state.games[game.id].status = 'finished';
  assert.throws(() => act(state, 'close'), /tres juegos distintos/);
  for (const game of games.slice(0, 2)) {
    state.games[game.id].matches.push({ id: game.id, started: true, winner: '1', members: ['1', '2'] });
  }
  state.games.basket.attempts.push(...['1', '2'].map(guest => ({ id: guest, guest, value: 1, valid: true, resumed: null, elapsed: 60000 })));
  state = act(state, 'close');
  assert.equal(state.closed, true);
  assert.throws(() => act(state, 'score', { game: 'basket', id: '2', value: 1, valid: false }), /Reabre/);
  assert.equal(act(state, 'reopen').closed, false);
});
