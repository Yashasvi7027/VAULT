import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  base: '/VAULT/',
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['favicon.svg', 'vault-shield.svg'],
      manifest: {
        name: 'VAULT Password Manager',
        short_name: 'VAULT',
        description:
          'Simple, private, end-to-end encrypted password manager for everyone.',
        theme_color: '#0F2547',
        background_color: '#F8FAFC',
        display: 'standalone',
        start_url: '/VAULT/',
        scope: '/VAULT/',
        icons: [
          {
            src: 'vault-shield.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any maskable',
          },
        ],
      },
      workbox: {
        // Cache ONLY static app-shell assets. Never cache Supabase API calls or user data.
        globPatterns: ['**/*.{js,css,html,svg,wasm,woff2}'],
        globIgnores: ['**/404.html'],
        navigateFallback: '/VAULT/index.html',
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [
          {
            // Explicitly prevent caching Supabase or external auth/API traffic
            urlPattern: ({ url }) => url.hostname.includes('supabase'),
            handler: 'NetworkOnly',
          },
        ],
      },
    }),
  ],
});
