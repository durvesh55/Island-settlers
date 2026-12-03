import type { VoiceMember, VoiceSignal } from '@island/engine';
import { getSocket, request } from './net';

/**
 * Voice chat: each browser holds a direct WebRTC audio connection to every other member
 * (at most five). The game server only relays the connection setup. STUN is enough on most
 * home networks; strict networks also need a TURN server, set through VITE_ICE_SERVERS
 * (a JSON array of RTCIceServer objects).
 */
function iceServers(): RTCIceServer[] {
  const raw = import.meta.env.VITE_ICE_SERVERS as string | undefined;
  if (raw) {
    try {
      return JSON.parse(raw) as RTCIceServer[];
    } catch {
      console.warn('VITE_ICE_SERVERS is not valid JSON; using the default STUN server');
    }
  }
  return [{ urls: 'stun:stun.l.google.com:19302' }];
}

interface Peer {
  pc: RTCPeerConnection;
  audio: HTMLAudioElement;
  /** Signals are applied one at a time, in the order they arrived. */
  queue: Promise<void>;
}

let mic: MediaStream | null = null;
/** Bumped on every stop, so a join that is still in progress knows to give up. */
let session = 0;
const peers = new Map<string, Peer>();

function dropPeer(id: string): void {
  const peer = peers.get(id);
  if (!peer) return;
  peer.pc.close();
  peer.audio.srcObject = null;
  peers.delete(id);
}

function peerFor(id: string): Peer {
  const existing = peers.get(id);
  if (existing) return existing;
  const pc = new RTCPeerConnection({ iceServers: iceServers() });
  const audio = new Audio();
  audio.autoplay = true;
  const peer: Peer = { pc, audio, queue: Promise.resolve() };
  peers.set(id, peer);
  for (const track of mic!.getTracks()) pc.addTrack(track, mic!);
  pc.onicecandidate = (e) => {
    if (e.candidate) getSocket().emit('voice:signal', { to: id, signal: { candidate: e.candidate.toJSON() } });
  };
  pc.ontrack = (e) => {
    audio.srcObject = e.streams[0];
    void audio.play().catch(() => {});
  };
  return peer;
}

function onSignal({ from, signal }: { from: string; signal: VoiceSignal }): void {
  if (!mic) return;
  const peer = peerFor(from);
  const { pc } = peer;
  peer.queue = peer.queue
    .then(async () => {
      if (signal.description) {
        await pc.setRemoteDescription(signal.description);
        if (signal.description.type === 'offer') {
          await pc.setLocalDescription(await pc.createAnswer());
          getSocket().emit('voice:signal', { to: from, signal: { description: pc.localDescription!.toJSON() } });
        }
      } else if (signal.candidate) await pc.addIceCandidate(signal.candidate);
    })
    .catch((err) => console.warn('Voice connection problem', err));
}

function onMembers(members: VoiceMember[]): void {
  const present = new Set(members.map((m) => m.id));
  for (const id of [...peers.keys()]) if (!present.has(id)) dropPeer(id);
}

/** Open the microphone and connect to everyone already in the call. Returns an error message, or null. */
export async function startVoice(): Promise<string | null> {
  const mine = ++session;
  if (!navigator.mediaDevices?.getUserMedia) return 'Voice chat needs a secure (https) page and a browser with microphone support.';
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch {
    return 'Could not use your microphone. Check that it is plugged in and allowed for this site.';
  }
  if (mine !== session) {
    stream.getTracks().forEach((t) => t.stop());
    return null;
  }
  mic = stream;
  const socket = getSocket();
  socket.on('voice:signal', onSignal);
  socket.on('voice:members', onMembers);
  const res = await request<{ peers: string[] }>('voice:join');
  if (mine !== session) return null;
  if (!res.ok) return res.error;
  // the newcomer makes the offers, so two sides never offer at once
  for (const id of res.peers) {
    const { pc } = peerFor(id);
    try {
      await pc.setLocalDescription(await pc.createOffer());
      if (mine !== session) return null;
      socket.emit('voice:signal', { to: id, signal: { description: pc.localDescription!.toJSON() } });
    } catch (err) {
      console.warn('Voice connection problem', err);
    }
  }
  return null;
}

export function setMicEnabled(enabled: boolean): void {
  mic?.getAudioTracks().forEach((t) => (t.enabled = enabled));
}

/** Release the microphone and close every connection. Safe to call when not in a call. */
export function stopVoice(): void {
  session++;
  if (!mic) return;
  mic.getTracks().forEach((t) => t.stop());
  mic = null;
  for (const id of [...peers.keys()]) dropPeer(id);
  const socket = getSocket();
  socket.off('voice:signal', onSignal);
  socket.off('voice:members', onMembers);
}
