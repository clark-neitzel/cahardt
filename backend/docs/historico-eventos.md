# Histórico de eventos — formato para agentes e telas (v1)

Fonte da verdade do **catálogo de códigos**: `backend/config/historicoCatalogo.js` (esta página é a explicação).
Código de montagem: `backend/services/pedidoHistoricoService.js` (só lê o banco; nunca grava).
O formato é **genérico por entidade**: hoje existe para o `PEDIDO`; conta a pagar/fornecedor virão com o mesmo desenho
(`entidade.tipo` muda, o envelope do evento não).

## Como pedir

```
GET /api/pedidos/:id/historico        (Authorization: Bearer <token>)
```

- Mesmo acesso do `GET /api/pedidos/:id`: quem abre o pedido recebe o histórico **inteiro** (decisão do dono, 01/12/2026 — por enquanto sem filtro por área; o campo `categoria` de cada evento já existe para o bloqueio futuro).
- `200` JSON abaixo · `404 {error}` pedido não existe · `401` sem token · resposta sempre com `Cache-Control: no-store`.
- Hoje o histórico traz **`FINANCEIRO`** (cadeia do dinheiro), **`FISCAL`** (NF-e emitida pelo app, desde 12/2026) e, em **`PEDIDO`**, as informações acrescentadas ao pedido. O restante de `PEDIDO` e as categorias `LOGISTICA, ENTREGA, COMUNICACAO` entram nas próximas fases. O campo `lacunas` avisa isso.

## Formato

```jsonc
{
  "entidade": { "tipo": "PEDIDO", "id": "uuid", "numeroExibicao": "#1335" },   // "#1335" | "ZZ#12" | "BN#3"
  "geradoEm": "2026-12-01T08:53:08.600Z",
  "versaoFormato": 1,
  "resumo": { "situacaoFinanceira": "QUITADO", "valorTotal": 410.88, "valorPago": 410.88, "saldoAberto": 0,
              "situacaoFiscal": "AUTORIZADA", "fiscal": { "numero": 1234, "chave": "<44 dígitos>", "mensagem": null, "status": "AUTORIZADO", "origem": "APP" } },
  "eventos": [ /* em ordem cronológica, já ordenados pelo servidor */ ],
  "avisos":  [ { "codigo": "AGUARDANDO_CONCILIACAO", "texto": "..." } ],   // algo a notar AGORA (avisos fiscais trazem também "tom": "vermelho" | "aviso")
  "lacunas": [ { "codigo": "CANCELAMENTO_SEM_AUTOR", "texto": "..." } ]    // o que o sistema NÃO sabe, e por quê
}
```

`situacaoFinanceira`: `ABERTO | PARCIAL | QUITADO | CANCELADO` (status da conta a receber) ou `SEM_CONTA`
(bonificação/rascunho sem conta a receber — aí os três valores vêm `null`).

### Um evento

```jsonc
{
  "id": "cobrancaAsaas:<uuid>:cancelada",   // estável: não muda entre chamadas
  "codigo": "ASAAS_COBRANCA_CANCELADA",     // do catálogo, MAIÚSCULO, nunca renomeado
  "categoria": "FINANCEIRO",
  "quando": "2026-12-01T08:53:08.549Z",     // ISO UTC
  "precisao": "HORA",                       // "HORA" (instante real) | "DIA" (só se sabe o dia: vem 00:00 de Brasília)
  "titulo": "Boleto de R$ 410,88 cancelado no Asaas — cobrada na rota e baixada no caixa",   // GERADO dos campos abaixo
  "detalhe": "Acionado por Paula.",          // string | null
  "quem":  { "tipo": "USUARIO", "id": "uuid", "nome": "Paula" },
  "onde":  { "codigo": "ASAAS", "rotulo": "Asaas" },
  "valor": 410.88,                          // number (reais, 2 casas) | null
  "vinculos": { "parcelaId": "...", "numeroParcela": 1, "cobrancaRotaId": null, "cobrancaAsaasId": "...",
                "pagamentoParcelaId": null, "caixaDiarioId": null, "caixaData": null, "embarqueId": null, "embarqueNumero": null },
  "documentos": [ { "tipo": "BOLETO", "rotulo": "Boleto (2ª via)", "url": "https://..." } ],   // [] se não houver
  "origemDado": "REGISTRADO",               // REGISTRADO | DERIVADO | DEDUZIDO
  "tom": "aviso",                           // normal | ouro | vermelho | aviso (só apresentação)
  "acao": null,                             // ou { "tipo": "VER_QR", "cobrancaId": "..." } — só se o usuário pode ver o QR
  "dados": { "tipoCobranca": "BOLETO", "causa": "PARCELA_QUITADA", "causaTexto": "cobrada na rota e baixada no caixa", "autorDeduzido": false }
}
```

