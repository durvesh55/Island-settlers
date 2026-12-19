import { PIECE_LIMITS } from './constants';
import { mulberry32Step } from './rng';
import type { GameState } from './types';

/** Copy the mutable parts of state (the board itself is immutable after generation). */
export function cloneState(s: GameState): GameState {
  return {
    ...s,
    players: s.players.map((p) => ({
      ...p,
      resources: { ...p.resources },
      devCards: [...p.devCards],
      newDevCards: [...p.newDevCards],
    })),
    setup: s.setup ? { ...s.setup, order: [...s.setup.order] } : null,
    buildings: { ...s.buildings },
    roads: { ...s.roads },
    bank: { ...s.bank },
    devDeck: [...s.devDeck],
    pendingDiscards: { ...s.pendingDiscards },
    robberVictims: [...s.robberVictims],
    tradeOffer: s.tradeOffer
      ? { ...s.tradeOffer, give: { ...s.tradeOffer.give }, want: { ...s.tradeOffer.want }, responses: { ...s.tradeOffer.responses } }
      : null,
    dice: s.dice ? [s.dice[0], s.dice[1]] : null,
    log: [...s.log],
  };
}

/** Recount settlements left, for games saved when upgrading to a city still returned the settlement. */
export function withSettlementLimit(s: GameState): GameState {
  const built = (id: number) => Object.values(s.buildings).filter((b) => b.owner === id).length;
  return { ...s, players: s.players.map((p) => ({ ...p, settlementsLeft: Math.max(0, PIECE_LIMITS.settlements - built(p.id)) })) };
}

export function addLog(s: GameState, text: string, player: number | null = null): void {
  const id = (s.log.at(-1)?.id ?? -1) + 1;
  s.log.push({ id, text, player });
  if (s.log.length > 200) s.log.splice(0, s.log.length - 200);
}

/** Draw a random number in [0,1) from the state's RNG, advancing it (mutates `s`). */
export function nextRandom(s: GameState): number {
  const [value, next] = mulberry32Step(s.rngState);
  s.rngState = next;
  return value;
}
