import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';
import { notifyPwaNeedRefresh } from './lib/pwa';

// Register PWA service worker safely without wiping local IndexedDB data on updates
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  const updateSW = registerSW({
    immediate: false,
    onNeedRefresh() {
      notifyPwaNeedRefresh(updateSW);
    },
    onOfflineReady() {
      // App shell cached for offline use; user data remains safely in IndexedDB
    },
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
