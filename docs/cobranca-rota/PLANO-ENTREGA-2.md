# Cobrança na rota — Entrega 2: "Receber de um cliente" (plano do arquiteto de 30/11, organizado pelo gerente de projeto)

Branch `feat/receber-cliente-rota` (de origin/main 3a3fc263). Financeiro → equipe completa. Sem mudança de schema. **A baixa continua só no Caixa.**
A Entrega 1 já está no ar (commit cd11c3f8): leia `PLANO-ENTREGA-1.md` (regra única `backend/services/tituloCobravelService.js`: `avaliarTitulo`, `carregarTitulos`, `travarParcelas`; componente `frontend/src/components/cobranca/ListaTitulosPorCliente.jsx`).

## Pedido do dono (palavra por palavra)
"o motorista também deveria poder gerar uma cobrança. Ele poderia ir lá na rota dele, adicionar uma cobrança. E poderia escolher o cliente e a notinha que ele quer cobrar. Porque isso acontece, o cliente paga lá para ele e ele já pode registrar."
Tela aprovada (seção 3 da proposta): botão grande "Receber de um cliente" na rota → escolhe o cliente → marca as notinhas → quanto e como recebeu → "Entrou no seu caixa de hoje".

## Padrões adotados (informados ao dono, sem veto)
1. Pedido que o próprio motorista ainda vai ENTREGAR (pendente na carga dele) fica **travado** em "Receber de um cliente" — esse pagamento entra no checkout da entrega, senão o dinheiro é contado duas vezes. Código `ENTREGA_DA_MINHA_CARGA`.
2. Especial ainda não entregue continua oculto (como hoje).
3. Dinheiro já conferido com caixa ainda aberto: permite, com aviso.
4. Pagamento parcial com boleto ativo: só avisa (não cancela nem reemite boleto).
5. Recebeu menos que o total marcado: abate da nota mais antiga primeiro.

## Backend
`backend/routes/cobrancasRota.js` + `tituloCobravelService` + `caixaConferenciaService`

**`POST /api/cobrancas-rota/receber`** (checkCobrador; sempre em nome de `req.user.id`)
```
req: { clienteId, parcelaIds:[1..30, sem repetir], valor, formaPagamentoNome:'Dinheiro'|'Pix'|'Cartão'|'Outro', observacao? }
200: { message, repetido, total,
       itens:[{cobrancaId, parcelaId, numeroExibicao, numeroParcela, dataVencimento, valorAplicado, saldoRestante}],
       naoAplicadas:[{parcelaId, numeroExibicao}], avisos:[{codigo:'BOLETO_ATIVO'|'CAIXA_CONFERIDO', texto}] }
400 VALOR_INVALIDO | FORMA_INVALIDA | CLIENTE_DIVERGENTE
409 CAIXA_FECHADO | TITULO_INDISPONIVEL {itens} | JA_REGISTRADO
```
- Alocação em CENTAVOS, ordem: vencimento, data da compra, número da parcela, id. `valor <= soma(saldoCobravel) + 0,001`.
- Parcela com cobrança PENDENTE na carga do próprio usuário: atualiza a existente (mantém `embarqueId`). Sem cobrança: cria já COBRADA (`destinadoParaId` = usuário). Parcela sem valor alocado: não mexer (vai em `naoAplicadas`).
- UMA transação `{timeout:20000, maxWait:10000}`: `travarParcelas` (ids ordenados) → reler tudo com `tx` → reavaliar cada título pela regra única (contexto COBRAR, com a regra 11 `ENTREGA_DA_MINHA_CARGA`) → checar caixa → gravar. Uma nota indisponível no lote = NADA é gravado (409 com a lista). Mesmo `cobradoEm` e `dataReferencia` para o lote. Nada de Asaas/WhatsApp/log dentro; `Atendimento` (histórico do cliente) fora, best-effort.
- Toque repetido: se as selecionadas já têm COBRADA deste usuário, hoje, mesma forma e soma igual a `valor` → 200 `repetido:true`; qualquer outra sobreposição → 409 `JA_REGISTRADO`.

**`GET /api/cobrancas-rota/clientes-devendo?ids=`** (máx. 100, checkCobrador): `{ [clienteId]: {quantidade,total,vencidas,totalVencido} }`, só títulos LIVRES no contexto COBRAR. (Item cortável: só serve ao botão "Receber" no cartão da entrega.)

**Caixa fechado** — função nova em `caixaConferenciaService` (independe da chave `caixa_conferencia`; padrão de referência: `caixaDeHojeParaBaixa` em `backend/routes/contasReceber.js` ~251): `dataCaixa = cfg.soDiasUteis ? dataCaixaDe(data) : data`; lê `caixaDiario(vendedorId, dataCaixa)`; fechado se `status !== 'ABERTO'` (FECHADO ou CONFERIDO); sem linha = aberto.
- Registrar (`/receber`, `/avulsa/cobrar`, `/:id/cobrar`): checar DENTRO da transação, para quem cobra, na data de hoje (fuso SP) → 409 `CAIXA_FECHADO` "Seu caixa de hoje já foi fechado. Peça a reabertura para registrar."
- `dinheiroConferido` com status ABERTO: permite e devolve aviso `CAIXA_CONFERIDO`.
- Desfazer COBRADA: checar o caixa de `cobradoPorId` em `dataReferencia`; fechado = 409. Desfazer NAO_COBRADA não bloqueia.
- NÃO bloquear a baixa no Caixa (`POST /caixa/cobrancas-rota/baixar`).
- `GET /minhas` ganha `caixa:{fechado,status,mensagem}` do usuário logado.