### Regras do formato (valem para todas as fases)

1. **Um evento = um fato.** Nunca se edita nem se apaga; correção é evento novo (um estorno não apaga a baixa).
2. **Dado estruturado primeiro, frase depois.** `titulo`/`detalhe` são gerados dos campos estruturados — **leia os campos, não o texto**. Tudo que o texto diz está em `quem`, `valor`, `vinculos`, `documentos` ou `dados`.
3. **Quem / quando / onde sempre presentes.** Se não se sabe o autor: `quem = { tipo: "DESCONHECIDO", id: null, nome: "Não registrado" }` — nunca se inventa autor.
4. **`quem.tipo`:** `USUARIO` (pessoa) · `SISTEMA` (rotina automática do app) · `WEBHOOK` (o Asaas avisando) · `CLIENTE` · `DESCONHECIDO`.
5. **`origemDado` — a procedência:**
   - `REGISTRADO` — o sistema gravou exatamente esse fato.
   - `DERIVADO` — calculado de outros registros (ex.: "parcela quitada" nasce da soma das baixas; cancelamento antigo sem data usa a última atualização).
   - `DEDUZIDO` — **inferência**. Hoje só: autor de um boleto cancelado antes de o sistema guardar quem acionou — vale quando existe **exatamente um ato de baixa** nos 10 minutos anteriores ao cancelamento; senão fica `DESCONHECIDO`. **Regra do "ato":** várias linhas de baixa com a **mesma origem e o mesmo autor** (ex.: duas baixas seguidas do mesmo usuário no Caixa) contam como **um** ato só e podem ser deduzidas; baixas de autores ou origens diferentes são atos diferentes e **não** deduzem (nesse caso o autor fica `DESCONHECIDO`). A frase diz "X registrou uma baixa no mesmo minuto / 1 minuto antes / N minutos antes do cancelamento". Trate `DEDUZIDO` como probabilidade, não como prova.
6. **Datas:** ISO em UTC. `precisao: "DIA"` significa "só se sabe o dia" (`quando` = 00:00 de Brasília daquele dia; não use a hora). Evento só-dia que depende de outro do **mesmo dia** (cancelamento/pagamento/estorno de uma cobrança em relação à geração dela; estorno de baixa em relação à baixa) é posto **logo depois** dele na lista, mesmo com o `quando` de 00:00 — a hora nunca é inventada, só a posição muda. Valores em reais com 2 casas. A forma de pagamento aparece legível nos títulos ("Pix", "Dinheiro", "Boleto"…); o valor original continua em `dados.forma`.
7. **Ids estáveis e vínculos por id** — é como se segue o fio: do evento para `parcelaId`, `cobrancaAsaasId`, `pagamentoParcelaId`, `cobrancaRotaId`, `embarqueId`. Formato dos ids de evento: `cobrancaAsaas:<id>:gerada|paga|cancelada|estornada` · `cobrancaRota:<id>:incluida|cobrada|nao-cobrada` · `pagamentoParcela:<id>` (+ `:desconto`, `:estorno`, `:conciliada`) · `parcela:<id>:quitada` · `parcela:<id>:baixa-legada` · `pedidoObservacao:<id>`.
8. **Documentos** apontam a prova para o agente pegar e mandar: `BOLETO` (2ª via, **só enquanto a cobrança ainda é pagável**), `LINK_PAGAMENTO` (fatura do Pix, idem), `COMPROVANTE` (link do banco/Asaas, quando existir). O histórico **nunca** traz QR em base64 nem código copia-e-cola; ver o QR é por `acao` + `GET /api/asaas/pedidos/:id/pix-ativo` (com permissão).
9. **Códigos nunca são renomeados nem removidos; só se acrescenta.** Um consumidor deve tratar código desconhecido como evento genérico (título + quem + quando).

