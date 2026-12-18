import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { handleImageProxy } from './server/imageProxy.mjs';

function imageProxyDevPlugin(): Plugin {
  return {
    name: 'foveator-image-proxy',
    configureServer(server) {
      server.middlewares.use('/api/image-proxy', (req, res) => {
        void handleImageProxy(req, res);
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), imageProxyDevPlugin()],
  build: {
    target: 'esnext',
    sourcemap: false,
  },
  server: {
    port: 5173,
    host: true,
  },
});
