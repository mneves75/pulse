> [!WARNING]
> **Versão beta.** Use com dados de demonstração e não cadastre pacientes reais até as validações terminarem.

<div align="center">

<img src=".github/readme/pulsinho.png" width="112" alt="Pulsinho, o mascote do Pulso" />

# Pulso Odonto

**Sistema para clínica odontológica: odontopediatria, ortodontia e clínica geral. Roda no seu PC ou VPS.**

Agenda com sinal no Pix, recepção com caixa, prontuário odontológico com odontograma e arcada em 3D, planos de tratamento, contratos de ortodontia, WhatsApp com IA, financeiro, CRM e o site da clínica no mesmo lugar.

[![Licença MIT](https://img.shields.io/badge/licen%C3%A7a-MIT-22c55e?style=flat-square)](./LICENSE)
[![Node 26+](https://img.shields.io/badge/node-26%2B-3b82f6?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![React 19](https://img.shields.io/badge/react-19-4f46e5?style=flat-square&logo=react&logoColor=white)](https://react.dev)

</div>

Baseado no Pulso, de Matheus Mongarde, licença MIT.

## Instalação rápida

**Mac ou Linux:**

```bash
git clone <endereço-deste-repositório> pulso
cd pulso
./instalar.sh
npm start
```

**Windows (PowerShell):**

```powershell
git clone <endereço-deste-repositório> pulso
cd pulso
powershell -ExecutionPolicy Bypass -File instalar.ps1
npm start
```

Abra <http://127.0.0.1:4320/admin> e crie a conta de quem manda na clínica. Precisa do Node.js 26 ou mais novo. Prefere Docker? Veja [Docker e Dokploy](#docker-e-dokploy).

Quer só dar uma olhada antes? Rode `npm run demo` no lugar de `npm start`, abra <http://127.0.0.1:4320/admin?demo> e entre na **Clínica Sorriso Demo**: quatro dentistas (clínico geral, ortodontia, odontopediatria e endodontia), crianças com responsável, agenda de hoje e da semana, odontogramas, planos de tratamento e um contrato de ortodontia com parcelas mensais. Todos os dados são fictícios. A demonstração fica desligada no `npm start` e não tem senha fixa: cada instalação gera a sua e mostra no terminal. Também dá para ver como cada pessoa da equipe enxerga o sistema: `?demo=recepcao`, `?demo=enfermagem` (auxiliar ASB/TSB) ou `?demo=dentista`.

## Sobre

Junta o site que agenda sozinho, a recepção, o consultório odontológico e a gestão numa aplicação local, com dados em SQLite na sua máquina.

> Cada pessoa da equipe vê só o que é dela: a recepção cuida de fila, agenda, conversas e caixa e **nunca vê prontuário**; a auxiliar (ASB/TSB) acompanha a fila e apoia o dentista; o dentista abre o prontuário e o odontograma; a gestão vê tudo.

## O que o sistema reúne

- **Site da clínica e agendamento:** página pronta com fotos, serviços e horários livres. O paciente marca sozinho e paga o sinal no Pix; horário ocupado é recusado.
- **Agenda Blindada:** dia e semana, encaixes, bloqueios, confirmação e reagendamento pelo link do paciente.
- **Recepção e caixa:** fila do dia, chegada, Pix com QR e copia e cola gerado na hora, dinheiro com troco, cartão, e o caixa de hoje separado por forma de pagamento.
- **Fila e TV:** chamada na TV da recepção com voz em português e sala de espera ao vivo. A TV abre com um código secreto no link: clique em **TV** no painel e use esse endereço no aparelho.
- **Prontuário odontológico:** evolução com CID-10 odontológico (K00–K14, S02.5 e S03.2), odontograma por dente e face com arcada 3D, problemas do paciente, exames, anexos, receitas e impressão A4.
- **Planos de tratamento:** os dentes marcados no odontograma viram plano com preço, que o paciente aprova pelo link.
- **Contratos:** ortodontia e outros tratamentos com parcelas mensais, convênios e empresas.
- **Conversas no WhatsApp:** todas as conversas da clínica num lugar, setores, e uma IA que responde e passa para a equipe em assunto de saúde.
- **CRM e recuperação:** funil Kanban, planos parados, faltas e retornos vencidos com mensagem pronta.
- **Financeiro:** quanto entrou, quanto sobrou, repasse por dentista, recibo A4 e cobrança Pix.
- **Relatórios:** atendimentos, faltas e receita do mês.
- **API e webhooks:** chaves de API v1 e webhooks assinados para n8n e afins, em **Configurações → API e webhooks**.

## Recepção e caixa

A recepcionista recebe direto na fila do dia, em **Atendimentos**. Todo paciente com valor em aberto tem o botão **Receber**, já com o que falta pagar (preço menos o sinal do site).

| Forma | Como funciona |
| --- | --- |
| **Pix** | O Pulso gera o QR e o copia e cola na hora, com a chave Pix da clínica e o valor certo. O paciente paga, cai direto na conta da clínica, e a recepção confirma em **Pix caiu, confirmar**. Se ele pagar a chave sem o QR, é só escolher Pix e confirmar. |
| **Dinheiro** | Informe quanto o paciente entregou e o Pulso mostra o troco. |
| **Débito ou crédito** | Passou na maquininha, confirma. |

Ao lado da fila fica o **Caixa de hoje**: o total do dia e quanto entrou em dinheiro, Pix, débito e crédito. Relatórios, despesas e repasse ficam com a gestão.

A chave Pix da clínica é cadastrada pela gestão em **Estúdio do Site**. Sem ela, o botão de gerar QR avisa o que falta.

## Tecnologias

- **Interface:** React 19, TypeScript 7, Vite 8, `@ui-sdk/react`, `three.js` (arcada 3D sob demanda) e `lucide-react`.
- **Servidor:** Node.js 26 LTS, Express 5 e módulos ES com compressão Brotli/gzip.
- **Persistência:** SQLite local (`node:sqlite`), com as tabelas criadas e atualizadas pelo próprio servidor.
- **Integrações:** Pix EMVCo com QR, WhatsApp, provedores de IA com chave própria, webhooks e API v1.

## Requisitos

- Node.js 26 (LTS) ou superior.
- npm (vem junto com o Node).
- Para WhatsApp, IA e outras integrações, as contas e chaves de cada serviço, configuradas dentro do Pulso.

## Instalação e execução

Com o instalador (instala as dependências e gera a interface):

```bash
./instalar.sh        # no Windows: powershell -ExecutionPolicy Bypass -File instalar.ps1
npm start
```

Ou na mão:

```bash
npm ci
npm run build
npm start
```

Abra <http://127.0.0.1:4320>. O site da clínica fica na raiz e o painel em `/admin`.

### Docker e Dokploy

O repositório tem um `Dockerfile`.

```bash
docker build -t pulso .
docker run -d --name pulso --restart unless-stopped -p 4320:4320 -v pulso-data:/app/data pulso
```

Abra <http://127.0.0.1:4320/admin>. Para parar e iniciar de novo: `docker stop pulso` e `docker start pulso`. Os dados continuam no volume `pulso-data`.

**No Dokploy:** crie um serviço do tipo **Application** apontando para este repositório. O Dokploy acha o `Dockerfile` sozinho. Coloque a porta do container `4320`, ligue um domínio com HTTPS pelo proxy da plataforma e adicione um volume persistente com destino **`/app/data`**.

- **`/app/data` é obrigatório:** é ali que ficam o banco, a chave de criptografia, a sessão do WhatsApp, fotos, exames e anexos. Sem o volume, tudo some a cada deploy.
- **Crie sua conta logo depois do deploy.** Em produção, a primeira conta pede o **código de instalação** que aparece no log do servidor ao iniciar (ou o valor de `PULSO_SETUP_TOKEN`).
- Faça backup de `/app/data` antes de atualizar. Para atualizar, faça o redeploy mantendo o mesmo volume.

### Num servidor (VPS), use um domínio com HTTPS

Coloque um proxy com HTTPS na frente: o do Dokploy ou Coolify, Caddy (`seu-dominio { reverse_proxy 127.0.0.1:4320 }`) ou Nginx com Let's Encrypt. Se o proxy estiver em outra máquina, informe-o em `PULSO_TRUST_PROXY`. Com `NODE_ENV=production` o Pulso desliga a demonstração, fecha o CORS e passa a pedir o código de instalação.

| Variável | Para quê |
| --- | --- |
| `PORT` / `HOST` | Porta (padrão `4320`) e endereço (padrão `127.0.0.1`; no Docker, `0.0.0.0`). |
| `NODE_ENV=production` | Modo produção: sem demo, CORS fechado e código de instalação. |
| `PULSO_SETUP_TOKEN` | Código de instalação fixo (senão um aleatório sai no log). |
| `PULSO_PUBLIC_URL` | Endereço da clínica na internet (ex.: `https://pulso.suaclinica.com.br`). É ele que vai nos links de confirmação, triagem e Pix. Sem ela, o Pulso usa o endereço por onde a equipe entrou no painel. |
| `PULSO_TRUST_PROXY` | Proxy reverso confiável (ex.: `1`, `loopback`, `10.0.0.0/8`). |
| `PULSO_DEMO=1` | Liga a clínica de demonstração (vem desligada). Não use num servidor aberto. |
| `PULSO_PUBLIC_RATE_MAX` | Quantas gravações pelo site cada IP faz a cada 15 min (padrão `20`). |
| `PULSO_PUBLIC_LINK_DAYS` | Dias depois da consulta em que os links de confirmação e triagem ainda abrem (padrão `7`). |
| `PULSO_PUBLIC_CLINIC_LIST=1` | Mostra a lista pública de clínicas da instalação (vem fechada). |

### Desenvolvimento

Em um terminal, o servidor:

```bash
npm start
```

Em outro, o Vite:

```bash
npm run dev
```

## Primeiro acesso

Na primeira vez que abre o painel, o Pulso pede a conta de quem manda na clínica e depois guia o primeiro acesso, passo a passo:

1. **Clínica:** nome, especialidade, WhatsApp e endereço.
2. **Horário:** dias e horas de atendimento.
3. **Equipe:** se você também atende e quais dentistas atendem, com a especialidade do CFO e o número no CRO.
4. **Serviços:** o que a clínica oferece e quanto custa.
5. **Pagamento:** chave Pix e se cobra sinal no agendamento.

Dá para pular e voltar depois. Recepção, auxiliares e dentistas entram com o acesso que a gestão der para cada um.

### Esqueceu a senha?

No computador ou servidor onde o Pulso roda, na pasta do projeto:

```bash
node scripts/usuario.mjs --email voce@clinica.com --senha 'SenhaNovaForte!2026'
```

No Docker: `docker exec -it pulso node scripts/usuario.mjs --email voce@clinica.com --senha '...'`.

## Comandos disponíveis

| Comando | Uso |
| --- | --- |
| `npm run dev` | Inicia a interface Vite para desenvolvimento. |
| `npm run build` | Gera a interface de produção em `dist/` e pré-comprime assets (`.br`/`.gz`). |
| `npm run typecheck` | Verifica os tipos TypeScript sem emitir arquivos. |
| `npm start` | Inicia o servidor Express e serve a aplicação. |
| `npm test` | Roda a suíte paralela (`node --test`): Pix, agenda, estados, segurança e propriedades. |
| `npm run spec` | Verifica os modelos formais TLA+ (`Agenda`, `Pagamento`, `Contratos`) com `everystate`. |
| `npm run test:e2e` | Executa os fluxos ponta a ponta no Chrome real (Playwright). |

## Estrutura do projeto

```text
server/                         API, SQLite, máquinas de estado (estados.mjs) e integrações
server/fila.mjs                 Fila do dia, recepção, caixa, exames e tarefas
server/pix.mjs                  Pix EMVCo (payload, CRC16 e QR)
server/especialidades-odonto.mjs  Especialidades reconhecidas pelo CFO
server/whatsapp.mjs             WhatsApp e conversas
server/ai.mjs                   IA das conversas e do consultório
src/                            Aplicação React 19 e telas (tokens OKLCH em src/styles/)
src/lib/cid10-odonto.mjs        CID-10 odontológico (fonte: DATASUS)
public/anatomia/                Modelo 3D da arcada
spec/                           Modelos TLA+ (everystate)
tests/                          Suíte unitária paralela (unit/) e E2E (e2e/)
scripts/                        Pré-compressão, medidor de performance e utilitário de usuário
data/                           Banco local, chaves e arquivos (nunca vai para o git)
```

## Dados e segurança

- O banco e os arquivos da clínica ficam em `data/`. Faça backup dessa pasta antes de atualizar ou migrar.
- **Não publique nem inclua `data/`, bancos SQLite, chaves, tokens ou sessões do WhatsApp em commits, pacotes ou prints.** Perder a chave local impede ler os segredos que já estavam cifrados.
- A recepção nunca recebe dado clínico: o servidor corta o prontuário antes de responder, não só a tela.
- Senhas com scrypt, sessão HttpOnly, proteção contra força bruta e CSRF, CORS fechado, webhooks que não alcançam a rede interna e chaves de API limitadas.
- O banco **não é criptografado inteiro** (só senhas, chaves e tokens são). Use disco criptografado no servidor (FileVault, BitLocker, LUKS ou o volume criptografado do seu provedor) e backup criptografado.

## LGPD, termos e privacidade

Dados de saúde são **dados sensíveis** pela LGPD. A clínica que instala o Pulso é a controladora deles. O que o Pulso já faz por ela:

- **Aviso de privacidade pronto** para o paciente, em [`/privacidade.html`](./POLITICA-DE-PRIVACIDADE.md), com link no agendamento, na triagem e no login. Troque os campos entre colchetes pelos dados da sua clínica.
- **[Termos de uso](./TERMOS-DE-USO.md)** do software, em `/termos-de-uso.html`.
- **Cópia dos dados (art. 18):** na ficha do paciente, a gestão clica em **Baixar dados** e recebe um arquivo com cadastro, consultas, prontuário, exames, pagamentos e conversas.
- **Saída do cadastro:** **Remover** na ficha. Quem já foi atendido é **arquivado** (some das listas e do CRM, e o prontuário fica guardado 20 anos, como manda a Lei 13.787/2018). Quem nunca foi atendido é apagado de verdade.
- **Consentimento sem caixa marcada:** na triagem o paciente marca sozinho que leu o aviso.
- **Registro de acessos:** login, exportação, remoção e mudanças sensíveis ficam no registro de auditoria, encadeado para mostrar se alguém mexeu.
- **Cada um vê o seu:** recepção sem prontuário, TV só com primeiro nome e inicial, link de triagem secreto.

## Créditos

- Baseado no [Pulso](https://github.com/matheusmongarde/pulse), de Matheus Mongarde, licença MIT (veja [`LICENSE`](./LICENSE)).
- Mascote feito com o [Open Bot Avatar](https://github.com/DominikScholz/open-bot-avatar) (MIT).
- Arcada em 3D: veja `public/anatomia/CREDITOS.md`.
- CID-10: dados públicos do DATASUS. Especialidades: Conselho Federal de Odontologia.
