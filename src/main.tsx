import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { initPwa } from './app/pwa';
import './styles/index.css';

const root = document.getElementById('root');
if (!root) throw new Error('Élément #root introuvable');

initPwa();

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
