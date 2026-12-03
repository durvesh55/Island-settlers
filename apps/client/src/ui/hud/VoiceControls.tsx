import { useGameStore } from '../../store/useGameStore';
import { MicIcon, MicOffIcon } from '../icons';

/** Join, mute and leave the room's voice call; lists who is in it. */
export function VoiceBar() {
  const voice = useGameStore((s) => s.voice);
  const muted = useGameStore((s) => s.micMuted);
  const members = useGameStore((s) => s.voiceMembers);
  const seats = useGameStore((s) => s.online?.lobby?.seats);
  const connected = useGameStore((s) => s.online?.connection === 'connected');
  const join = useGameStore((s) => s.joinVoice);
  const leave = useGameStore((s) => s.leaveVoice);
  const toggleMic = useGameStore((s) => s.toggleMic);
  const names = members.map((m) => seats?.[m.seat]?.name).filter(Boolean);

  return (
    <div className="mb-3 shrink-0 border-b border-gold-600/30 pb-3">
      <div className="flex flex-wrap gap-2">
        {voice === 'off' ? (
          <button className="btn-wood text-sm" disabled={!connected} onClick={() => void join()}>
            <MicIcon width={16} height={16} /> Join voice
          </button>
        ) : (
          <>
            <button className="btn-wood text-sm" disabled={voice !== 'on'} onClick={toggleMic}>
              {muted ? <MicOffIcon width={16} height={16} /> : <MicIcon width={16} height={16} />}
              {voice !== 'on' ? 'Connecting…' : muted ? 'Unmute' : 'Mute'}
            </button>
            <button className="btn-wood text-sm" onClick={leave}>
              Leave voice
            </button>
          </>
        )}
      </div>
      <p className="mt-1.5 text-xs text-parchment-300/70">{names.length > 0 ? `In voice: ${names.join(', ')}` : 'Nobody is in voice yet.'}</p>
    </div>
  );
}

/** Always-visible mute switch while in a call, so the drawer need not be open. */
export function MicButton() {
  const on = useGameStore((s) => s.voice === 'on');
  const muted = useGameStore((s) => s.micMuted);
  const toggleMic = useGameStore((s) => s.toggleMic);
  if (!on) return null;
  const label = muted ? 'Unmute microphone' : 'Mute microphone';
  return (
    <button className={`icon-btn ${muted ? 'text-red-300' : ''}`} title={label} aria-label={label} onClick={toggleMic}>
      {muted ? <MicOffIcon /> : <MicIcon />}
    </button>
  );
}
