// LAN play, guest side: a full-screen video of player 2's view from the host, and this keyboard sent back to it.
const hot = import.meta.hot!;
document.body.classList.add('guest');
document.querySelectorAll('.hud, canvas').forEach(e => ((e as HTMLElement).style.display = 'none'));
const video = document.createElement('video'); video.autoplay = true; video.muted = true; video.playsInline = true;
video.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;object-fit:contain;background:#14100b';
const box = (css: string) => { const d = document.createElement('div'); d.className = 'hud'; d.style.cssText = css; document.body.append(d); return d; };
const status = box('left:50%;top:20px;transform:translateX(-50%);font-weight:600;text-align:center');
const tip = box('left:50%;bottom:20px;transform:translateX(-50%);max-width:min(620px,calc(100% - 32px));text-align:center;font-weight:500;display:none');
const name = box('left:16px;top:16px;font-weight:600;display:none');
const help = box('right:16px;bottom:20px;font-size:13px;display:none');
help.textContent = 'W A S D drive · Shift faster · Space use · Tab switch machine · X C boom · Q E level/tip · F mix';
document.body.prepend(video);
status.textContent = 'Looking for the host…';

let pc: RTCPeerConnection | null = null, ch: RTCDataChannel | null = null, live = false;
const me = Math.random().toString(36).slice(2, 10);   // tells this guest's messages apart from another computer's
const send = (m: object) => hot.send('lan:msg', { ...m, id: me });
let asked = 0;   // do not ask again while an answer is still being worked out
const join = () => { if (!live && (!pc || performance.now() - asked > 9000)) { asked = performance.now(); send({ to: 'host', join: true }); } };
function lost() { live = false; ch = null; pc?.close(); pc = null; status.style.display = ''; status.textContent = 'Lost the host. Trying again…'; for (const e of [tip, name, help]) e.style.display = 'none'; }

hot.on('lan:msg', async (m: any) => {
  if (m?.to !== 'guest' || (m.id && m.id !== me)) return;
  try {
    if (m.hostUp) { if (live) lost(); join(); }
    else if (m.busy) { if (!live) status.textContent = 'Someone else is already playing as player 2. Waiting for a free seat…'; }
    else if (m.sdp) {
      pc?.close();
      const conn = pc = new RTCPeerConnection();
      conn.ontrack = e => {
        video.srcObject = e.streams[0] ?? new MediaStream([e.track]); video.play().catch(() => {});
        try { (e.receiver as any).playoutDelayHint = 0; (e.receiver as any).jitterBufferTarget = 0; } catch { /* optional */ }
      };
      conn.ondatachannel = e => {
        const c = ch = e.channel;
        c.onopen = () => { live = true; status.style.display = 'none'; for (const el of [tip, name, help]) el.style.display = ''; };
        c.onmessage = ev => { try { const d = JSON.parse(ev.data); if (d.pong) { ping = performance.now() - d.pong; return; } if (d.stat) { hostFps = d.stat.fps; return; } name.textContent = 'Player 2 · ' + (d.machine ?? ''); tip.textContent = d.tip ?? ''; tip.style.display = d.tip ? '' : 'none'; } catch { /* ignore */ } };
        c.onclose = () => { if (pc === conn) lost(); };
      };
      conn.onconnectionstatechange = () => { if (pc === conn && ['failed', 'closed', 'disconnected'].includes(conn.connectionState)) lost(); };
      conn.onicecandidate = e => { if (e.candidate) send({ to: 'host', ice: e.candidate.toJSON() }); };
      await conn.setRemoteDescription(m.sdp);
      await conn.setLocalDescription(await conn.createAnswer());
      send({ to: 'host', sdp: conn.localDescription });
    } else if (m.ice && pc) await pc.addIceCandidate(m.ice);
  } catch (err) { console.warn('LAN guest', err); }
});
join(); setInterval(join, 3000);

// readout: is the lag the host's frame rate, the video, or the network?
let ping = 0, hostFps = 0, frames = 0, lastDelay = 0, lastEmitted = 0;
const meter = box('right:16px;top:16px;font-size:12px;font-variant-numeric:tabular-nums;display:none');
const count = () => { frames++; (video as any).requestVideoFrameCallback?.(count); }; (video as any).requestVideoFrameCallback?.(count);
setInterval(async () => {
  meter.style.display = live ? '' : 'none'; if (!live || !pc) { frames = 0; return; }
  if (ch?.readyState === 'open') ch.send(JSON.stringify({ ping: performance.now() }));
  let buf = 0, w = 0, h = 0;
  try { (await pc.getStats()).forEach((r: any) => { if (r.type === 'inbound-rtp' && r.kind === 'video') { const n = r.jitterBufferEmittedCount - lastEmitted; if (n > 0) buf = (r.jitterBufferDelay - lastDelay) / n * 1000; lastDelay = r.jitterBufferDelay; lastEmitted = r.jitterBufferEmittedCount; w = r.frameWidth; h = r.frameHeight; } }); } catch { /* ignore */ }
  meter.textContent = 'Host ' + hostFps + ' fps · video ' + frames + ' fps ' + (w ? w + '×' + h : '') + ' · network ' + Math.round(ping) + ' ms · buffer ' + Math.round(buf) + ' ms';
  (window as any).guest.meter = meter.textContent; frames = 0;
}, 1000);

// this keyboard drives player 2 on the host
const USED = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'Tab', 'KeyX', 'KeyC', 'KeyQ', 'KeyE', 'KeyF', 'ShiftLeft', 'ShiftRight'];
const down = new Set<string>();
const key = (code: string, d: boolean) => { if (d === down.has(code)) return; d ? down.add(code) : down.delete(code); if (ch?.readyState === 'open') ch.send(JSON.stringify({ code, down: d })); };
addEventListener('keydown', e => { if (USED.includes(e.code)) { e.preventDefault(); key(e.code, true); } });
addEventListener('keyup', e => { if (USED.includes(e.code)) key(e.code, false); });
addEventListener('blur', () => { for (const c of [...down]) key(c, false); });
video.addEventListener('pointerdown', e => { if (e.button === 0) key('Space', true); });
addEventListener('pointerup', () => key('Space', false));
(window as any).guest = { get live() { return live; }, video, key };
export {};
