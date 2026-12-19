import { afterEach, describe, expect, it } from 'vitest';
import { io as connect, type Socket } from 'socket.io-client';
import { newDb } from 'pg-mem';
import {
  chooseAIAction,
  newAIMemory,
  recordAIAction,
  validSetupRoadSpots,
  validSetupSettlementSpots,
  type ClientToServerEvents,
  type GameState,
  type GameUpdate,
  type LobbyView,
  type ServerToClientEvents,
} from '@island/engine';
import { startServer, type RunningServer } from '../src/server';
import { MemoryStore, PostgresStore, type RoomRecord } from '../src/store';

type Client = Socket<ServerToClientEvents, ClientToServerEvents> & { lobby?: LobbyView; game?: GameUpdate; updates: GameUpdate[] };

const servers: RunningServer[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const c of clients.splice(0)) c.disconnect();
  for (const s of servers.splice(0)) await s.close();
});

async function server(opts: Parameters<typeof startServer>[0] = {}) {
  const s = await startServer({ botDelayMs: 0, log: () => {}, ...opts });
  servers.push(s);
  return s;
}

function client(s: RunningServer): Promise<Client> {
  const c = connect(s.url, { transports: ['websocket'], forceNew: true, reconnection: false }) as Client;
  c.updates = [];
  c.on('room:lobby', (l) => (c.lobby = l));
  c.on('game:update', (u) => {
    c.game = u;
    c.updates.push(u);
  });
  clients.push(c);
  return new Promise((resolve, reject) => {
    c.once('connect', () => resolve(c));
    c.once('connect_error', reject);
  });
}

/** Emit with an acknowledgement and resolve with the server's answer. */
function call(c: Client, event: string, ...args: unknown[]): Promise<{ ok: boolean; error?: string; [k: string]: unknown }> {
  return new Promise((resolve) => (c.emit as (...a: unknown[]) => void)(event, ...args, resolve));
}

