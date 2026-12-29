import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

function normalizeBasePath(rawBase: string | undefined): string {
  const trimmed = rawBase?.trim();
  if (!trimmed || trimmed === '/') return '/';
  const withLeading = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`;
}

const basePath = normalizeBasePath(
  process.env.VITE_BASE_PATH ?? (process.env.CLOUDFLARE_WORKERS ? '/' : '/VAULT/')
);

export default defineConfig({
  base: basePath,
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
        start_url: basePath,
        scope: basePath,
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
        navigateFallback: `${basePath}index.html`,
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
