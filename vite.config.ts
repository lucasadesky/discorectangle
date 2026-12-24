import { defineConfig } from 'vite';
// Relative base so a production build can be hosted from any folder.
export default defineConfig({ base: './', server: { port: 5183 } });
