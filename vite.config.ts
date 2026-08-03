/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg'],
      manifest: {
        name: 'EverythingTracker',
        short_name: 'Tracker',
        description: 'Local-first daily task tracker with streaks, focus timer, and mind map.',
        theme_color: '#6c5ce7',
        background_color: '#0f0f13',
        display: 'standalone',
        start_url: './',
        scope: './',
        icons: [
          {
            src: 'favicon.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any',
          },
          {
            src: 'icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        // Cache everything built by Vite (hashed JS/CSS, images, SVGs)
        globPatterns: ['**/*.{js,css,html,svg,png,ico,webmanifest}'],
        // SPA: any navigation request falls back to index.html
        navigateFallback: 'index.html',
        navigateFallbackDenylist: [/^\/api\//],
      },
    }),
  ],
  // Relative paths so built assets work at any deployment subpath
  // (GitHub Pages under /repo-name/, custom domain root, etc.)
  base: './',
  // In dev, forward /api to the desktop server (server/tracker.py) if one is
  // running, so `npm run dev` can exercise server mode. The data API needs the
  // access key: set ET_UI_KEY to the contents of
  // %APPDATA%\EverythingTracker\ui.key before `npm run dev`, or leave it unset
  // and the app quietly stays in standalone localStorage mode.
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:47822',
        changeOrigin: true,
        headers: process.env.ET_UI_KEY
          ? { 'X-Tracker-Token': process.env.ET_UI_KEY }
          : undefined,
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: false,
    include: ['src/**/*.test.{ts,tsx}'],
  },
})
