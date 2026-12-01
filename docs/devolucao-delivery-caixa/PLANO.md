# Devolução pelo pedido + entrega do Delivery no Caixa — PLANO (arquiteto, 30/11/2026)

Porte GRANDE. Regras: docs/regras/{nfe-devolucao,pix-cartao,backend,telas,api-ia,novidades-e-manual}.md.
Pedido do dono (palavra por palavra): `.claude/diario/2026-11-30-devolucao-pedidos-delivery-caixa.md`.
ATENÇÃO: o repo principal tem alterações não commitadas de outro trabalho — trabalhar em worktree.

## Mapa do código (a partir de backend/)
- services/devolucaoService.js: `_criar` :149; trava de status :161; 2ª devolução :164; parcial :318; cancela Asaas por parcela :404; `reverter` :434.
- routes/devolucaoRoutes.js: `aplicarDevolucaoLocalApp` :15; POST /especial :297; /conta-azul :316; auto-processamento :350. Chave `Pode_Fazer_Devolucao`.
- services/focusNfeEmissaoService.js `emitirDevolucao` ~:1196 (não mexer nas travas). routes/notasFiscaisRoutes.js :36, :315.
- services/deliveryService.js `moverEtapa` :328 (só muda delivery_status :368). Permissão: tabela DeliveryPermissao.
- routes/entregas.js POST /:id/concluir :568 (reaproveitar validações); PATCH /:id/editar :890; DELETE /:id/estorno :1148.
- routes/caixa.js por `embarque.responsavelId`: resumo :454; fechar :1341; reabrir-pendentes :1654; buscarDevolucoesEsperadas :1744; vendedores-do-dia :2389; relatorio :2464; /quitar-ca :2915.
- services/caixaConferenciaService.js: calcularValorAPrestar :86; resumoDoDia :733; bloqueioPorCaixaFechado :448.
- routes/embarques.js: bloqueadosParaEmbarque :347; criar/adicionar gravam PENDENTE :419/:469.
- controllers/pedidoController.js: reverterEspecial :867; converterEspecial :976; reverterBonificacao :1196; cancelar :1759; msg DANFE :2024. services/pedidoService.js cancelar :1187.
- Front: pages/Pedidos/ModalDevolucao.jsx (só aberto por CaixaDiarioPage :1819); ListaPedidos.jsx ações ~:1715, modal ~:1930; Delivery/DeliveryKanban.jsx confirmarMover ~:225, JanelaMoverEtapa.jsx; Motorista/Entregas/CheckoutEntregaModal.jsx, PixAsaasModal.jsx.

