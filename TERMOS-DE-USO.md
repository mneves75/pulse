# Termos de Uso do Pulso

Última atualização: 5 de dezembro de 2026

O Pulso é um sistema de gestão para clínicas, de código aberto, distribuído sob a [licença MIT](./LICENSE). Ele roda no computador ou no servidor de quem instala. Ao instalar ou usar o Pulso, você concorda com estes termos.

## 1. O que o Pulso é

- Um software que **a clínica** instala e opera. O autor não hospeda a sua instalação, não tem acesso ao seu banco de dados e não recebe dados de pacientes, conversas, prontuários ou chaves.
- É fornecido **"no estado em que se encontra"**, sem garantia de funcionamento contínuo, de resultado comercial ou de adequação a um uso específico (veja a licença MIT).
- **Não é um dispositivo médico** e não substitui o julgamento clínico. Sugestões de CID-10, alertas e respostas de IA são apoio; a decisão é sempre do cirurgião-dentista.

## 2. Quem responde pelo quê

A clínica que instala e opera o Pulso é responsável por:

- **Dados dos pacientes.** Pela LGPD (Lei 13.709/2018) a clínica é a *controladora* dos dados que guarda no Pulso. Dados de saúde são **dados sensíveis** (art. 11). Cabe à clínica ter base legal para tratá-los, informar os pacientes (o Pulso traz um [aviso de privacidade](./POLITICA-DE-PRIVACIDADE.md) pronto para adaptar), atender pedidos de acesso, correção e exclusão, e protegê-los.
- **Prontuário.** Pela Lei 13.787/2018 e pelas normas do CFM, o prontuário é guardado por no mínimo 20 anos. Por isso o Pulso **arquiva** (e não apaga) a ficha de quem já foi atendido quando o paciente pede para sair.
- **Sigilo profissional.** Defina bem quem da equipe vê o quê. O Pulso separa recepção, enfermagem, profissional e gestão; a recepção não vê prontuário.
- **Segurança da instalação.** Senha forte, HTTPS, servidor atualizado, backup e disco criptografado. A pasta `data/` guarda o banco, a chave de criptografia, a sessão do WhatsApp, exames e anexos: **não a publique e não a deixe sem backup**.
- **Credenciais de terceiros.** Chaves de IA, Meta, WhatsApp, Pix e outras são suas e ficam sob a sua guarda.

## 3. WhatsApp

- **Conexão por QR Code (Baileys, WAHA, Evolution) não é oficial.** Imita o WhatsApp Web e não tem aval da Meta. O número pode ser **restringido ou banido**, principalmente com disparo em massa ou mensagens para quem não pediu.
- **API oficial (WhatsApp Cloud API).** Ao usá-la, você se sujeita aos [Termos do WhatsApp Business](https://www.whatsapp.com/legal/business-terms) e à [Política do WhatsApp Business](https://business.whatsapp.com/policy).
- Não mande diagnóstico, resultado de exame ou dado clínico detalhado por WhatsApp sem o paciente concordar com esse canal.

## 4. Inteligência artificial (chave própria)

- O Pulso usa a **chave da própria clínica** no provedor de IA escolhido (Claude, Gemini, OpenAI, Ollama local e outros).
- Com a IA ligada, o texto necessário para gerar a resposta é **enviado ao provedor**, sob os termos e a política de privacidade dele. Para não enviar dados de pacientes a terceiros, use um modelo local (Ollama) ou deixe a IA desligada.
- A IA pode errar. Ela não faz diagnóstico nem prescrição; em assunto de saúde ela passa a conversa para a equipe.

## 5. Pagamentos e Pix

O Pulso gera cobranças Pix com a chave que a clínica informar. Ele **não** processa, intermedeia nem guarda dinheiro. Confira sempre no extrato do banco.

## 6. Tabelas públicas

O CID-10 odontológico vem da base pública do DATASUS e a lista de especialidades, do Conselho Federal de Odontologia. Códigos podem mudar; confira na fonte oficial.

## 7. Uso proibido

Não use o Pulso para:

- vender, ceder ou usar dados de pacientes para propaganda sem base legal;
- spam ou mensagens para quem não pediu;
- golpe, falsa identidade ou cobrança indevida;
- exercício ilegal de profissão de saúde;
- qualquer atividade que viole a lei brasileira, o código de ética da sua profissão ou os termos das plataformas integradas.

## 8. Limitação de responsabilidade

Na extensão permitida pela lei, o autor e os contribuidores **não respondem** por perda de dados, vazamento causado por instalação mal protegida, decisões clínicas, bloqueio de números, multas, lucros cessantes, custos de API ou qualquer dano decorrente do uso ou da impossibilidade de uso do Pulso.

## 9. Mudanças

Estes termos podem ser atualizados junto com o projeto. A versão em vigor é a deste arquivo no repositório.

## 10. Contato

Dúvidas: [@mongarde_ no X](https://x.com/mongarde_).

---

*Este texto é um modelo para projetos de código aberto e não substitui orientação jurídica. Se a sua clínica vai operar o Pulso com dados reais de pacientes, consulte um advogado de proteção de dados.*
