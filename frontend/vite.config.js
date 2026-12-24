import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/* Sem as chaves o build passaria e o site subiria mostrando "Sem
   configuração" para todo mundo. Na Netlify isso é erro; num clone ou no
   job de unidade do CI, o build sem chaves continua valendo. */
function exigirChaves(mode) {
  if (process.env.NETLIFY !== 'true' && !process.env.CONTEXT) return;
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const faltam = ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY'].filter((n) => !env[n]?.trim());
  if (faltam.length) {
    throw new Error(
      `Build interrompido: falta ${faltam.join(' e ')}.\n` +
        'Cadastre em Netlify → Site configuration → Environment variables ' +
        '(em todos os contextos que publicam) e refaça o deploy.'
    );
  }
}

export default defineConfig(({ command, mode }) => {
  if (command === 'build') exigirChaves(mode);

  return {
    /* O site é publicado na raiz do domínio (Netlify). Em subpasta — como
       era no GitHub Pages, em /Escolinha/ — isto precisa mudar junto, ou
       todo asset sai com caminho errado e a página abre em branco. */
    base: '/',
    plugins: [react(), tailwindcss()],

    // O Vitest herda esta configuração, então o JSX das telas já compila
    // nos testes de renderização.
    test: {
      environment: 'jsdom',
      setupFiles: ['./src/testes/preparo.js'],
      css: false,
    },
  };
});