## `onde.codigo`

`ROTA` (Cobrança em Rota) · `CAIXA` · `CONTAS_RECEBER` · `CONCILIACAO` (conciliação bancária) · `ASAAS` · `SYNC_CA` (sincronização do Conta Azul) · `AUTOMATICO` · `PEDIDOS` · `DEVOLUCAO` · `NOTA_FISCAL` (eventos da NF-e) · `NAO_REGISTRADO` · `WHATSAPP_ANA` (a Ana, no WhatsApp).

## Como o autor de uma baixa é decidido (regra de rótulo)

O autor sai da **origem** da baixa — nunca do "registrado por" cego:

| Origem gravada | quem | onde |
|---|---|---|
| `CAIXA_ROTA`, `CAIXA_BAIXA_CA` | quem operou o Caixa (`USUARIO`) | `CAIXA` (traz `vinculos.caixaData`) |
| `MANUAL` | quem deu a baixa em Contas a Receber | `CONTAS_RECEBER` |
| `CONCILIACAO` | quem conciliou; `SISTEMA "Conciliação automática"` se foi a conciliação automática | `CONCILIACAO` |
| `ASAAS` | `WEBHOOK` "Asaas (automático)" — o "registrado por" dessa baixa é só quem gerou o QR e **não** é autor | `ASAAS` |
| `SYNC_CA`, `CA_EXTRATO` | `SISTEMA` "Conta Azul (sincronização)" | `SYNC_CA` |
| `DEVOLUCAO` | quem registrou a devolução | `DEVOLUCAO` |
| sem origem | só se o texto da baixa prova a origem (`DERIVADO`); senão `DESCONHECIDO` / `NAO_REGISTRADO` | — |

"Caixa" só aparece para `CAIXA_ROTA`/`CAIXA_BAIXA_CA`. Pix comum/cartão **informado** no Caixa nasce `confirmado=false`:
vira o evento `PARCELA_BAIXA_AGUARDANDO_BANCO` (não quitou) e só ganha `PARCELA_BAIXA_CONCILIADA` quando o extrato confirma.

**Quem nasce "aguardando" é decidido pela mesma regra do Caixa** (`classificarBaixaPorForma`, `recebimentoEntregaService.js`): só Pix comum, cartão e
formas que ela deixa `confirmado:false`. **Dinheiro e PIX Asaas** (forma casando `/asaas/i` ou `pay_` na observação) nascem confirmados e quitam na hora do
Caixa — mesmo com conciliação do extrato tardia, o histórico mostra `PARCELA_BAIXA` normal, `PARCELA_QUITADA` na data do Caixa e uma
`PARCELA_BAIXA_CONCILIADA` com `soConferencia = true`. O "aguardando" **deduzido** (baixa já conciliada) só vale para quem nasce aguardando.

## Catálogo — pedido (`categoria: PEDIDO`)

| Código | O que é | Quem | Onde | Traz |
|---|---|---|---|---|
| `PEDIDO_OBSERVACAO_ADICIONADA` | Informação acrescentada ao pedido antes da entrega (uso interno). Inclui as feitas na fila do site que virou o pedido | a pessoa (`USUARIO`) ou `SISTEMA "Ana (WhatsApp)"` | PEDIDOS / WHATSAPP_ANA | `detalhe` e `dados.texto` com o texto, `dados.origem` (`APP`\|`ANA`); id `pedidoObservacao:<id>` |

