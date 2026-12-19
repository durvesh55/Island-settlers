import { useEffect, useRef, useState } from 'react';
import { CHAT_MAX_LENGTH, SPECTATOR } from '@island/engine';
import { PLAYER_PALETTE } from '../../lib/colors';
import { useGameStore } from '../../store/useGameStore';
import { VoiceBar } from './VoiceControls';

/** Table talk for online rooms. */
export function ChatPanel() {
  const chat = useGameStore((s) => s.chat);
  const sendChat = useGameStore((s) => s.sendChat);
  const connected = useGameStore((s) => s.online?.connection === 'connected');
  const spectating = useGameStore((s) => s.online?.seat === SPECTATOR);
  const watchers = useGameStore((s) => s.online?.lobby?.spectators ?? []);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  const canSend = connected && !busy && text.trim().length > 0;

  // keep the newest message in view
  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [chat]);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSend) return;
    setBusy(true);
    // a refused message stays in the box so it can be sent again
    if (await sendChat(text)) setText('');
    setBusy(false);
  };

  return (
    <>
      <VoiceBar />
      <ol ref={list} className="scroll-thin min-h-0 flex-1 space-y-2 overflow-y-auto pr-1 text-sm" aria-live="polite">
        {chat.length === 0 && <li className="text-parchment-300/70">No messages yet. Say hello to the table.</li>}
        {chat.map((m) => (
          <li key={m.id} className="break-words">
            <b className="font-display" style={{ color: PLAYER_PALETTE[m.color].accent }}>
              {m.name}
            </b>{' '}
            {m.text}
          </li>
        ))}
      </ol>
      {watchers.length > 0 && <p className="mt-2 shrink-0 text-xs text-parchment-300/70">Watching: {watchers.join(', ')}</p>}
      {spectating ? (
        <p className="mt-3 shrink-0 rounded-lg border border-gold-600/30 bg-gold-500/10 px-3 py-2 text-sm text-parchment-200">Spectators can read the chat but not send messages.</p>
      ) : (
      <form onSubmit={send} className="mt-3 flex shrink-0 gap-2">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={CHAT_MAX_LENGTH}
          placeholder="Message"
          aria-label="Chat message"
          autoComplete="off"
          className="min-w-0 flex-1 rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-parchment-50 outline-none focus:border-gold-400"
        />
        <button type="submit" className="btn-wood text-sm" disabled={!canSend}>
          Send
        </button>
      </form>
      )}
    </>
  );
}
