// LAN play, host side. The host's game draws the second player's view into a small canvas, which is sent
// to the guest's browser as live video; the guest's key presses come back on a data channel.
// Only works from the dev server (`npm run host`), which relays the connection messages.
export type LanHost = {
  /** Canvas the game copies player 2's view into each frame while a guest is connected. */
  canvas: HTMLCanvasElement; g: CanvasRenderingContext2D;
  connected: boolean;
  /** The live connection, for debugging. */
  peer(): RTCPeerConnection | null;
  /** Text shown on the guest's screen (machine name, tip). */
  say(info: object): void;
  /** Numbers for the guest's readout; sent as they are. */
  stat(info: object): void;
};
type Handlers = { onJoin(): void; onLeave(): void; onKey(code: string, down: boolean): void; onUrls(urls: string[]): void };

export function hostLan(h: Handlers): LanHost | null {
  const hot = import.meta.hot;
  if (!hot || typeof RTCPeerConnection === 'undefined') return null;
  const canvas = document.createElement('canvas'); canvas.width = 960; canvas.height = 540;   // a smaller picture keeps the frame rate up
  const g = canvas.getContext('2d')!; g.fillStyle = '#20180f'; g.fillRect(0, 0, 960, 540);
  const lan: LanHost = { canvas, g, connected: false, say() {}, stat() {}, peer: () => pc };
  lan.stat = info => { if (ch?.readyState === 'open') ch.send(JSON.stringify({ stat: info })); };
  let pc: RTCPeerConnection | null = null, ch: RTCDataChannel | null = null, stream: MediaStream | null = null, lastSay = '', guest = '';   // guest: id of the one computer we are talking to
  const send = (m: object) => hot.send('lan:msg', { ...m, id: guest });
  const drop = () => { if (lan.connected) { lan.connected = false; h.onLeave(); } ch = null; pc?.close(); pc = null; };
  lan.say = info => { const s = JSON.stringify(info); if (s !== lastSay && ch?.readyState === 'open') { ch.send(s); lastSay = s; } };

  async function accept(id: string) {
    drop(); guest = id;
    const me = pc = new RTCPeerConnection();
    stream ??= canvas.captureStream(60);
    const track = stream.getVideoTracks()[0]; try { track.contentHint = 'motion'; } catch { /* optional */ }
    const sender = me.addTrack(track, stream);
    const c = ch = me.createDataChannel('keys', { ordered: true });
    c.onopen = () => { if (pc !== me) return; lan.connected = true; lastSay = ''; h.onJoin(); };
    c.onmessage = e => { try { const m = JSON.parse(e.data); if (typeof m.code === 'string') h.onKey(m.code, !!m.down); else if (m.ping) c.send(JSON.stringify({ pong: m.ping })); } catch { /* ignore */ } };
    c.onclose = () => { if (pc === me) drop(); };
    me.onconnectionstatechange = () => { if (pc === me && ['failed', 'closed', 'disconnected'].includes(me.connectionState)) drop(); };
    me.onicecandidate = e => { if (e.candidate) send({ to: 'guest', ice: e.candidate.toJSON() }); };
    await me.setLocalDescription(await me.createOffer());
    try { const p = sender.getParameters(); p.encodings ??= [{}]; p.encodings[0].maxBitrate = 6_000_000; p.encodings[0].maxFramerate = 60; (p as any).degradationPreference = 'maintain-framerate'; await sender.setParameters(p); } catch { /* optional */ }
    send({ to: 'guest', sdp: me.localDescription });
  }
  hot.on('lan:msg', async (m: any) => {
    if (m?.to !== 'host') return;
    try {
      if (m.join) { if (lan.connected && m.id !== guest) hot.send('lan:msg', { to: 'guest', id: m.id, busy: true }); else await accept(String(m.id)); }
      else if (m.id !== guest) return;
      else if (m.sdp && pc) await pc.setRemoteDescription(m.sdp);
      else if (m.ice && pc) await pc.addIceCandidate(m.ice);
    } catch (err) { console.warn('LAN host ' + err); }
  });
  hot.on('lan:here', (d: any) => h.onUrls(d?.urls ?? []));
  hot.send('lan:where', {});
  hot.send('lan:msg', { to: 'guest', hostUp: true });   // a guest that was waiting asks again
  return lan;
}