async function until<T>(fn: () => T | undefined | null | false, ms = 4000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('Timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Host + two friends in a fresh room. */
async function threeInRoom(s: RunningServer) {
  const a = await client(s);
  const created = await call(a, 'room:create', { name: 'Ana', avatar: 1 });
  expect(created.ok).toBe(true);
  const code = created.code as string;
  const b = await client(s);
  const c = await client(s);
  const jb = await call(b, 'room:join', { code: code.toLowerCase(), name: 'Ben', avatar: 2 });
  const jc = await call(c, 'room:join', { code, name: '  Cleo  ', avatar: 3 });
  expect(jb.ok && jc.ok).toBe(true);
  await until(() => a.lobby?.seats.length === 3 && c.lobby?.seats.length === 3);
  return { a, b, c, code, tokens: [created.token as string, jb.token as string, jc.token as string] };
}

describe('lobby', () => {
  it('creates rooms, gives each seat a unique color and keeps the host in charge', async () => {
    const s = await server();
    const { a, b, c } = await threeInRoom(s);
    const seats = a.lobby!.seats;
    expect(seats.map((x) => x.name)).toEqual(['Ana', 'Ben', 'Cleo']);
    expect(new Set(seats.map((x) => x.color)).size).toBe(3);
    expect(seats[0].isHost).toBe(true);
    expect(b.lobby!.you).toBe(1);

    expect(await call(b, 'room:addBot', { level: 'hard' })).toMatchObject({ ok: false, error: expect.stringMatching(/host/) });
    expect(await call(b, 'room:start')).toMatchObject({ ok: false });
    expect(await call(c, 'room:seat', { color: seats[0].color })).toMatchObject({ ok: false, error: expect.stringMatching(/Ana/) });

    expect((await call(a, 'room:addBot', { level: 'hard' })).ok).toBe(true);
    await until(() => c.lobby?.seats.length === 4);
    expect(c.lobby!.seats[3]).toMatchObject({ isAI: true, aiLevel: 'hard', connected: true });

    // up to six seats now (5–6 player extension); the room is full after two more
    expect((await call(a, 'room:addBot', { level: 'easy' })).ok).toBe(true);
    expect((await call(a, 'room:addBot', { level: 'easy' })).ok).toBe(true);
    await until(() => c.lobby?.seats.length === 6);
    expect(new Set(c.lobby!.seats.map((x) => x.color)).size).toBe(6);
    expect(await call(a, 'room:addBot', { level: 'easy' })).toMatchObject({ ok: false, error: expect.stringMatching(/full/) });

    const late = await client(s);
    expect(await call(late, 'room:join', { code: a.lobby!.code, name: 'Dev' })).toMatchObject({ ok: false, error: expect.stringMatching(/full/) });
    expect(await call(late, 'room:join', { code: 'ZZZZZ', name: 'Dev' })).toMatchObject({ ok: false, error: expect.stringMatching(/No room/) });
  });

  it('needs three players to start, and the host can remove a player', async () => {
    const s = await server();
    const a = await client(s);
    const created = await call(a, 'room:create', { name: 'Ana', avatar: 0 });
    const b = await client(s);
    await call(b, 'room:join', { code: created.code, name: 'Ben' });
    expect(await call(a, 'room:start')).toMatchObject({ ok: false, error: expect.stringMatching(/at least 3/) });

    const closed = new Promise<string>((r) => b.once('room:closed', r));
    expect((await call(a, 'room:removeSeat', { seat: 1 })).ok).toBe(true);
    expect(await closed).toMatch(/removed/);
    await until(() => a.lobby?.seats.length === 1);
  });
});

describe('chat', () => {
  it('relays messages to the room, keeps history for rejoins and limits flooding', async () => {
    const s = await server();
    const { a, b, c, code, tokens } = await threeInRoom(s);
    const received = new Promise<{ name: string; text: string }>((r) => c.once('chat:message', r));
    expect((await call(b, 'chat:send', { text: '  need   wheat  ' })).ok).toBe(true);
    expect(await received).toMatchObject({ name: 'Ben', text: 'need wheat' });

    expect((await call(a, 'chat:send', { text: '   ' })).ok).toBe(false);
    expect((await call(a, 'chat:send', null)).ok).toBe(false);
    const outsider = await client(s);
    expect((await call(outsider, 'chat:send', { text: 'hi' })).ok).toBe(false);

    const back = await client(s);
    const history = new Promise<{ text: string }[]>((r) => back.once('chat:history', r));
    await call(back, 'room:join', { code, token: tokens[1] });
    expect((await history).map((m) => m.text)).toEqual(['need wheat']);

    for (let i = 0; i < 5; i++) expect((await call(a, 'chat:send', { text: 'x'.repeat(500) })).ok).toBe(true);
    expect(await call(a, 'chat:send', { text: 'again' })).toMatchObject({ ok: false, error: expect.stringMatching(/too fast/) });
  });
});

describe('voice', () => {
  it('tracks who is in the call and relays signaling only between members', async () => {
    const s = await server();
    const { a, b, c } = await threeInRoom(s);
    let members: { id: string; seat: number }[] = [];
    c.on('voice:members', (m) => (members = m));
    expect(await call(a, 'voice:join')).toMatchObject({ ok: true, peers: [] });
    expect(await call(b, 'voice:join')).toMatchObject({ ok: true, peers: [a.id] });
    await until(() => members.length === 2);
    expect(members.map((m) => m.seat)).toEqual([0, 1]);

    const got: string[] = [];
    a.on('voice:signal', (m) => got.push(m.from));
    c.emit('voice:signal', { to: a.id!, signal: { candidate: {} } }); // not in the call
    await call(c, 'voice:leave'); // round trip, so the ignored signal has been handled
    b.emit('voice:signal', { to: a.id!, signal: { candidate: {} } });
    await until(() => got.length > 0);
    expect(got).toEqual([b.id]);

    b.disconnect();
    await until(() => members.length === 1);
    const outsider = await client(s);
    expect((await call(outsider, 'voice:join')).ok).toBe(false);
  });
});

describe('spectators', () => {
  it('watch from the lobby without taking a seat, and are listed for everyone', async () => {
    const s = await server();
    const { a, code } = await threeInRoom(s);
    const w = await client(s);
    expect(await call(w, 'room:watch', { code, name: '' })).toMatchObject({ ok: false, error: expect.stringMatching(/name/) });
    expect(await call(w, 'room:watch', { code: 'ZZZZZ', name: 'Wes' })).toMatchObject({ ok: false, error: expect.stringMatching(/No room/) });
    const res = await call(w, 'room:watch', { code: code.toLowerCase(), name: ' Wes ' });
    expect(res).toMatchObject({ ok: true, seat: -1, code });
    await until(() => a.lobby?.spectators.length === 1);
    expect(a.lobby!.spectators).toEqual(['Wes']);
    expect(a.lobby!.seats).toHaveLength(3);
    expect(w.lobby!.you).toBe(-1);

    // lobby controls are refused
    expect((await call(w, 'room:start')).ok).toBe(false);
    expect((await call(w, 'room:addBot', { level: 'easy' })).ok).toBe(false);
    expect((await call(w, 'room:seat', { name: 'Hijack' })).ok).toBe(false);

    // the game reaches spectators when the host starts it
    expect((await call(a, 'room:start')).ok).toBe(true);
    await until(() => w.game);
    expect(w.game!.state.viewer).toBe(-1);

    // leaving removes them from the list
    await call(w, 'room:leave');
    await until(() => a.lobby?.spectators.length === 0);
  });

  it('join mid-game, see every hand but not the deck or RNG, and cannot act', async () => {
    const s = await server();
    const { a, b, c, code } = await threeInRoom(s);
    expect((await call(a, 'room:start')).ok).toBe(true);
    await until(() => a.game && b.game && c.game);
    // play the first setup placement so there is something to watch
    const g = a.game!.state;
    const active = [a, b, c][g.currentPlayer];
    expect((await call(active, 'game:action', { type: 'PLACE_SETUP_SETTLEMENT', player: g.currentPlayer, vertex: validSetupSettlementSpots(g)[0] })).ok).toBe(true);

    const w = await client(s);
    expect(await call(w, 'room:watch', { code, name: 'Wes' })).toMatchObject({ ok: true, seat: -1 });
    await until(() => w.game?.seq === a.game!.seq);
    const view: GameState = w.game!.state;
    expect(view.viewer).toBe(-1);
    expect(view.rngState).toBe(0);
    expect(new Set(view.devDeck)).toEqual(new Set(['knight']));
    for (const p of view.players) {
      expect(p.handCount).toBeUndefined(); // real hands, not counts
      expect(p.devCardCount).toBeUndefined();
    }
    expect(Object.keys(view.buildings)).toHaveLength(1);

    // spectators cannot move for anyone
    const now = w.game!.state;
    const road = validSetupRoadSpots(now)[0];
    expect(await call(w, 'game:action', { type: 'PLACE_SETUP_ROAD', player: now.currentPlayer, edge: road })).toMatchObject({ ok: false });
    expect(await call(w, 'game:action', { type: 'PLACE_SETUP_ROAD', player: -1, edge: road })).toMatchObject({ ok: false });

    // and keep receiving live updates
    const seq = w.game!.seq;
    expect((await call(active, 'game:action', { type: 'PLACE_SETUP_ROAD', player: now.currentPlayer, edge: road })).ok).toBe(true);
    await until(() => w.game!.seq === seq + 1);
    expect(w.game!.state.roads[road]).toBe(now.currentPlayer);

    // a spectator reconnects with their token and is still a spectator
    const token = (await call(w, 'room:watch', { code, name: 'Wes' })).token as string;
    w.disconnect();
    const back = await client(s);
    expect(await call(back, 'room:join', { code, token })).toMatchObject({ ok: true, seat: -1 });
    await until(() => back.game);
    expect(back.game!.state.viewer).toBe(-1);
    expect(a.lobby!.seats).toHaveLength(3);
  });

  it('read chat but cannot send, and can join voice', async () => {
    const s = await server();
    const { a, code } = await threeInRoom(s);
    const w = await client(s);
    const history = new Promise<{ text: string }[]>((r) => w.once('chat:history', r));
    await call(a, 'chat:send', { text: 'before' });
    await call(w, 'room:watch', { code, name: 'Wes' });
    expect((await history).map((m) => m.text)).toEqual(['before']);

    const live = new Promise<{ text: string }>((r) => w.once('chat:message', r));
    await call(a, 'chat:send', { text: 'hello' });
    expect(await live).toMatchObject({ name: 'Ana', text: 'hello' });
    expect(await call(w, 'chat:send', { text: 'hi' })).toMatchObject({ ok: false, error: expect.stringMatching(/Spectators/) });

    let members: { seat: number; name: string }[] = [];
    a.on('voice:members', (m) => (members = m));
    expect((await call(a, 'voice:join')).ok).toBe(true);
    expect(await call(w, 'voice:join')).toMatchObject({ ok: true, peers: [a.id] });
    await until(() => members.length === 2);
    expect(members).toEqual([
      { id: a.id, seat: 0, name: 'Ana' },
      { id: w.id, seat: -1, name: 'Wes' },
    ]);
  });
});

describe('online game', () => {
  async function started() {
    const s = await server();
    const room = await threeInRoom(s);
    expect((await call(room.a, 'room:start')).ok).toBe(true);
    await until(() => room.a.game && room.b.game && room.c.game);
    return { s, ...room };
  }

  it('sends each player a view that hides other hands, the deck order and the RNG', async () => {
    const { a, b } = await started();
    const view: GameState = b.game!.state;
    expect(view.viewer).toBe(1);
    expect(view.rngState).toBe(0);
    expect(new Set(view.devDeck)).toEqual(new Set(['knight']));
    expect(view.devDeck).toHaveLength(25);
    expect(view.players[1].handCount).toBeUndefined();
    expect(view.players[0].handCount).toBe(0);
    expect(view.players[0].devCardCount).toBe(0);
    expect(a.game!.state.viewer).toBe(0);
  });

  it('only accepts actions from the seat whose turn it is, and broadcasts the result', async () => {
    const { a, b, c } = await started();
    const g = a.game!.state;
    const turn = g.currentPlayer;
    const sockets = [a, b, c];
    const active = sockets[turn];
    const other = sockets[(turn + 1) % 3];
    const vertex = validSetupSettlementSpots(g)[0];

    // pretending to be another seat
    expect(await call(other, 'game:action', { type: 'PLACE_SETUP_SETTLEMENT', player: turn, vertex })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/own seat/),
    });
    // acting out of turn
    expect(await call(other, 'game:action', { type: 'PLACE_SETUP_SETTLEMENT', player: (turn + 1) % 3, vertex })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/not your turn/),
    });
    // garbage
    expect((await call(active, 'game:action', { type: 'DISCARD', player: turn, resources: null })).ok).toBe(false);

    const seq = a.game!.seq;
    expect((await call(active, 'game:action', { type: 'PLACE_SETUP_SETTLEMENT', player: turn, vertex })).ok).toBe(true);
    for (const s of sockets) await until(() => s.game!.seq === seq + 1);
    expect(b.game!.state.buildings[vertex]).toEqual({ owner: turn, kind: 'settlement' });
    expect(c.game!.events).toEqual([{ type: 'settlementPlaced', player: turn, vertex }]);
    const road = validSetupRoadSpots(a.game!.state)[0];
    expect((await call(active, 'game:action', { type: 'PLACE_SETUP_ROAD', player: turn, edge: road })).ok).toBe(true);
  });

  it('lets a player reconnect to the same seat with their token', async () => {
    const { s, a, b, code, tokens } = await started();
    b.disconnect();
    await until(() => a.lobby!.seats[1].connected === false);
    const back = await client(s);
    const res = await call(back, 'room:join', { code, token: tokens[1] });
    expect(res).toMatchObject({ ok: true, seat: 1 });
    await until(() => back.game);
    expect(back.game!.state.viewer).toBe(1);
    await until(() => a.lobby!.seats[1].connected === true);
    // a stranger with a made-up token cannot take a seat once the game has started
    const stranger = await client(s);
    expect(await call(stranger, 'room:join', { code, token: 'nope', name: 'Eve' })).toMatchObject({ ok: false, error: expect.stringMatching(/started/) });
  });

  it('plays a whole game: one online human against two server-side computer players', async () => {
    const s = await server();
    const a = await client(s);
    const created = await call(a, 'room:create', { name: 'Ana', avatar: 0 });
    await call(a, 'room:addBot', { level: 'normal' });
    await call(a, 'room:addBot', { level: 'hard' });
    // The human seat is played by the same AI, but working only from its redacted view.
    const memo = newAIMemory();
    let lastSeq = -1;
    a.on('game:update', (u) => {
      if (u.seq <= lastSeq) return;
      lastSeq = u.seq;
      const action = chooseAIAction(u.state, 0, memo);
      if (!action) return;
      void call(a, 'game:action', action).then((r) => {
        if (r.ok) recordAIAction(memo, u.state, action);
      });
    });
    expect((await call(a, 'room:start')).ok).toBe(true);
    const end = await until(() => a.game?.state.phase === 'gameOver' && a.game, 60_000);
    expect(end.state.winner).not.toBeNull();
    // everything is revealed at the end
    expect(end.state.players.every((p) => p.handCount === undefined)).toBe(true);
    await until(() => a.lobby?.status === 'finished');
    const matches = await until(async () => (await (await fetch(`${s.url}/api/matches`)).json()) as unknown[]);
    expect(await matches).toHaveLength(1);
    expect(created.ok).toBe(true);
  }, 70_000);

  it('survives a server restart: rooms reload from the store and seats are reclaimed', async () => {
    const store = new MemoryStore();
    store.close = async () => {}; // keep the data across the restart
    const first = await startServer({ store, botDelayMs: 0, log: () => {} });
    const room = await (async () => {
      const a = await client(first);
      const created = await call(a, 'room:create', { name: 'Ana' });
      await call(a, 'room:addBot', { level: 'easy' });
      await call(a, 'room:addBot', { level: 'easy' });
      await call(a, 'room:start');
      await until(() => a.game);
      a.disconnect();
      return { code: created.code as string, token: created.token as string, seq: a.game!.seq };
    })();
    await first.close();

    const second = await server({ store });
    const back = await client(second);
    expect(await call(back, 'room:join', { code: room.code, token: room.token })).toMatchObject({ ok: true, seat: 0 });
    await until(() => back.game);
    expect(back.game!.seq).toBeGreaterThanOrEqual(room.seq);
    expect(back.lobby!.status).toBe('playing');
  });
});

