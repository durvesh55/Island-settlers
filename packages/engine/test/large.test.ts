import { describe, expect, it } from 'vitest';
import {
  applyAction,
  axialDistance,
  BOARD_RULES,
  chooseAIAction,
  createGame,
  generateBoard,
  newAIMemory,
  pendingAIPlayers,
  PIECE_LIMITS,
  PLAYER_COLORS,
  recordAIAction,
  RESOURCES,
  TERRAINS,
  type AIMemory,
  type GameState,
  type PlayerConfig,
} from '../src';
import { must, playedSetup, totalResources } from './helpers';

const SEEDS = [1, 42, 1337, 2024, 99999, 123456789];

const seats = (n: number, ai = false): PlayerConfig[] =>
  Array.from({ length: n }, (_, i) => ({
    name: `P${i + 1}`,
    color: PLAYER_COLORS[i],
    avatar: i,
    isAI: ai,
    ...(ai ? { aiLevel: (['easy', 'normal', 'hard'] as const)[i % 3] } : {}),
  }));

describe('5–6 player board (CATAN 5-6 extension)', () => {
  it.each(SEEDS)('has 30 hexes, 28 number discs and 11 harbors (seed %i)', (seed) => {
    const board = generateBoard(seed, 'large');
    expect(board.size).toBe('large');
    expect(board.hexes).toHaveLength(30);
    expect(board.harbors).toHaveLength(11);
    const rules = BOARD_RULES.large;
    for (const t of TERRAINS) expect(board.hexes.filter((h) => h.terrain === t)).toHaveLength(rules.terrains[t]);
    expect(board.hexes.filter((h) => h.terrain === 'desert')).toHaveLength(2);

    const tokens = board.hexes.map((h) => h.token).filter((t): t is number => t !== null);
    expect(tokens).toHaveLength(28);
    expect([...tokens].sort((a, b) => a - b)).toEqual([...rules.tokens].sort((a, b) => a - b));
    for (const h of board.hexes) expect(h.token === null).toBe(h.terrain === 'desert');

    // a flat planar graph of 30 hexagons: V - E + F = 1 (F counts the 30 hexes, not the sea)
    expect(board.edges.length).toBe(board.vertices.length + 29);
    // each corner touches 1–3 hexes and 2–3 edges
    for (const v of board.vertices) {
      expect(v.hexes.length).toBeGreaterThanOrEqual(1);
      expect(v.hexes.length).toBeLessThanOrEqual(3);
      expect(v.edges.length).toBeGreaterThanOrEqual(2);
      expect(v.edges.length).toBeLessThanOrEqual(3);
    }
  });

  it.each(SEEDS)('harbors match the extension and never share a corner (seed %i)', (seed) => {
    const board = generateBoard(seed, 'large');
    const types = board.harbors.map((h) => h.type);
    expect(types.filter((t) => t === 'any')).toHaveLength(6);
    for (const r of RESOURCES) expect(types.filter((t) => t === r)).toHaveLength(1);
    const corners = board.harbors.flatMap((h) => h.vertices);
    expect(new Set(corners).size).toBe(corners.length);
  });

  it.each(SEEDS)('never places 6 and 8 next to each other (seed %i)', (seed) => {
    const board = generateBoard(seed, 'large');
    const red = board.hexes.filter((h) => h.token === 6 || h.token === 8);
    expect(red).toHaveLength(6);
    for (const a of red) for (const b of red) if (a !== b) expect(axialDistance(a, b)).not.toBe(1);
  });

  it('is centred on the table and deterministic per seed', () => {
    const a = generateBoard(5, 'large');
    const b = generateBoard(5, 'large');
    expect(a).toEqual(b);
    const xs = a.hexes.map((h) => h.x);
    expect(Math.abs((Math.min(...xs) + Math.max(...xs)) / 2)).toBeLessThan(1e-9);
    const ys = a.hexes.map((h) => h.y);
    expect(Math.abs((Math.min(...ys) + Math.max(...ys)) / 2)).toBeLessThan(1e-9);
  });

  it('keeps the standard island untouched for 3–4 players', () => {
    const board = generateBoard(42);
    expect(board.hexes).toHaveLength(19);
    expect(board.harbors).toHaveLength(9);
  });
});

