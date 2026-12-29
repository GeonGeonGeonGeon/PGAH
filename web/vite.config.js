import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { appIcons } from './icons.js';

export default defineConfig({
  plugins: [react(), appIcons()],
  // 이 PC 안에서만 받는 화면이라 파일 크기 경고는 뜻이 없다. 큰 mermaid 는 그림이 있을 때만 따로 받는다
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 4000, reportCompressedSize: false },
});
