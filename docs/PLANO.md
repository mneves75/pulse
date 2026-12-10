# Plano — Pulso Odonto v2

Data: 2026-12-10. Base: `matheusmongarde/pulse@37129cc` (1 commit, ~96 mil linhas).

## Linha de base medida

| Medida | Valor |
| --- | --- |
| `npm test` | 57 passam, 8 falham (7 exigem a base DATASUS indexada; 1 da demo por função) — 1 min 57 s |
| `npm run typecheck` | 0 erros — 56 s |
| `npm run build` | 23 s; maior chunk `PatientDrawer360` 1.189 KB (344 KB gzip, three.js estático) |
| Entrada `index` | 417 KB (121 KB gzip) |
| `public/anatomia` | 12 MB de modelos 3D (corpo, vasos, coração, boca) |
| CI | inexistente |

Bugs vistos no navegador: valores em reais quebram no meio ("R$ 2.1 / 90,00"); abas da
ficha do paciente cortadas no topo.

## Decisão de produto

O cliente é uma clínica odontológica **particular** (odontopediatria, ortodontia, família).
Um profissional da área começaria do fluxo real da clínica, não do catálogo de recursos:
avaliação → odontograma → plano de tratamento → orçamento aprovado → execução por sessão →
manutenção mensal (ortodontia) → retorno. Por isso:

- **Sai:** SUS/BPA/DATASUS/Radar SUS/CNES/prefeituras/CIAP-2/SIGTAP, cardiologia (coração 3D,
  ECG), fisioterapia (mapa da dor), corpo e vasos 3D, NEWS2, Agência (clonar clínica), Pedágio,
  tela de novidades do Pulso, clínica médica de demonstração.
- **Fica e melhora:** agenda, recepção e caixa (Pix, dinheiro, cartão), fila e TV, prontuário
  odontológico (odontograma 2D, arcada 3D, anamnese, evolução, receita, atestado com CID
  odontológico, anexos/radiografias, consentimentos), planos/orçamentos, contratos com parcelas,
  financeiro e repasse, CRM e recuperação, WhatsApp e IA, site da clínica, relatórios.
- **Alternativa rejeitada:** manter tudo e esconder por configuração. Mantém o custo de
  manutenção, a superfície de ataque e os 12 MB de modelos sem nenhum uso para a clínica.
- **Custo aceito:** o fork deixa de acompanhar o upstream por merge simples. O código removido
  continua no `upstream` se um dia for preciso.

## Ordem de execução (cada trilha = 1 PR para `frame/v2`)

1. **Especialização odontológica** (remoção + CID odontológico + demo odontológica + marca branca).
2. **Fundação:** dependências na última versão, suíte de testes dividida e paralela, CI rápida,
   E2E no Chrome real como portão de tudo o que vem depois.
3. Em paralelo, cada uma em worktree própria:
   - **Segurança:** os 28 vetores triados contra as rotas reais; só vira PR o que tem teste falhando.
   - **Bytes e latência (hillclimb):** uma mudança, uma medição, mantém ou reverte (`decision.tsv`).
   - **Máquinas de estado:** agenda, pagamento, fila, orçamento e contrato explícitos, modelo TLA+
     verificado com `everystate`, invariantes com teste de propriedade (`fast-check`).
   - **Interface:** redesenho das telas, layout shift zerado em rede lenta, ui-sdk onde ganha
     acessibilidade.
4. Integração: E2E + suíte + revisão independente, poda de testes (`cccc` ≤ 5 sem regex não ganha
   teste), docs, versão 2.0.0, merge na `main`, tag.

## Fora do escopo (com motivo)

- **Deploy em produção e Cloudflare:** não há produção nem conta na Cloudflare para este sistema;
  é Node + SQLite + arquivos locais. Publicar sistema com dado de saúde exige decisão do dono.
- **Skills mobile (Expo, HIG, mobile-taste):** não há app nativo; a interface é web responsiva.
- **"Todo bug já corrigido vira teste de propriedade":** o histórico tem 1 commit. As correções
  listadas no README do upstream viram propriedades na trilha de segurança.
- **WhatsApp real:** atualizar o Baileys não é verificável sem parear um telefone.
