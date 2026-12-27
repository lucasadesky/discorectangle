import { defineConfig, type Plugin } from 'vite';

/** LAN play: passes connection messages between the host's browser and a guest's, over Vite's own dev socket. Dev server only. */
const lanRelay = (): Plugin => ({
  name: 'second-spring-lan',
  configureServer(server) {
    server.ws.on('lan:msg', (data, client) => { server.ws.clients.forEach(c => { if (c !== client) c.send('lan:msg', data); }); });
    server.ws.on('lan:where', (_data, client) => { client.send('lan:here', { urls: server.resolvedUrls?.network ?? [] }); });
  },
});

// Relative base so a production build can be hosted from any folder. The dev server answers this computer only;
// `npm run host` (vite --host) opens it to other computers on the network for LAN play.
export default defineConfig({ base: './', server: { port: 5183 }, plugins: [lanRelay()] });