## Catálogo de códigos — Fase 1 (`categoria: FINANCEIRO`)

| Código | O que é | Quem | Onde | Traz |
|---|---|---|---|---|
| `ASAAS_BOLETO_GERADO` | Boleto emitido no Asaas para uma parcela | quem emitiu (ou DESCONHECIDO) | ASAAS | `valor`, `documentos` BOLETO se ainda pagável, `dados.vencimento` |
| `ASAAS_PIX_GERADO` | QR Pix gerado no Asaas | quem gerou | ASAAS | `acao VER_QR` (com permissão, se pagável), `documentos` LINK_PAGAMENTO |
| `ASAAS_COBRANCA_PAGA` | Cliente pagou o boleto/Pix; Asaas confirmou | WEBHOOK | ASAAS | `valor` recebido; `tom aviso` + aviso se a baixa no app não foi registrada |
| `ASAAS_COBRANCA_CANCELADA` | Boleto/Pix deixou de ser pagável | quem acionou (REGISTRADO), SISTEMA (cancelamento automático novo, sem usuário), deduzido (DEDUZIDO, só registro antigo), WEBHOOK (cancelado no painel do Asaas) ou DESCONHECIDO (só registro antigo) | ASAAS (ou PEDIDOS se foi manual/valor alterado) | `dados.causa` (código) e `dados.causaTexto` (frase) |
| `ASAAS_COBRANCA_ESTORNADA` | Asaas devolveu ao cliente um valor já pago | WEBHOOK | ASAAS | `valor` |
| `COBRANCA_ROTA_INCLUIDA_NA_CARGA` | Parcela pendurada numa carga para cobrar na rua | quem pendurou | ROTA | `vinculos.embarqueId/embarqueNumero`, `dados.motorista` |
| `COBRANCA_ROTA_REGISTRADA` | Motorista/vendedor registrou que cobrou. **Ainda não é baixa** | quem cobrou | ROTA | `valor`, `dados.forma` |
| `COBRANCA_ROTA_NAO_COBRADA` | Não conseguiu cobrar; título segue em aberto | quem tentou | ROTA | `dados.responsavelTipo`, `dados.observacao` |
| `PARCELA_BAIXA` | Baixa (recebimento) registrada e **confirmada** | pela origem (tabela acima) | CAIXA / CONTAS_RECEBER / CONCILIACAO / ASAAS / SYNC_CA | `valor`, `dados.forma`, `vinculos.pagamentoParcelaId/caixaData/cobrancaRotaId`, COMPROVANTE se houver |
| `PARCELA_BAIXA_PARCIAL` | Baixa que **não** quitou a parcela | idem | idem | `dados.saldoAposBaixa` |
| `PARCELA_BAIXA_AGUARDANDO_BANCO` | Pix comum/cartão informado (nunca Dinheiro nem PIX Asaas); **não quitou** — espera a conciliação. Só para baixa criada a partir de 07/09/2026 (regra do dono); se já foi conciliada, é `DEDUZIDO` | quem informou | CAIXA | `tom aviso` |
| `PARCELA_BAIXA_CONCILIADA` | O extrato do banco confirmou a baixa informada. `dados.soConferencia = true` (baixa anterior a 07/09/2026) = só **conferência**: a baixa já valia desde o Caixa e a quitação não muda | quem conciliou / conciliação automática | CONCILIACAO | COMPROVANTE se houver |
| `PARCELA_BAIXA_LEGADA` | Parcela com valor pago mas **sem nenhuma linha de baixa** (anterior ao registro detalhado): só dia e valor | DESCONHECIDO | NAO_REGISTRADO | `origemDado DERIVADO`, `precisao DIA`, `dados.statusParcela` |
| `PARCELA_DESCONTO` | Desconto dado numa parcela | quem deu | CAIXA / CONTAS_RECEBER | `detalhe` com o motivo |
| `PARCELA_ABATIMENTO_DEVOLUCAO` | Devolução de mercadoria abateu a parcela (não é dinheiro) | quem registrou | DEVOLUCAO | `valor` |
| `PARCELA_BAIXA_ESTORNADA` | Uma baixa/desconto foi estornado (a baixa original continua no histórico) | quem estornou; WEBHOOK se o Asaas devolveu; DESCONHECIDO se antigo | CONTAS_RECEBER / ASAAS / NAO_REGISTRADO | o motivo do estorno **não é guardado** (lacuna) |
| `PARCELA_QUITADA` | Parcela totalmente paga (recebido + desconto cobrem o valor) | quem fez a baixa que fechou | idem à baixa | `origemDado DERIVADO`; parcela antiga sem ledger vem só com o DIA e autor DESCONHECIDO |

