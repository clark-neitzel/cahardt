# Histórico do pedido — Fase 1 (cadeia financeira) · contrato para os devs

Branch `feat/historico-pedido` (de origin/main 597ee83f). Leia antes `docs/historico-pedido/PLANO.md` (levantamento do arquiteto) e `docs/regras/{backend,pix-cartao,telas,novidades-e-manual}.md`.

## Decisões do dono (01/12/2026) — mudam o plano do arquiteto
1. **Tudo aberto por enquanto:** quem consegue abrir o pedido vê o histórico INTEIRO, inclusive financeiro (quem cobrou, quem baixou, desconto, causa do cancelamento). Sem filtro GERAL x FINANCEIRO nesta fase. O bloqueio por área fica para depois — por isso **todo evento já nasce com `categoria`**, que é onde esse bloqueio será aplicado.
   - Não afrouxar o acesso à rota: `GET /api/pedidos/:id/historico` usa exatamente os mesmos middlewares/guardas de `GET /api/pedidos/:id` (usuário externo/agente continua onde está hoje).
   - Ações (ver QR, cancelar QR) continuam obedecendo `permissoesPix` — abrir a LEITURA não libera ação.
2. **Organizado, fácil de achar, legível por agente e por gente** (boas práticas obrigatórias, abaixo).
3. **Documentos junto do evento:** cada evento aponta o documento que o prova (boleto, comprovante, nota), para um agente conseguir pegar e mandar. Nesta fase: os que existem no financeiro.
4. O mesmo formato vai servir depois para outras entidades (conta a pagar/fornecedor: achar o pagamento e o comprovante do banco). Por isso o formato é **genérico por entidade**, não amarrado a "pedido".

## Boas práticas (valem para todas as fases)
- **Um evento = um fato.** Nunca editar nem apagar evento; correção é evento novo (estorno, desfeito).
- **Catálogo fechado de códigos** num arquivo só (`backend/config/historicoCatalogo.js`): `codigo` estável em MAIÚSCULAS, `categoria`, rótulo de `onde`, e a função que monta a frase. Código nunca é renomeado; só se acrescenta. O catálogo é a documentação que o agente lê.
- **Dado estruturado primeiro, frase depois:** `titulo`/`detalhe` são GERADOS dos campos estruturados (valor, quem, onde, vínculos). Nada que só exista dentro do texto.
- **Categorias fixas:** `PEDIDO | LOGISTICA | ENTREGA | FINANCEIRO | FISCAL | COMUNICACAO`.
- **Quem / quando / onde sempre presentes**, mesmo que digam "não registrado" (`quem.tipo = DESCONHECIDO`). Nunca inventar autor.
- **Procedência declarada:** `origemDado = REGISTRADO | DERIVADO | DEDUZIDO`.
- **Ids estáveis e vínculos por id** (parcela, cobrança, pagamento, nota) — é o que permite ao agente seguir o fio.
- Datas ISO em UTC + `precisao` (`HORA` | `DIA`). Valores em número (reais, 2 casas).
- Ordenação no servidor; a tela só desenha.

## Contrato — `GET /api/pedidos/:id/historico`
```
{ entidade: { tipo: "PEDIDO", id, numeroExibicao },   // "#1335" | "ZZ#12" | "BN#3"
  geradoEm, versaoFormato: 1,
  resumo: { situacaoFinanceira, valorTotal, valorPago, saldoAberto },   // curto, para o agente
  eventos: [{
    id,                    // estável: "cobrancaRota:<id>:cobrada", "pagamentoParcela:<id>", "cobrancaAsaas:<id>:cancelada"...
    codigo, categoria,
    quando, precisao,
    titulo,                // "Marcos cobrou R$ 410,88 em dinheiro na rota"
    detalhe,               // string|null
    quem:  { tipo: "USUARIO"|"SISTEMA"|"WEBHOOK"|"CLIENTE"|"DESCONHECIDO", id, nome },
    onde:  { codigo: "ROTA"|"CAIXA"|"CONTAS_RECEBER"|"CONCILIACAO"|"ASAAS"|"AUTOMATICO"|"PEDIDOS"|..., rotulo },
    valor,                 // number|null
    vinculos: { parcelaId, numeroParcela, cobrancaRotaId, cobrancaAsaasId, pagamentoParcelaId, caixaDiarioId, caixaData, embarqueId, embarqueNumero },
    documentos: [{ tipo: "BOLETO"|"COMPROVANTE"|"NFE_PDF"|"NFE_XML"|..., rotulo, url }],   // [] se não houver
    origemDado, tom,       // tom: "normal"|"ouro"|"vermelho"|"aviso"
    acao                   // opcional, ex.: { tipo: "VER_QR", cobrancaId } — só se permissoesPix permitir
  }],
  avisos: [{ codigo, texto }],
  lacunas: [{ codigo, texto }]   // o que o sistema não sabe e por quê
}
```
Fase 1 devolve só `categoria: FINANCEIRO`. Códigos mínimos:
`ASAAS_BOLETO_GERADO, ASAAS_PIX_GERADO, ASAAS_COBRANCA_PAGA, ASAAS_COBRANCA_CANCELADA, ASAAS_COBRANCA_ESTORNADA, COBRANCA_ROTA_INCLUIDA_NA_CARGA, COBRANCA_ROTA_REGISTRADA, COBRANCA_ROTA_NAO_COBRADA, PARCELA_BAIXA (com onde = CAIXA | CONTAS_RECEBER | CONCILIACAO | ASAAS | SYNC...), PARCELA_BAIXA_AGUARDANDO_BANCO (confirmado=false), PARCELA_DESCONTO, PARCELA_BAIXA_ESTORNADA, PARCELA_QUITADA`.

