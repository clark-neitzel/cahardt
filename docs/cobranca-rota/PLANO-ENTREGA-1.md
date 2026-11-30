# Entrega 1 — título cobrável (correção) · plano do arquiteto, ajustado pelo gerente de projeto

Branch `feat/cobranca-rota`. Financeiro. Sem mudança de schema. Baixa continua só no Caixa.
Tela aprovada pelo dono: `docs/cobranca-rota/proposta-cobranca-motorista.html` (seções 1 e 2).
Urgência: sai hoje, sozinha. A Entrega 2 (botão "Receber de um cliente", várias notas, caixa fechado) NÃO entra.

## Caso real que TEM que continuar funcionando
Pedido #1335: entregue, forma apontada "7 dias - Boleto", boleto Asaas EXPIRADO, parcela PENDENTE.
Resultado: **LIVRE** (com aviso de boleto ativo). O motorista vai cobrar em dinheiro; a baixa no Caixa cancela o boleto
(`caixa.js` → `cancelarCobrancasDaParcela`, já pega EXPIRADO — não mexer).

## Mapa
- `backend/routes/cobrancasRota.js`: busca ~137-210, inserir ~228-279, `/minhas` ~311-340, `registrarCobranca` ~343-380, avulsa ~385-431, `/:id/cobrar` ~434-458.
- `backend/services/inadimplenciaService.js`: `classificarConta` (pura, exportada). `carregarContas` não carrega pedido cancelado — por isso os fantasmas passam. **Não alterar este arquivo.**

## Regra única — serviço novo `backend/services/tituloCobravelService.js`
- `avaliarTitulo(dados)` pura; `carregarTitulos(db, {parcelaIds | clienteIds})` aceitando `tx`.
- Retorno: `{ situacao: LIVRE|TRAVADO|OCULTO, codigo, motivo, avisos[], saldoAberto, valorInformado, saldoCobravel, cobrancaAtiva }`.
- `valorInformado` = soma de `pagamentos_parcela` da parcela com `confirmado:false, estornado:false`.

Precedência (a primeira que casar):
| # | Condição | Resultado |
|---|---|---|
|1| parcela fora de PENDENTE/PARCIAL/VENCIDO, ou conta fora de ABERTO/PARCIAL | OCULTO |
|2| pedido `cancelado`, `statusEnvio='EXCLUIDO'`, `situacaoCA` CANCELADO/EXCLUIDO, ou `bonificacao` | OCULTO |
|3| saldo <= R$ 1 | OCULTO |
|4| `classificarConta` = FORA (funcionário; especial não entregue) | OCULTO (como hoje) |
|5| `valorInformado >= saldo - 1` | TRAVADO `AGUARDANDO_BANCO` |
|6| `classificarConta` = EM_ESPERA ou A_CONFIRMAR | OCULTO (como hoje; teste [12] de `scripts/teste-baixa-especial-ledger.js` exige) |
|7| `CobrancaAsaas` RECEBIDO com `baixaAppOk=false` na parcela | TRAVADO `PAGO_ASAAS` |
|9| cobrança COBRADA | TRAVADO `JA_COBRADA` |
|10| cobrança PENDENTE: contexto INSERIR sempre; contexto COBRAR só se carga de outro motorista e não admin | TRAVADO `EM_CARGA` |

(A linha 8 do plano original — travar entrega DEVOLVIDO — virou **aviso**: a tela aprovada não prevê trava e a regra do projeto é que "Devolvido" não mexe na cobrança.)

Avisos em LIVRE: `NAO_ENTREGUE` (`statusEntrega='PENDENTE'`, texto "Ainda não entregue"), `DEVOLVIDO_NA_ENTREGA` ("Entrega marcada como devolvida — confira antes de cobrar"), `PARCIALMENTE_INFORMADO` (cobrável = saldo − informado), `BOLETO_ATIVO` (boleto PENDENTE/EXPIRADO da parcela ou do pedido).

Ordem 5 antes de 6 é obrigatória (Pix processado no Caixa também cai em EM_ESPERA e o dono quer vê-lo travado).
`classificarConta` precisa de `pagamentosReais` com `formaPagamentoNome, cobrancaAsaasId, createdAt`, responsáveis e `asaasRecebido` (montar como em `carregarContas`), com `cfgInad.get()` fora da transação.

## Backend
1. Serviço acima.
2. Busca: aceita `q` ou `clienteId`, e `para=carga|cobrar`. Pré-filtrar cancelado/bonificação na query (com `OR` para `situacaoCA` null — `not`/`notIn` do Prisma excluem null). Trocar `take:40` parcelas por limite de **20 clientes com algo visível**, trazendo todas as notas de cada um. Remover o uso de `idsContasForaDaInadimplencia`. `para=carga` exige permissão de escritório; `para=cobrar`, de cobrador.
3. Inserir na carga, avulsa e `/:id/cobrar`: dentro de `$transaction` `{timeout:20000, maxWait:10000}`: travar a linha → reler com `tx` → reavaliar pelo serviço → escrever. Limite do valor = `saldoCobravel`. Na avulsa acaba o criar-e-apagar órfão. Logs (`Atendimento`, log da carga) fora da transação. Trava:
   `await tx.$queryRaw(Prisma.sql\`SELECT id FROM parcelas WHERE id IN (${Prisma.join(idsOrdenados)}) ORDER BY id FOR UPDATE\`)`.