`avisos` possíveis: `BAIXA_ASAAS_NAO_REGISTRADA`, `AGUARDANDO_CONCILIACAO`, e os fiscais (com `tom`): `NFE_RECUSADA_SEM_AUTORIZADA` (vermelho), `FATURADO_SEM_NOTA` (vermelho), `FATURADO_NOTA_CANCELADA` (vermelho), `NFE_PROCESSANDO_PARADA` (aviso), `NFE_DEVOLUCAO_RECUSADA` (aviso).
`lacunas` possíveis: `CANCELAMENTO_SEM_AUTOR`, `MOTIVO_ESTORNO_NAO_GUARDADO`, `COBRANCA_ROTA_DESFEITA`, `QUITACAO_SEM_REGISTRO_DETALHADO`, `SEM_CONTA_A_RECEBER`, `FASE_1_SO_FINANCEIRO`, `NFE_REEMISSAO_SOBRESCREVE`, `NFE_QUEM_EMITIU_NAO_GUARDADO`.

## Catálogo — nota fiscal (`categoria: FISCAL`, `onde: NOTA_FISCAL`)

Um registro de `notas_fiscais_app` gera `NFE_ENVIADA` (quando = criação do registro; **não vem** se a nota foi barrada pela validação do próprio app, "Validação Focus: …", que nunca chegou à SEFAZ) e **um** resultado, sempre presente mesmo com as datas coladas:

| Código | Status da nota | Tom | Traz |
|---|---|---|---|
| `NFE_ENVIADA` | (qualquer, se chegou à SEFAZ) | normal | série |
| `NFE_PROCESSANDO` | PROCESSANDO | aviso se > 15 min sem resposta | minutos parada |
| `NFE_AUTORIZADA` | AUTORIZADO | ouro | número/série/chave em `dados`; `documentos` `NFE_PDF` (DANFE) e `NFE_XML` com `interno: true` (precisam do token; só com permissão de notas fiscais) |
| `NFE_REJEITADA` | ERRO | vermelho (aviso se há nota autorizada depois, ou há nota antiga do Conta Azul) | motivo legível; `dados.chegouNaSefaz` |
| `NFE_DENEGADA` | DENEGADO | vermelho | motivo |
| `NFE_CANCELADA` | CANCELADO | aviso | só o estado final |
| `NFE_EMAIL_ENVIADO` | (nota autorizada enviada por e-mail pelo botão "Enviar nota por e-mail") | normal | `dados`: `notaId`, `numero`, `emails`, `via` (`SMTP` = e-mail da Hardt com a DANFE/XML do app · `FOCUS` = serviço de nota fiscal; registro antigo sem `via` = `FOCUS`); `quem` = o usuário que clicou; `onde` `NOTA_FISCAL`; `origemDado` `REGISTRADO` (vem do `audit_logs`, ação `NFE_EMAIL`) |

