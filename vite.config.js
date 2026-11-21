import { defineConfig } from 'vite';
import path from 'node:path';

const generatedDirectories = ['data', 'output', 'dist', process.env.DATA_DIR, process.env.OUTPUT_DIR]
  .filter(Boolean).map((directory) => path.resolve(directory).replace(/\\/g, '/'));

export default defineConfig({
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    watch: { ignored: generatedDirectories.flatMap((directory) => [directory, `${directory}/**`]) },
    proxy: { '/api': `http://127.0.0.1:${process.env.PORT || 3001}` },
  },
  preview: { host: '127.0.0.1' },
});