## Defeitos atuais a corrigir junto
1. Pedido antigo (idVendaContaAzul, não boleto): `_criar` ajusta parcela e a rota :350 aplica desconto de novo. (Backup 30/11: nenhum cliente prejudicado — #2506 e #2601 têm pago+desconto = valor.)
2. Devolução parcial com parcelas PAGAS não registra crédito (:318 ignora PAGO).
3. QR PIX de entrega (cobrança sem parcela) não é cancelado nem entra no crédito (`cancelarCobrancasDoPedido`).
4. `reverter` grava conta PARCIAL mesmo com tudo pago (:486).
5. Trava de 2ª devolução fora da transação.
6. valorFrete não entra em conta a receber nem NF (34 pedidos no histórico, nenhum desde 01/11) — não perguntar agora; só mostrar separado se houver.
7. bloqueadosParaEmbarque não olha statusEntrega: entregue no balcão poderia ir para carga e voltar a PENDENTE.

## Comportamento por forma (confirmado)
Dinheiro: soma no valor a prestar (se condição debitaCaixa), pede Baixa, quita na baixa/Caixinha. PIX Asaas QR: não soma, pede Baixa, conta Asaas. PIX/boleto Asaas do financeiro já pago: sem linha, automático. Pix comum/cartão: soma conforme debitaCaixa, só quita na Conciliação, não trava após baixa. Boleto: conforme debitaCaixa, não pede baixa, Asaas/Conciliação. Responsável vendedor/escritório: título aberto. Se nome da forma não existir em TabelaPreco, debitaCaixa cai na condição do pedido (testar). Especial pago em Pix vira pedido normal (repetir no Delivery).

## Fase 0 (junto da 1)
- Msg DANFE (statusCode 400 mantido): especial "Pedido especial não tem nota fiscal."; PROCESSANDO "em processamento na SEFAZ"; ERRO "nota rejeitada: motivo"; senão "Este pedido ainda não tem nota fiscal emitida."
- Defeito 1: com CA_SOMENTE_LEITURA, se `_criar` já ajustou, só marcar processadoCA/concluido (rota :350 e /:id/processar-ca).

## Fase 1 — botão Devolver em Pedidos
- `avaliarElegibilidade(pedido,user)` → {pode, motivo, somenteTotal, avisos}. Bloqueia: cancelado, EXCLUIDO, situacaoCA != FATURADO, devolucaoFinalizada, carga com PENDENTE (P1). Não entregue (nem statusEntrega ENTREGUE/PARCIAL nem delivery ENTREGUE): somenteTotal, servidor monta itens linha a linha e recusa parcial. DEVOLVIDO: total. Caminho novo bloqueia recebimento sem baixa no Caixa / aguardandoConciliacao. Fluxo do Caixa atual não muda.
- Especial nunca emite NF; BN# só com NF autorizada; sem chave de nota: aviso.
- GET /api/devolucoes/elegibilidade/:pedidoId. Permissão nova `Pode_Devolver_Pelo_Pedido` junto com Pode_Fazer_Devolucao (P2); sem pedidos.clientes='todos', só os próprios. PermissoesModal + BOOL_INDEX, danger, noBulk, default false.
- updateMany condicional na transação; corrigir defeitos 2-5; crédito inclui Asaas RECEBIDA sem parcela sem duplicar.
- Antes da entrega não mudar statusEntrega; bloquear por devolucaoFinalizada: cancelar, excluir, reverterEspecial, reverterBonificacao, conversões de especial, emitirVenda. iaPedidoService :191/:269 emAberto falso (não renomear; curl; doc).
- Kit Festa devolução total pré-entrega: KitFestaPedido CANCELADO (libera horário) + sincronizarKitFesta; reverter → CONVERTIDO; sem crédito de indicação.
- flexService: excluir devolução total pré-entrega. bloqueadosParaEmbarque recusa sem carga com statusEntrega != PENDENTE.
- Caixa: devolução pelo botão não altera valor a prestar nem gera falta; se entregue, só selo DEV. + DANFE.
- Manter emissão automática, botão de reemissão e regra isCA/nfBonif. Avisar que reverter não recria boleto/PIX.

## Fase 2 — Delivery Entregue entra no caixa de quem marcou
- Schema: `PedidoEntregaDireta` (id, pedidoId, usuarioId, usuarioNome, origem DELIVERY|ACERTO, entregueEm, lancadoPorId?, desfeitaEm?, desfeitaPorId?, desfeitaPorNome?, motivoDesfazer?, createdAt; @@index pedidoId; @@index usuarioId+desfeitaEm; @@map pedido_entregas_diretas) + relação em Pedido.
- Helper `whereEntregasDoCaixa`: OR [embarque.responsavelId, {embarqueId null, entregasDiretas some usuário + desfeitaEm null}] em resumo, fechar, reabrir-pendentes, relatorio, calcularValorAPrestar; resumoDoDia/vendedores-do-dia incluem. NÃO em buscarDevolucoesEsperadas, pendentes, roteirização, dashboard entregador.
- Extrair validações de pagamento de entregas.js para service sem mudar comportamento.
- GET /api/delivery/pedidos/:id/recebimento (total, pago, saldo, formas, bloqueios; PIX Asaas recebido sem parcela = linha travada). PATCH etapa aceita `recebimento`; sem carga+PENDENTE→ENTREGUE exige, senão 409 "Atualize o app". Transação com updateMany condicional. dataEntrega no máximo `<hoje SP>T23:59:59Z`. Caixa fechado com valor a receber: recusar. Em carga: só move o quadro.
- Desfazer: quem marcou ou Pode_Editar_Caixa; caixa ABERTO e sem baixa viva; apaga pagamentos e CaixaEntregaConferida, PENDENTE, limpa dataEntrega e baixaCaRealizada, desfeitaEm, auditLog. Estorno de entregas usa a mesma função e volta card para SAINDO. entregas.js :588 guard; rótulo sem carga em AuditoriaEntregas :351.
- Front: janela de recebimento após JanelaMoverEtapa (componente novo + PixAsaasModal; QR só checkPodeCobrar; trava duplo clique). Selo "Delivery/Balcão" no Caixa e RelatorioCaixaPrint.

## Fase 3 — acerto das antigas (uma a uma)
POST /api/delivery/pedidos/:id/lancar-no-caixa (admin ou Pode_Editar_Caixa): etapa ENTREGUE, sem carga, PENDENTE; escolhe quem recebeu; caixa aberto; já pago só marca entregue; funciona após devolução parcial. Botão no card e detalhe de Pedidos. Sem lote.

## Não fazer
Carga fictícia; mexer nas travas de emitirDevolucao; quitar Pix comum/cartão; gerar falta de motorista; DEVOLVIDO em não entregue; baixar título ao marcar entregue; backfill; remover campo; renomear campo ia-consulta; WhatsApp novo.

## QA
Computador e 375px: botão por situação/permissão (perfil sem chave, 403 na API); não entregue recusa parcial; NF no clique; falha da NF mantém devolução; especial/BN#; Kit Festa; cancelar bloqueado depois; estoque uma vez; crédito em pedido pago. Delivery: cada forma, pré-pago, especial, bonificação, duplo clique, após 21h, sábado, caixa fechado, desfazer, fechar dia só com Pix aguardando, motorista idêntico, PWA antigo.
Produção: testar após deploy. Novidade + novidades.json + manuais pedidos/delivery/caixa.

## Perguntas ao dono (status: ABERTAS em 30/11)
P1 já entregue pelo motorista pode devolver pelo botão? (rec. sim)
P2 quem usa o botão? (rec. escritório/gerência)
P4 quem recebe dinheiro precisa de acesso ao Caixa? (rec. sim)
Padrões adotados salvo objeção: P5 caixa fechado bloqueia; P6 antigas: escolher quem recebeu, caixa aberto de hoje; P7 já pago não exige conferência; P8 crédito = aviso + acerto manual; P9 retirada fora do quadro: depois.

## Telas para preview
a) botão Devolver no cartão e detalhe; b) janela de devolução só total (travada) e parcial, com avisos nota/crédito/bloqueio; c) "Como o cliente pagou" no Delivery (já pago, QR, caixa fechado, taxa se houver); d) desfazer entrega; e) "Lançar no caixa"; f) Caixa com selo Delivery/Balcão.