4. `/minhas`: `pendentes` só LIVRE (avaliando sem contar a própria cobrança); o resto em `indisponiveis[]` com `codigoBloqueio, motivoBloqueio`. GET não grava.
5. `GET /embarque/:id`: acrescentar `situacaoTitulo` nas PENDENTE.
6. Teste novo `backend/tests/cobrancaRotaTitulo.test.js` (uma asserção por linha da tabela + o caso #1335).
7. Manuais `backend/manuais/abas/{embarque,rota,minhas-entregas}.md`.

**FORA desta entrega (aguardando OK do dono — não fazer):** guarda de baixa dupla em `caixa.js`; guardas de corrida em desfazer/excluir/não-cobrada; limpeza das 51 contas.

## Contrato (fixo — back e front em paralelo)
`GET /api/cobrancas-rota/parcelas-abertas?q=&clienteId=&para=` continua **array**, só campos novos:
```
{ parcelaId, clienteId, clienteNome, pedidoNumero, especial, numeroExibicao:"ZZ#123"|"#123"|null,
  dataCompra /* pedido.dataVenda|null */, numeroParcela, totalParcelas, valor, dataVencimento, status, vencida,
  statusEntrega, saldoAberto, valorInformado, saldoCobravel,
  saldo /* LIVRE: = saldoCobravel; travado: = saldoAberto */,
  bloqueada, codigoBloqueio, motivoBloqueio, avisos:[{codigo,texto}],
  jaEmRota /* true se bloqueada OU houver cobrança ativa: protege PWA antigo */, jaEmRotaEmbarque,
  cobrancaId /* PENDENTE que este usuário pode cobrar */ }
```
Sem `para`: qualquer cobrança ativa bloqueia (comportamento atual).
- `POST /embarque/:id`: resposta igual; `recusadas[]` ganha `codigo` e inclui id inexistente.
- `GET /minhas`: pendentes e trabalhadas ganham `especial, numeroExibicao, dataCompra, saldoCobravel, avisos`; novo `indisponiveis[]`.
- Cobrar: mesma resposta; erro `{error, codigo}` (400 validação, 403, 409 estado).

## Frontend
- Novo `frontend/src/components/cobranca/ListaTitulosPorCliente.jsx`: agrupa por `clienteId` (cabeçalho com nome, nº de notas livres e total); cada nota mostra `#N`/`ZZ#N`, compra, vencimento, "Vencida há N dias", saldo; travada em cinza com motivo, sem marcar; avisos como selo. Computador em linha, celular em cartão (375px sem rolagem lateral).
- `pages/Admin/Embarques/CobrancasCargaSection.jsx`: usa o componente com `para=carga` (marcar várias, rodapé com quantidade e total); na tabela da carga, selo "Não cobrar: motivo" quando `situacaoTitulo` não for LIVRE.
- `pages/Motorista/Entregas/CobrancasRotaAba.jsx`: usa o componente com `para=cobrar` (botão Cobrar por nota; com `cobrancaId` cobra por ele); pendentes e "Registradas hoje" mostram número e compra; modal usa `saldoCobravel` e mostra o aviso de boleto ativo; `indisponiveis` aparece como "Não precisa cobrar" com motivo.
- `services/cobrancasRotaService.js`: `buscarParcelasAbertas(q, {para, clienteId})`.
- Novidade `frontend/public/novidade-<slug>.html` + topo de `novidades.json` (regras em `docs/regras/novidades-e-manual.md`).

## Consumidores a não quebrar
`teste-baixa-especial-ledger.js` (busca ~454; avulsa/baixa ~1400-1445; limpeza ~1629; com mockPrisma, stubar `$queryRaw`); `DetalhesCargaModal` usa a seção; `caixa.js`, `caixaConferenciaService`, `embarquesMapa.js` leem `CobrancaRota` (não mudar). Rotas `cobrancas-rota` já são bloqueadas para o agente; não criar rota sob `/api/caixa` ou `/api/contas-receber`.

## Aceite
1. Buscar "elid": cancelado/excluído/bonificação não aparecem; número, compra e vencimento aparecem agrupados; especial com ZZ#.
2. Pix informado: cinza "Aguardando banco", não marca; POST direto recusa. Informado parcial: cobra só o resto.
3. Não entregue aparece com aviso. Caso #1335 aparece livre.
4. Cobrar/inserir por API parcela PAGO, CANCELADO ou de pedido cancelado: recusado.
5. Título pago depois de ir para a carga sai de pendentes e aparece marcado no escritório.
6. Duas chamadas simultâneas de avulsa e de inserir: uma só cobrança ativa.
7. Usuário sem permissão (perfil Producao): 403.
8. `npm test`, script de ledger (banco local) e `npm run build` passam.
