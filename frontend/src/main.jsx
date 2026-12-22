import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import './index.css';
import App from './App.jsx';
import { ProvedorSessao } from './estado/Sessao.jsx';
import { ToastProvider } from './ui.jsx';
import { clienteConsultas, opcoesDePersistencia } from './lib/cacheLocal.js';

/* Service worker: guarda os arquivos do app para ele abrir no campo,
   sem sinal. Só no build publicado — no dev ele serviria arquivo velho
   e atrapalharia o recarregar do Vite. */
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

/* HashRouter. A Netlify sabe reescrever rotas, então dava para trocar por
   BrowserRouter e ter URL limpa — mas o link de matrícula que os pais já
   receberam é `#/matricula/CODIGO`, e trocar agora quebraria todos eles. */
createRoot(document.getElementById('root')).render(
  <StrictMode>
    <PersistQueryClientProvider client={clienteConsultas} persistOptions={opcoesDePersistencia}>
      <HashRouter>
        <ProvedorSessao>
          <ToastProvider>
            <App />
          </ToastProvider>
        </ProvedorSessao>
      </HashRouter>
    </PersistQueryClientProvider>
  </StrictMode>
);
