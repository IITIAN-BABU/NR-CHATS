import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { initGlobalPWAInstallCapture } from './hooks/usePWAInstall';
import './index.css';

// Capture beforeinstallprompt immediately on app load across every screen
initGlobalPWAInstallCapture();

// Register Service Worker cleanly at scope '/' on HTTPS / localhost
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  const isSecureContext =
    window.isSecureContext ||
    window.location.protocol === 'https:' ||
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1';

  if (isSecureContext) {
    window.addEventListener('load', () => {
      try {
        navigator.serviceWorker
          .getRegistration('/')
          .then((existing) => {
            if (!existing) {
              return navigator.serviceWorker.register('/sw.js', { scope: '/' });
            }
            return existing;
          })
          .catch(() => {
            // Silently ignore SW registration issues in restricted previews
          });
      } catch {
        // Ignore
      }
    });
  }
}

createRoot(document.getElementById('root')!).render(<App />);
