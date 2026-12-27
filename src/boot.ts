// Picks what this page is: the game, or (on a second computer talking to the host's dev server) the guest screen.
const q = new URLSearchParams(location.search), local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
if (import.meta.env.DEV && (q.has('join') || (!local && !q.has('host')))) import('./guest');
else import('./main');
export {};