Regras de rótulo (do arquiteto, obrigatórias): autor da baixa sai de `origem`; `ASAAS`/`SYNC_CA` = automático (nunca `registradoPor`); "Caixa" só para `CAIXA_ROTA`/`CAIXA_BAIXA_CA`; cancelamento automático antigo só é atribuído a uma baixa se houver exatamente 1 ato de baixa (mesma origem + mesmo autor = um ato) nos ~10 min anteriores (marcar `DEDUZIDO`), senão "o sistema não guardou quem acionou".
Documentos nesta fase: `CobrancaAsaas.boletoUrl` (só enquanto a cobrança está pagável) e comprovante do Asaas quando existir (ver `comprovanteUrl` no schema e `asaasExtratoService`). Nunca devolver `pixPayload`/QR em base64.

## Backend
1. Schema aditivo: `CobrancaAsaas.canceladoDetalhe String? @db.Text` (nada removido).
2. `asaasService.cancelarCobrancasDaParcela` / `cancelarCobrancasDoPedido`: parâmetro opcional `{ usuario }` → grava `canceladoPorId`, `canceladoPorNome`, `canceladoDetalhe` (a frase de motivo que hoje é descartada). `updateMany` guardado por status NÃO muda. Os 8 chamadores continuam funcionando; passam o usuário só os que têm `req.user` (caixa.js, contasReceber.js, conciliação).
3. `backend/config/historicoCatalogo.js` + `backend/services/pedidoHistoricoService.js` + rota em `pedidoRoutes.js` (ANTES de `GET /:id`).
4. `GET /api/pedidos/:id` não muda em nada.
5. Testes em `backend/tests/` (cadeia rota→caixa→boleto cancelado; webhook Asaas; manual; conciliação; estorno; desconto; parcial; Pix aguardando banco; dedutor com 0/1/2 baixas).
6. Manuais `backend/manuais/abas/{pedidos,atendimentos,caixa}.md`; doc do formato em `backend/docs/historico-eventos.md` (para agentes).
7. Bumpar `deployMarker` em `adminExec.js` para `historico-pedido-f1-2026-12-01`.

## Frontend
1. Hook `usePedidoHistorico(id)` + componente único `frontend/src/components/historico/LinhaDoTempoPedido.jsx`: cada linha mostra título, data/hora, **quem**, **onde** (selo), valor, selo da categoria, documentos como links/botões, "deduzido" e "autor não registrado" discretos. Celular 375px sem rolagem lateral.
2. Usar nas DUAS telas: `pages/Pedidos/ListaPedidos.jsx` (bloco "O que aconteceu com este pedido") e `pages/Atendimentos/ModalPedidoConsulta.jsx`. Retirar delas os eventos financeiros locais (baixas, parcela paga, boleto, QR, `baixaCaEm`); os demais eventos locais continuam e são mesclados em ordem (provisório até a Fase 2). Manter `eventosCobrancaPix` exportado e o botão "Ver QR novamente" funcionando.
3. Se a rota do histórico falhar, a tela continua mostrando os eventos locais + aviso discreto com "Tentar novamente" (nunca tela quebrada).
4. Novidade `frontend/public/novidade-historico-pedido.html` + topo de `novidades.json` (dados fictícios).

## Aceite
1. Cadeia (boleto vencido + cobrado na rota em dinheiro + baixa no Caixa) aparece nas duas telas, nesta ordem: boleto gerado → "X cobrou R$ … em dinheiro na rota" → "Y deu a baixa no Caixa (caixa de dd/mm)" → boleto cancelado com a causa → parcela quitada.
2. Cancelamento novo grava autor e frase; antigo aparece deduzido só com 1 ato de baixa na janela (várias linhas da mesma origem e do mesmo autor contam como um ato; autores ou origens diferentes não deduzem).
3. Webhook Asaas = "confirmado pelo banco (automático)"; manual = Contas a Receber; conciliação com rótulo próprio; estorno, desconto e parcial em linhas próprias; Pix informado = "aguardando banco".
4. Mesmo usuário vê as mesmas linhas nas duas telas; usuário não financeiro que abre o pedido vê tudo (decisão do dono); quem não abre o pedido não abre o histórico.
5. `GET /api/pedidos/:id` idêntico ao de antes; impressão, etiqueta, edição, Contas a Receber e Mapa das entregas abrem normalmente.
6. Cancelar boleto continua idempotente; Asaas desligado localmente não dá erro.
7. `npm test`, `npm run build`, 375px.
