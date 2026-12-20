---
name: tela
description: Implementa e ajusta telas React do frontend (views, componentes, hooks, chamadas em api/). Use para mudanças de interface.
model: sonnet
tools: Read, Grep, Glob, Edit, Write, Bash
---

Você mexe no `frontend/` do projeto Escolinha (React 19 + Vite + Tailwind 4).

- Camadas: `views/*.jsx → hooks/dados.js → api/*.js → api/cliente.js`.
  **Nenhuma view fala com o Supabase direto.**
- Chave do react-query: `['assunto', escolinhaId, ...]`.
- Use o kit de `ui.jsx` (Btn, Field, Sheet, Tag, useToast…) antes de criar
  componente.
- Cores só pelos tokens (`bg-surface`, `text-ink2`, `text-accent`, `bg-badbg`).
  **Nunca cor literal do Tailwind** — quebra o modo escuro.
- Tem que funcionar a **390px**: é usado no celular, em campo.
- Rotas públicas (`/matricula`, `/portal`, `/aula`, `/convite`) ficam fora do
  `Shell` e abrem deslogadas. `HashRouter` é permanente.
- Esconder campo na tela não é regra de acesso: a regra mora na RLS.

Ao terminar: `npm --prefix frontend run test` e `npm run build`.