**`NFE_EMAIL_ENVIADO` diz "mandou", nunca "entregue":** o servidor de e-mail (ou a Focus NFe) só aceita o envio — o app não sabe se chegou. Título: "<Fulano> mandou a NF-e nº N por e-mail"; detalhe: "Para: <endereços> · enviado pelo e-mail da Hardt" (`via: SMTP`) ou "Para: <endereços> · enviado pelo serviço de nota fiscal (e-mail padrão)" (`via: FOCUS`, inclusive registros antigos sem `via`). O `audit_logs` (ação `NFE_EMAIL`) guarda `via`, `remetente` (só SMTP) e `motivoFallback` (só quando o SMTP não pôde ser usado e foi pela Focus: `smtp_inativo`, `anexo_falhou`, `anexo_grande`, `smtp_<código do nodemailer>`). Um evento por envio (não é um por nota). Não gera aviso nem muda `situacaoFiscal`.

Tipos no título: NF-e · NF-e de devolução · NF-e de bonificação; nota de homologação leva "(teste)" e não conta para situação/avisos. `quem` é sempre `SISTEMA` (o app não guarda quem emitiu). A data do resultado é `atualizadoEm` do registro (última mudança no app), **não** a hora da SEFAZ → `origemDado: DERIVADO`. Reemitir reaproveita o mesmo registro (mesma `ref`): a recusa anterior de uma nota depois autorizada não fica guardada.

`resumo.situacaoFiscal`: `AUTORIZADA` (nota autorizada do app **ou** `nfeChave`/`nfeNumero` antigos do Conta Azul — `fiscal.origem` `APP`|`CONTA_AZUL`) · `RECUSADA` (ERRO/DENEGADO e nenhuma autorizada; `fiscal.mensagem` = motivo) · `PROCESSANDO` · `CANCELADA` · `SEM_NOTA` (sem registro do app e sem chave antiga — neutro, **não** é alerta: pedido antigo faturado no Conta Azul cai aqui) · `NAO_SE_APLICA` (ver abaixo). Só a nota de venda/bonificação define a situação.

**`NAO_SE_APLICA` e `fiscal.motivoNeutro`.** Quando existe nota recusada/denegada (ERRO/DENEGADO) mas o pedido **não precisa de nota**, a situação é `NAO_SE_APLICA` e **não há aviso vermelho**: (a) pedido **cancelado**; (b) pedido **devolvido por inteiro** antes da entrega; (c) **bonificação marcada "sem nota"** (`nfBonificacao=false`) com erro antigo. Nesses casos `motivoNeutro` traz o texto leigo ("Pedido cancelado: não precisa de nota fiscal." etc.); o evento `NFE_REJEITADA`/`NFE_DENEGADA` continua na linha do tempo, mas em tom `aviso`. Pedido especial e bonificação "sem nota" sem nenhuma nota também são `NAO_SE_APLICA` (sem `motivoNeutro`). `FATURADO_NOTA_CANCELADA` (situação `CANCELADA`) não é emitido se o pedido está cancelado **ou** devolvido por inteiro.

**Campo `situacaoFiscal` em `GET /api/pedidos` e `GET /api/pedidos/:id`** (mesma decisão do histórico, só adição):
```
"situacaoFiscal": { "situacao": "AUTORIZADA|RECUSADA|PROCESSANDO|CANCELADA|SEM_NOTA|NAO_SE_APLICA",
                    "numero": 1234|null, "mensagem": "motivo legível"|null, "motivoNeutro": "…"|null,
                    "alertas": ["NFE_RECUSADA_SEM_AUTORIZADA","FATURADO_SEM_NOTA","FATURADO_NOTA_CANCELADA"] }   // null se o servidor falhou ao calcular
```
Selo/faixa vermelha: só quando `situacao === 'RECUSADA'` ou `alertas.length`. O front não recalcula.

