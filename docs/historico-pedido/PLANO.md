# Histórico único do pedido — plano do arquiteto (01/12/2026), resumo do gerente de projeto

Pedido do dono: "tudo o que acontece com um pedido deve ficar no histórico dele inclusive quem fez [e onde/como]"; serve também à automação (Luke).
Começar SEMPRE de origin/main (commits 045e4288 e 597ee83f mexem nos mesmos arquivos).

## Hoje
- Duas linhas do tempo duplicadas: `frontend/src/pages/Pedidos/ListaPedidos.jsx` (~2294-2345, inline) e `Atendimentos/linhaDoTempoPedido.js` (`montarLinhaDoTempo`, usada por ModalPedidoConsulta ← PainelAtendimentos, MapaExpedicao). Só `eventosCobrancaPix` é compartilhada.
- Dados já existentes e não mostrados: CobrancaRota (cobradoPor/baixadoPor), PagamentoParcela (origem, registradoPor, caixaDiarioId, estorno, desconto), CobrancaAsaas (boleto gerado/cancelado), cancelamento do pedido, separação, BotWhatsappEnvio (por referencia), atendimentos (na lista de Pedidos).
- Não gravado hoje: edição do pedido; quem aprovou; quem emitiu NF; quem imprimiu; quem concluiu/estornou entrega; autor e frase do cancelamento AUTOMÁTICO de boleto/PIX (`asaasService.cancelarCobrancasDaParcela` descarta o motivo; 8 chamadores); cobrança de rota desfeita/removida (apaga a linha); troca de carga com pedidoId; motivo do estorno; exclusão do pedido (delete físico).
- Defeitos: rótulo "Baixa dada no Caixa" usado para toda baixa do razão; para origem ASAAS o registradoPor é quem gerou o QR (não usar como autor); lista de Pedidos rotula `enviadoEm` como "Faturado".

## Desenho (híbrido)
- Derivar do que existe + tabela nova `pedido_eventos` (sem FK em pedidoId, com `chave` de idempotência) só para o que hoje se perde. Helper `registrarEventoPedido()` best-effort, fora de transação.
- Endpoint único `GET /api/pedidos/:id/historico` (`pedidoHistoricoService.montar(pedidoId, perms)`), ordenação no servidor. `GET /api/pedidos/:id` NÃO muda.
- Evento: `{ id, codigo, categoria, quando, precisao, titulo, detalhe, quem:{tipo,id,nome}, onde:{codigo,rotulo}, valor, vinculos, origemDado: REGISTRADO|DERIVADO|DEDUZIDO, tom, acao }` + `avisos`, `lacunas`, `permissoes`.
- Regras de rótulo: autor por `origem`; ASAAS/SYNC_CA = automático; "Caixa" só para CAIXA_ROTA/CAIXA_BAIXA_CA; sem autor gravado = "autor não registrado"; cancelamento antigo de boleto só deduzido se houver exatamente 1 baixa da parcela na janela (~10 min) antes, marcado DEDUZIDO.
- Permissões filtradas no servidor: GERAL (fatos) x FINANCEIRO (`ehFinanceiro` de utils/permissoesPix: autores de baixa, desconto, causa do cancelamento).
- IA de atendimento (`/api/ia-consulta/v1`) não é tocada. Luke: alias `/api/agente/v1/pedidos/:id/historico` na Fase 4.

## Fases
1. Cadeia financeira nas duas telas (média-grande): coluna aditiva `CobrancaAsaas.canceladoDetalhe`; cancelamento grava autor+frase (parâmetro opcional `{usuario}`); serviço + rota (categoria FINANCEIRO); hook `usePedidoHistorico` + componente único `LinhaDoTempoPedido`; manuais + novidade.
2. Todo o resto derivado, uma fonte só; apaga a lógica duplicada do frontend (grande).
3. Gravar o que hoje se perde em `pedido_eventos` (média).
4. Luke (pequena-média). 5. Opcional: reconstruir cargas antigas.

## Aceite Fase 1 (resumo)
Cadeia do #1335 nas duas telas, na ordem: boleto gerado → cobrado na rota por X → baixa no Caixa por Y (caixa do dia) → boleto cancelado (com causa) → parcela quitada. Webhook Asaas sem "por criador do QR"; manual = Contas a Receber; conciliação com rótulo próprio; estorno/desconto/parcial em linhas próprias; não-financeiro não vê autores; mesmas linhas nas duas telas; `GET /api/pedidos/:id` igual; cancelamento continua idempotente; build; 375px.

## Perguntas ao dono (padrão)
1 dedução em pedido antigo: mostrar marcada "deduzido". 2 guardar o "desfazer" de cobrança: sim. 3 quem vê autores financeiros: só financeiro/admin. 4 histórico de pedido excluído: guardar. 5 Ana: não agora. 6 edição: guardar campos que mudaram. 7 amostra: fora.