**Guardas pendentes da Entrega 1 (revisor: "a mais importante da próxima entrega")** — `DELETE /:id` (excluir da carga) e `POST /:id/nao-cobrada` gravam sem trava nem guarda de status: se o motorista registrar "cobrada" entre a leitura e a gravação, o excluir apaga, ou o "não cobrada" sobrescreve, um recebimento já registrado. Corrigir: transação com `travarParcelas` + `deleteMany`/`updateMany where status:'PENDENTE'`; count 0 = 409.

Rotas `cobrancas-rota` já são bloqueio fixo para o agente (`backend/config/agentePoliticaPadrao.js`): não criar nada sob `/api/caixa` ou `/api/contas-receber`.

## Frontend
- NOVO `frontend/src/pages/Motorista/Entregas/ReceberClienteModal.jsx` — 4 passos da tela aprovada: (1) busca do cliente (reaproveita a busca/`ListaTitulosPorCliente`, `para=cobrar`, mostrando por cliente "N notas em aberto · X vencidas · total"); (2) marca as notas (travadas em cinza com motivo; avisos de não entregue e boleto ativo); (3) quanto recebeu: "Total R$ X" ou "Outro valor" (`CampoNumero`; mostra como o valor será distribuído: nota mais antiga primeiro e quanto sobra em aberto) + forma (Dinheiro, Pix, Cartão, Outro) + observação; (4) sucesso: "Entrou no seu caixa de hoje" com o resumo por nota e avisos (boleto ativo; Pix/cartão aguardam o banco). Trava de toque com `ref`; botões presos no pé no celular (folga para o assistente Luke); 375px sem rolagem lateral; erro 409 `TITULO_INDISPONIVEL` mostra quais notas e recarrega; erro de rede mantém o que foi marcado.
- `CobrancasRotaAba.jsx`: botão GRANDE "💰 Receber de um cliente" substitui o pequeno "Cobrar um título" (vale na Rota → Entregas e em `PainelMotorista`); quando `caixa.fechado`, faixa explicando e botão desabilitado; some ao ver a rota de outro motorista (`souEu`).
- Cortável (último item): botão "Receber" no cartão da entrega do cliente que tem nota vencida cobrável (`clientes-devendo`), em `frontend/src/pages/Rota/RotaLeads.jsx` (`CardEntregaPendente`); nunca inclui o pedido da própria entrega.
- `frontend/src/services/cobrancasRotaService.js`: `receber(dados)`, `clientesDevendo(ids)`.
- Novidade `frontend/public/novidade-<slug>.html` + `novidades.json` (dados fictícios, mockups com legendas).

Manuais: `backend/manuais/abas/{rota,minhas-entregas,caixa,embarque}.md`.

## Aceite
1. Notas 410,88 (antiga) + 468,10, recebendo 500: aplica 410,88 e 89,12; sobra 378,98. Recebendo 300: só a antiga (parcial).
2. Toque duplo e duas requisições simultâneas: um só registro.
3. Uma nota indisponível no lote: nada é gravado; a tela diz qual.
4. Caixa FECHADO ou CONFERIDO (com a chave `caixa_conferencia` desligada e ligada): recusa registrar e desfazer; reaberto, funciona. Sábado com `soDiasUteis`: olha a segunda.
5. Dinheiro soma no "a prestar" do motorista; Pix/Cartão não; baixa só no Caixa (no Caixa, cada nota aparece para baixar).
6. Boleto ativo gera aviso (antes de confirmar e no sucesso).
7. Admin/escritório vendo a rota de outro motorista não vê o botão.
8. Pedido de entrega pendente da própria carga aparece travado, com o motivo.
9. Excluir da carga e "não consegui cobrar" simultâneos a um registro de cobrança: nunca apagam/sobrescrevem um recebimento.
10. Usuário sem `Pode_Cobrar_Titulo_Rota` (perfil Producao): 403 e não vê o botão.
11. `npm test`, script `backend/scripts/teste-baixa-especial-ledger.js` (banco local próprio), `npm run build`; 375px.

## ATUALIZAÇÃO — regra ditada pelo dono em 01/12/2026 (substitui o padrão 1 e o aceite 8)
"a primeira oportunidade que essa nota tiver numa carga, outra pessoa não pode receber, não pode entregar, não pode fazer nada. (...) Se a pessoa entregou a mercadoria e não recebeu, a outra pessoa pode cobrar. Se ela tiver numa carga, só vai poder ser usada depois que aquela pessoa finalizou a entrega ou foi tirado da carga daquele motorista."
- Pedido em QUALQUER carga com entrega PENDENTE → título TRAVADO para todos (inclusive admin), nos contextos COBRAR e INSERIR: `ENTREGA_DA_MINHA_CARGA` (carga do próprio usuário) ou `ENTREGA_EM_CARGA` (carga de outro).
- Livre: entrega finalizada com saldo; pedido retirado da carga; pedido sem carga (com aviso "Ainda não entregue"); entrega devolvida (com aviso).
