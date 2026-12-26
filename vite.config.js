import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// base: './' permite servir la app tanto en localhost como en cualquier subruta de GitHub Pages
export default defineConfig({
  base: './',
  plugins: [react()]
})
