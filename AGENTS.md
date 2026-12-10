# AGENTS.md — Pulso Odonto

Sistema de gestão para clínica odontológica particular, derivado do Pulso
(`matheusmongarde/pulse`, licença MIT). Servidor Node (Express 5, `node:sqlite`),
interface React 19 + Vite. Dados ficam em `data/` (fora do git).

## Regras deste repositório

- **Repositório de cliente com dado de saúde (LGPD, art. 11).** Nunca entra no git:
  paciente real, identidade do cliente (nome da clínica, endereço, telefone), credenciais,
  `data/`. O perfil da clínica é configurado no Primeiro Acesso e fica no banco local.
- **O fork é público** (`mneves75/pulse`). Texto de PR, commit e issue não leva dado de
  cliente nem receita de exploração: falha de segurança vira "correção + teste".
- **Sem usuários reais ainda** (declarado em 2026-12-10, vale até a primeira clínica entrar
  em produção): sem compatibilidade retroativa e sem migração de dados; ao mudar algo, atualize
  todos os chamadores na mesma mudança. Regras de banco, segredo e deploy continuam valendo.
- Remotos: `origin` = `mneves75/pulse` (nosso), `upstream` = `matheusmongarde/pulse` (só
  leitura, push desligado). Todo PR usa `gh pr create --repo mneves75/pulse`; nunca abra PR
  ou issue no upstream.
- Escopo do produto: odontologia particular. SUS/BPA, cardiologia, fisioterapia, corpo 3D,
  NEWS2 e agência foram removidos de propósito (ver `docs/decisoes.md`); não reintroduza.
- Textos da interface em pt-BR. Identificadores, rotas e comandos ficam como estão.

## Comandos

| Comando | O que faz |
| --- | --- |
| `./init.sh` | Instala dependências, gera a interface e roda os checks rápidos |
| `npm run demo` | Servidor com a clínica de demonstração em <http://127.0.0.1:4320/admin?demo> (senha sai no terminal) |
| `npm start` | Servidor sem demonstração |
| `npm run dev` | Vite em <http://127.0.0.1:5178> (rode o servidor junto) |
| `npm run typecheck` | Tipos do front (TypeScript 7) |
| `npm run build` | Build de produção (Vite 8) + pré-compressão `.br`/`.gz` |
| `npm test` | Suíte paralela (`node --test` em `tests/unit/**/*.test.mjs`) |
| `npm run spec` | Verifica os modelos TLA+ em `spec/` com `everystate` |
| `npm run test:e2e` | Clique ponta a ponta no Chrome real (Playwright) |

## Onde mexer

- `server/` regras, rotas, `estados.mjs` (máquinas explícitas) e integrações (`routes-*.mjs` por área, `db.mjs` cria o schema).
- `src/pages` telas, `src/components` peças, `src/styles` CSS consolidado em 6 arquivos (tokens OKLCH em `tokens.css`).
- `tests/unit/` suíte `node:test`, `tests/e2e/` Playwright, `spec/` modelos TLA+.
- Status vivo: `progress.md` (andamento), `tests.json` (estado dos checks) e `CHANGELOG.md`.