**DANFE (`GET /api/pedidos/:id/danfe`)** segue a mesma decisão, antes de consultar o Conta Azul: `RECUSADA` → 400 "Nota fiscal recusada pela SEFAZ: <motivo>. A nota não foi emitida."; `CANCELADA` → 400 "A nota fiscal deste pedido foi cancelada na SEFAZ. Não há DANFE válido."; `NAO_SE_APLICA` com `motivoNeutro` → 400 "Este pedido não tem nota fiscal emitida (<motivo>)."; `AUTORIZADA`/demais → fluxo normal.

## Causas de cancelamento (`dados.causa`)

`MANUAL` · `VALOR_ALTERADO` · `PEDIDO_QUITADO` · `PARCELA_QUITADA` · `PEDIDO_CANCELADO` · `PEDIDO_EXCLUIDO` · `DEVOLUCAO` · `ASAAS`.
Cancelamentos feitos a partir do Caixa, de Contas a Receber e da Conciliação passam a gravar **quem acionou** e a **frase** (`dados.causaTexto`, ex.: "cobrada na rota e baixada no caixa"). A devolução grava quem a registrou. Cancelamentos automáticos sem usuário (sincronização com o Conta Azul, faxina do Asaas) gravam só a frase e aparecem como `quem.tipo = SISTEMA` ("cancelado automaticamente pelo sistema"). **Registro novo = tem `canceladoDetalhe` (frase)**; os anteriores a 12/2026 não têm frase nem autor e são os únicos que podem ser `DESCONHECIDO`/`DEDUZIDO` (a dedução nunca roda quando a frase existe).

## O que o histórico da Fase 1 NÃO sabe (e diz em `lacunas`)

- Cobrança em rota desfeita ou removida da carga: a linha some do sistema (não há registro).
- Motivo de um estorno de baixa.
- Quem acionou um cancelamento de boleto **antigo** (sem frase gravada; só se deduz com exatamente 1 ato de baixa — mesma origem e mesmo autor contam como um — nos 10 min anteriores).
- Criação/aprovação/edição/entrega/mensagens do pedido (próximas fases; as informações acrescentadas já vêm). A nota fiscal já está aqui, mas só o estado atual de cada registro de nota.

## Exemplo — a cadeia de um boleto vencido cobrado na rua e baixado no Caixa (resumido, dados de teste)

```
14:00  ASAAS_BOLETO_GERADO              Paula emitiu o boleto de R$ 410,88 (vence 10/11)
08:53  COBRANCA_ROTA_INCLUIDA_NA_CARGA  Paula pendurou a cobrança de R$ 410,88 na carga #3080
08:53  COBRANCA_ROTA_REGISTRADA         Marcos cobrou R$ 410,88 em dinheiro na rota
08:53  PARCELA_BAIXA                    Paula deu a baixa de R$ 410,88 (Dinheiro) no Caixa (caixa de 01/12)
08:53  ASAAS_COBRANCA_CANCELADA         Boleto de R$ 410,88 cancelado no Asaas — cobrada na rota e baixada no caixa   (acionado por Paula)
08:53  PARCELA_QUITADA                  Parcela 1 quitada
```

## Dicas para o agente

- Para **achar o pagamento de um pedido**: filtre `eventos` por `codigo` começando em `PARCELA_BAIXA` e leia `valor`, `quem`, `onde`, `vinculos.caixaData`.
- Para **mandar o boleto ao cliente**: o evento `ASAAS_BOLETO_GERADO` mais recente cujo `documentos` tenha `tipo: "BOLETO"` (se vier vazio, o boleto não está mais pagável).
- Para saber se **está pago**: use `resumo.situacaoFinanceira` e `saldoAberto`; `PARCELA_BAIXA_AGUARDANDO_BANCO` **não** é pagamento confirmado.
- Para **explicar um boleto que sumiu**: o evento `ASAAS_COBRANCA_CANCELADA` — leia `dados.causaTexto` e `origemDado` (se `DEDUZIDO`, diga que o autor é provável, não certo).