describe('5–6 player game setup', () => {
  it.each([5, 6])('creates a %i-player game on the big map with 25 extra resource cards and 9 extra development cards', (n) => {
    const g = createGame({ players: seats(n), seed: 3, firstPlayer: 0 });
    expect(g.board.size).toBe('large');
    for (const r of RESOURCES) expect(g.bank[r]).toBe(24);
    expect(g.devDeck).toHaveLength(34);
    const count = (c: string) => g.devDeck.filter((x) => x === c).length;
    expect([count('knight'), count('roadBuilding'), count('yearOfPlenty'), count('monopoly'), count('victoryPoint')]).toEqual([20, 3, 3, 3, 5]);
    expect(g.setup!.order).toHaveLength(n * 2);
  });

  it('uses the small map for 4 players', () => {
    const g = createGame({ players: seats(4), seed: 3, firstPlayer: 0 });
    expect(g.board.size).toBe('standard');
    for (const r of RESOURCES) expect(g.bank[r]).toBe(19);
    expect(g.devDeck).toHaveLength(25);
  });

  it('rejects more than 6 players and duplicate colors', () => {
    expect(() => createGame({ players: [...seats(6), { name: 'X', color: 'red', avatar: 0, isAI: false }] })).toThrow();
    const dup = seats(5);
    dup[4] = { ...dup[4], color: 'red' };
    expect(() => createGame({ players: dup })).toThrow();
  });
});

/** Finish the current player's turn after rolling a harmless number. */
function rollAndEnd(g: GameState): GameState {
  g = must(applyAction(g, { type: 'ROLL_DICE', player: g.currentPlayer }));
  while (g.phase === 'discard' || g.phase === 'moveRobber' || g.phase === 'steal') {
    if (g.phase === 'discard') {
      const [who, n] = Object.entries(g.pendingDiscards)[0];
      const hand = { ...g.players[Number(who)].resources };
      const out = { wood: 0, brick: 0, wool: 0, grain: 0, ore: 0 };
      for (let i = 0; i < n; i++) {
        const r = RESOURCES.find((x) => hand[x] > 0)!;
        hand[r]--;
        out[r]++;
      }
      g = must(applyAction(g, { type: 'DISCARD', player: Number(who), resources: out }));
    } else if (g.phase === 'moveRobber') {
      const hex = g.board.hexes.find((h) => h.id !== g.robberHex)!.id;
      g = must(applyAction(g, { type: 'MOVE_ROBBER', player: g.currentPlayer, hex }));
    } else {
      g = must(applyAction(g, { type: 'STEAL', player: g.currentPlayer, victim: g.robberVictims[0] }));
    }
  }
  return must(applyAction(g, { type: 'END_TURN', player: g.currentPlayer }));
}

describe('5–6 player turn order', () => {
  it.each([5, 6])('passes the dice to the left with %i players', (n) => {
    let g = playedSetup(11, seats(n));
    const order: number[] = [];
    for (let i = 0; i < n; i++) {
      order.push(g.currentPlayer);
      expect(g.phase).toBe('roll');
      g = rollAndEnd(g);
    }
    expect(order).toEqual(seats(n).map((_, i) => i));
    expect(g.currentPlayer).toBe(0);
  });
});

/** Let computer players play a whole 5–6 player game; every action must be legal. */
function playOut(game: GameState, maxSteps = 9000) {
  const memos: AIMemory[] = game.players.map(() => newAIMemory());
  let g = game;
  let steps = 0;
  const total = game.board.size === 'large' ? 24 * 5 : 19 * 5;
  while (g.phase !== 'gameOver' && steps < maxSteps) {
    let acted = false;
    for (const id of pendingAIPlayers(g)) {
      const action = chooseAIAction(g, id, memos[id]);
      if (!action) continue;
      const r = applyAction(g, action);
      if (!r.ok) throw new Error(`${g.players[id].name} tried ${JSON.stringify(action)} in ${g.phase}: ${r.error}`);
      recordAIAction(memos[id], g, action);
      g = r.state;
      acted = true;
      break;
    }
    if (!acted) throw new Error(`No computer player could act in phase ${g.phase}`);
    expect(totalResources(g)).toBe(total);
    for (const p of g.players) {
      const roads = Object.values(g.roads).filter((o) => o === p.id).length;
      const settlements = Object.values(g.buildings).filter((b) => b.owner === p.id && b.kind === 'settlement').length;
      const cities = Object.values(g.buildings).filter((b) => b.owner === p.id && b.kind === 'city').length;
      expect(roads + p.roadsLeft).toBe(PIECE_LIMITS.roads);
      expect(settlements + cities + p.settlementsLeft).toBe(PIECE_LIMITS.settlements);
      expect(cities + p.citiesLeft).toBe(PIECE_LIMITS.cities);
    }
    steps++;
  }
  return { game: g, steps };
}

describe('computer players on the 5–6 player board', () => {
  it.each([
    [5, 21],
    [5, 22],
    [6, 23],
    [6, 24],
  ])('play a complete %i-player game (seed %i)', (n, seed) => {
    const { game } = playOut(createGame({ players: seats(n, true), seed }));
    expect(game.phase).toBe('gameOver');
    expect(game.winner).toBe(game.currentPlayer);
    expect(Object.keys(game.buildings).length).toBeGreaterThan(2 * n);
  });
});
