import type { AILevel, DevCardType, PlayerColor } from './constants';
import type { GameAction, GameEvent } from './action-types';
import { emptyBundle, totalCards } from './resources';
import type { GameState, Player } from './types';

/* ───────────────────────────── Hidden information ───────────────────────────── */

/** Cards in a player's hand — works on full states and on redacted online views. */
export function handSize(p: Player): number {
  return p.handCount ?? totalCards(p.resources);
}

/** Development cards a player holds (playable + bought this turn). */
export function devCardTotal(p: Player): number {
  return p.devCardCount ?? p.devCards.length + p.newDevCards.length;
}

/** The `seat` (and `GameState.viewer`) of someone watching an online room without playing. */
export const SPECTATOR = -1;

/**
 * The copy of the game a given seat is allowed to see online. Spectators (seat SPECTATOR) see every
 * hand, but like everyone else never the deck order or the RNG state. Other players' resource cards and
 * development cards become counts only, the deck's order is hidden, and the RNG state is removed
 * so nobody can predict dice or draws. When the game is over everything is revealed.
 */
export function redactFor(state: GameState, seat: number | null): GameState {
  if (state.phase === 'gameOver') return { ...state, rngState: 0, viewer: seat ?? undefined };
  if (seat === SPECTATOR) return { ...state, viewer: SPECTATOR, rngState: 0, devDeck: state.devDeck.map((): DevCardType => 'knight') };
  return {
    ...state,
    viewer: seat ?? undefined,
    rngState: 0,
    devDeck: state.devDeck.map((): DevCardType => 'knight'),
    players: state.players.map((p) =>
      p.id === seat
        ? p
        : {
            ...p,
            resources: emptyBundle(),
            devCards: [],
            newDevCards: [],
            handCount: totalCards(p.resources),
            devCardCount: p.devCards.length + p.newDevCards.length,
          },
    ),
  };
}

/** Hide event details that only the players involved may know. */
export function redactEvents(events: GameEvent[], seat: number | null): GameEvent[] {
  if (seat === SPECTATOR) return events;
  return events.map((e) => {
    if (e.type === 'devCardBought' && e.player !== seat) return { type: 'devCardBought', player: e.player };
    if (e.type === 'stolen' && e.thief !== seat && e.victim !== seat) return { ...e, resource: null };
    return e;
  });
}

/* ───────────────────────────── Network protocol ───────────────────────────── */

export const ROOM_CODE_LENGTH = 5;
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** One seat in an online room, as every client sees it (no secrets). */
export interface SeatView {
  seat: number;
  name: string;
  color: PlayerColor;
  avatar: number;
  isAI: boolean;
  aiLevel?: AILevel;
  connected: boolean;
  isHost: boolean;
}

export interface LobbyView {
  code: string;
  status: 'lobby' | 'playing' | 'finished';
  seats: SeatView[];
  /** The receiving client's own seat, or SPECTATOR. */
  you: number;
  /** Names of the people watching (connected right now). */
  spectators: string[];
}

export interface JoinResult {
  code: string;
  /** SPECTATOR for someone watching. */
  seat: number;
  /** Secret that lets this browser reclaim its seat after a disconnect. */
  token: string;
}

export type Ack<T = object> = (res: ({ ok: true } & T) | { ok: false; error: string }) => void;

export interface GameUpdate {
  /** Redacted for the receiving seat. */
  state: GameState;
  events: GameEvent[];
  /** Increases by one with every change to the game. */
  seq: number;
}

export const CHAT_MAX_LENGTH = 200;

export interface ChatMessage {
  /** Increases by one with every message in the room. */
  id: number;
  name: string;
  color: PlayerColor;
  text: string;
}

/** A browser that is in the room's voice call. */
export interface VoiceMember {
  /** Connection id, used to address signaling messages. */
  id: string;
  /** SPECTATOR for someone watching. */
  seat: number;
  name: string;
}

/** WebRTC connection setup, relayed between two browsers. The server never reads or carries audio. */
export interface VoiceSignal {
  description?: { type: 'offer' | 'answer' | 'pranswer' | 'rollback'; sdp?: string };
  candidate?: { candidate?: string; sdpMid?: string | null; sdpMLineIndex?: number | null; usernameFragment?: string | null };
}

export interface ClientToServerEvents {
  /** Answers with the members already in the call; the newcomer connects to each of them. */
  'voice:join': (ack: Ack<{ peers: string[] }>) => void;
  'voice:leave': (ack?: Ack) => void;
  'voice:signal': (req: { to: string; signal: VoiceSignal }) => void;
  'chat:send': (req: { text: string }, ack: Ack) => void;
  'room:create': (req: { name: string; avatar: number }, ack: Ack<JoinResult>) => void;
  'room:join': (req: { code: string; name?: string; avatar?: number; token?: string }, ack: Ack<JoinResult>) => void;
  /** Watch a room without taking a seat, in the lobby or mid-game. `token` resumes a previous watch. */
  'room:watch': (req: { code: string; name?: string; token?: string }, ack: Ack<JoinResult>) => void;
  'room:leave': (ack?: Ack) => void;
  'room:seat': (req: { name?: string; avatar?: number; color?: PlayerColor }, ack: Ack) => void;
  'room:addBot': (req: { level: AILevel }, ack: Ack) => void;
  'room:removeSeat': (req: { seat: number }, ack: Ack) => void;
  'room:start': (ack: Ack) => void;
  'room:newIsland': (ack: Ack) => void;
  'game:action': (action: GameAction, ack: Ack) => void;
}

export interface ServerToClientEvents {
  'room:lobby': (lobby: LobbyView) => void;
  'game:update': (update: GameUpdate) => void;
  'chat:message': (message: ChatMessage) => void;
  'voice:members': (members: VoiceMember[]) => void;
  'voice:signal': (message: { from: string; signal: VoiceSignal }) => void;
  /** Recent messages, sent when this browser joins or reconnects. */
  'chat:history': (messages: ChatMessage[]) => void;
  /** This browser lost its seat (removed by the host, or the room closed). */
  'room:closed': (reason: string) => void;
}
