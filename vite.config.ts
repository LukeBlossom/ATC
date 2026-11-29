import { defineConfig } from 'vitest/config';

// Tauri expects a fixed dev port and does not want Vite to clear its output.
export default defineConfig({
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  build: { target: 'safari15', outDir: 'dist' },
  test: { include: ['tests/**/*.test.ts'] },
});
