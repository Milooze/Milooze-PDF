import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { initPwa } from './app/pwa';
import './styles/index.css';

const root = document.getElementById('root');
if (!root) throw new Error('Élément #root introuvable');

initPwa();

// Mesures de performance (banc de test, diagnostic) : lecture seule.
Object.defineProperty(window, '__miloozePerf', {
  value: { render: () => import('./engine/render').then((m) => m.getRenderStats()) },
  enumerable: false,
});

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
