import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { initFeatureDetectedPolyfills } from './utils/polyfills';
import './styles/tokens.css';
import './styles/controls.css';
import './styles/app.css';

initFeatureDetectedPolyfills();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
