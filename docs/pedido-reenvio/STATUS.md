# Status para o portão de entrega (01/12/2026)

Base: origin/main cd11c3f8 (integrada sem commit; conflito só em novidades.json, mantidas as duas entradas).

| Etapa | Veredito | Evidência |
|---|---|---|
| QA 1 (A–J) | APROVADO com 2 ressalvas → rodada 2 | backend/scripts/teste-pedido-reenvio.js |
| Revisão 1 | APROVADO com ressalvas → rodada 2 | |
| Revisão 2 | APROVADO com ressalvas (frete/horário, 401) → rodada 3 | |
| QA 2 | REPROVADO (D1: sair durante envio que falha, sem aviso) → rodada 3. K 12/12 OK | |
| QA 3 (reteste rodada 3 + fumaça) | APROVADO, sem defeito. Script 100 ok/0 falha; build ok | scratchpad .../qa-reenvio-r3/RESULTADO.md |
| Revisão 3 (rodada 3 + integração) | APROVADO | |

## Não corrigido (conhecido)
1. Antigo: aviso laranja de duplicado dentro do formulário chama `handleSalvar(null)` e grava rascunho repetido. Dono foi perguntado ("incluir") e não pediu.
2. Antigo (já existe na origin/main): reserva de estoque às vezes não recalcula na criação (`setTimeout(recalcularPedido)` dentro da transação). Causa provável, não verificada em produção.
3. Antigo: seta de voltar durante o envio apaga o rascunho; cliente recusado deixa itens/observação para o próximo cliente; em 1024x768 o Luke/balão cobre parte de "Fechar pedido".
4. Reconhecimento vale 10 min a partir da gravação do 1º; depois disso, confirmar o aviso grava o 2º. A linha "Um destes pode ser..." pode aparecer além dos 10 min (renovação D3).
5. Texto: com pendência ativa, o balão por item ainda diz "não vai conseguir ENVIAR assim".
6. Salvar perdido e depois Enviar grava 2 (documentado no manual). Recusas com popup após sair da tela seguem sem aviso.

## Não testado
iPhone/iPad reais e PWA instalado; produção (proxy, banco lento, deploy no meio).