describe('Postgres store', () => {
  it('saves, loads and updates rooms and records matches (pg-mem)', async () => {
    const { Pool } = newDb().adapters.createPg();
    const store = new PostgresStore(new Pool());
    await store.init();
    const room: RoomRecord = {
      code: 'ABCDE',
      status: 'lobby',
      hostSeat: 0,
      seats: [{ name: 'Ana', color: 'red', avatar: 0, isAI: false, token: 't1' }],
      game: null,
      seq: 0,
      createdAt: 1,
      updatedAt: 1,
    };
    await store.save(room);
    expect(await store.load('ABCDE')).toEqual(room);
    await store.save({ ...room, status: 'playing', seq: 3 });
    expect(await store.load('ABCDE')).toMatchObject({ status: 'playing', seq: 3 });
    expect(await store.load('NOPE1')).toBeNull();

    await store.recordMatch({ code: 'ABCDE', finishedAt: 1000, winner: 'Ana', turns: 50, players: [{ name: 'Ana', color: 'red', isAI: false, vp: 10 }] });
    await store.recordMatch({ code: 'FGHJK', finishedAt: 2000, winner: 'Ben', turns: 40, players: [] });
    const matches = await store.recentMatches(10);
    expect(matches.map((m) => m.winner)).toEqual(['Ben', 'Ana']);
    expect(matches[1].players[0]).toEqual({ name: 'Ana', color: 'red', isAI: false, vp: 10 });

    await store.remove('ABCDE');
    expect(await store.load('ABCDE')).toBeNull();
  });
});
