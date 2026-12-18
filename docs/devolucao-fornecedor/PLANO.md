PLANO — NF-e de devolução a fornecedor. Porte: GRANDE.
Worktree: /Users/clarksonneitzel/Projetos/CA-Hardt-wt-devfornec (abaixo, caminhos relativos a ela). Nada foi alterado no projeto e nada foi emitido.

## 0. XML da Seara: encontrado, fixture ainda NÃO salva
Meu papel é somente leitura, então não criei o arquivo. Primeiro passo do dev-backend:
```
mkdir -p /Users/clarksonneitzel/Projetos/CA-Hardt-wt-devfornec/backend/tests/fixtures
cp "/Users/clarksonneitzel/Library/CloudStorage/GoogleDrive-clarksonneitzel@gmail.com/Meu Drive/Contabilidade/Envio Contabilidade/Dezembro 2026/XML de Dezembro/42261202914460043801550010015581131262243733 - Nota 1558113 - SEARA ALIMENTOS LTDA.xml" /Users/clarksonneitzel/Projetos/CA-Hardt-wt-devfornec/backend/tests/fixtures/nfe-seara-1558113.xml
```
É o nfeProc autorizado (cStat 100), 9.857 bytes. Os dados conferem com a especificação (CRT 3, uTrib KG, qTrib 180, vUnTrib 11.53, xCpl "CAMARA 5 A H", IBSCBS presente na origem). `.gitignore` não bloqueia `tests/fixtures`. Não precisou tocar em produção.

## 1. Divergências entre especificação e código
1. `aplicarRetornoFocus`, `EMITENTE`, `agoraBrasilia` e `obsEmUmaLinha` não são exportados de `focusNfeEmissaoService.js` (export na linha 1482). Só exportar. `getConfig` e `refItemLigada` já são.
2. `checkEmitir` não é exportado de `notasFiscaisRoutes.js:26`. Replicar em `notasEntrada.js`.
3. DANFE/XML não dá para reaproveitar como está. `/:id/danfe` exige admin, Notas Fiscais ou Fazer Devolução; `/:id/xml` exige admin ou Notas Fiscais (`notasFiscaisRoutes.js:426-431`). Quem só tem Notas Recebidas leva 403.
4. `PermissoesModal.jsx:1317` só mostra o toggle "Pode emitir notas" se o usuário tiver Notas Fiscais.
5. `registrarDeNotaApp` (`canhotoService.js:303`) faz `findUnique({id: nota.pedidoId})`; com null o Prisma lança. Precisa de guarda.
6. A tabela do modal precisa de impostos e saldo ANTES de digitar quantidade, e o detalhe da nota não tem impostos. O `GET devolucao-fornecedor` tem de devolver os itens da origem (contrato abaixo).
7. A especificação não prevê onde guardar as quantidades devolvidas. No modo `nunca` o payload não leva `numero_item_dfe_referenciado`, então não dá para calcular saldo por ele. Criar campo `devolucaoItens Json?`.
8. `tests/helpers/focusFalso.js` RECUSA emissão e cancelamento (422). Precisa ser estendido.
9. `valor_total`: o padrão do app é `valor_total = valor_produtos`. Aqui tem de ser produtos + ICMS-ST + IPI devolvido (+ FCP-ST), senão a SEFAZ recusa o total quando houver ST/IPI.
10. O botão de e-mail da nota não serve: `notaEmailService.js:92` só aceita ref `nf-<amb>-`, logo `nfdf-` dá 404 (bom, nada sai sozinho). A Seara pede o XML em NFESEARA@SEARA.COM.BR: envio manual após baixar o XML. Avisar o dono.
11. "Vínculo nos dois sentidos": a nota emitida não aparece em nenhuma outra tela (Notas Fiscais lista pedidos e devoluções de venda). O lugar é o detalhe da nota de origem.

Nomes de campo Focus para IPI devolvido, ST, redução de base, total de IPI devolvido e `indicador_intermediario`: não estão no código nem em `docs/focus-nfe-api.md`. O dev confirma na referência oficial de campos da Focus antes de usar.

## 2. Arquivos e ordem

### BACKEND
1. `backend/prisma/schema.prisma` (só aditivo):
```prisma
// NotaFiscalApp
pedidoId       String?      @map("pedido_id")
pedido         Pedido?      @relation(fields: [pedidoId], references: [id], onDelete: Restrict)
notaEntradaId  String?      @map("nota_entrada_id")
notaEntrada    NotaEntrada? @relation(fields: [notaEntradaId], references: [id], onDelete: Restrict)
criadoPorId    String?      @map("criado_por_id")
motivo         String?      @db.Text
devolucaoItens Json?        @map("devolucao_itens")  // [{numeroItem, quantidade}]
@@index([notaEntradaId])
// NotaEntrada: notasFiscaisApp NotaFiscalApp[]
```
O `onDelete: Restrict` é obrigatório: relação opcional sem ele vira SetNull e altera a FK existente.

2. NOVO `backend/services/nfeOrigemParser.js` (puro, `parseTagValue:false`): itens completos, ICMS = primeiro filho de `imposto.ICMS`, IPI (IPITrib/IPINT), ST, FCP, vDesc/vFrete/vOutro/vSeg, emitente com `xCpl` e IE, CNPJ do destinatário, `finNFe`. Não tocar em `parseProcNFe`.

3. `focusNfeEmissaoService.js`: só os 4 exports.

4. NOVO `backend/services/devolucaoFornecedorNfeService.js`: consultar/montarPrevia/emitir/consultarNota/cancelar.
 - `assertNaoAgente('NFE')` em emitir e cancelar.
 - Validações da especificação, mais: arquivo XML existe no disco (mensagem "anexe/reimporte"); destinatário do XML de origem é a Hardt (o app aceita nota em que não somos destinatário); bloquear origem com `finNFe=4` e chave `MANUAL-`; `numeroItem` não repetido; quantidade com até 4 casas.
 - Saldo: soma `devolucaoItens` de AUTORIZADO + PROCESSANDO da mesma nota E do mesmo ambiente.
 - Concorrência: se o último registro está ERRO, reusar a ref, tomando-o com `updateMany where {id, status:'ERRO'}` (count tem de ser 1). Senão criar `nfdf-<h|p>-<notaEntradaId>-<n+1>`; o `@unique` de ref barra o clique duplo (P2002 vira 409).
 - `focusNfe.emitir` lançou (timeout): deixar PROCESSANDO e orientar "Consultar". Na consulta, se Focus responde 404 e o registro tem mais de 5 min, marcar ERRO (senão trava a nota para sempre).
 - Cancelar: só aplicar retorno se `data.status === 'cancelado'`. `erro_cancelamento` passado por `aplicarRetornoFocus` viraria PROCESSANDO (`MAPA_STATUS`, linha 701).
 - `valor_unitario_tributavel`: copiar vUnTrib; se `|qTrib*vUnTrib - valor_bruto| > 0,01`, usar `valor_bruto/qTrib` (até 10 casas).
 - `presenca_comprador: 9` com indicador de intermediador 0; se a homologação recusar, fixar 0. Registrar o escolhido no doc.
 - Destinatário CPF: `indicador_ie 9` exige `consumidor_final: 1`.
 - Motivo passa por `obsEmUmaLinha` (tira `#` e quebras). Não enviar `email_destinatario` nem IBS/CBS.
 - Avisos na prévia (não bloqueiam): item sem ICMS destacado; ST (sugerir 5411/6411); CFOP de origem de bonificação/remessa (591x/5949); desconto/frete/outras na origem; FCP; `base x alíquota` diferente do vICMS da origem (diferimento, por exemplo); unidade tributável diferente.

5. `backend/routes/notasEntrada.js`: 5 rotas. `checkVerDevForn` = admin, Notas Recebidas ou Notas Fiscais (GET). `checkEmitirNF` = admin ou Pode_Emitir_NF (previa, emitir, consultar, cancelar). Nas rotas com `:notaId`, conferir `notaEntradaId === :id` e o tipo.

6. `backend/routes/notasFiscaisRoutes.js`:
 - `/:id/danfe` e `/:id/xml`: liberar também quem tem Notas Recebidas, SÓ quando `nota.tipo === 'DEVOLUCAO_FORNECEDOR'`.
 - `/xmls-zip` (linhas 354-362): incluir `notaEntrada.numero`, rótulo `devolucao-fornecedor`, nome `nfe-<n>-devolucao-fornecedor-entrada-<nº>.xml`. Hoje sairia como "venda".

7. `canhotoService.js:297`: `if (!nota.pedidoId) return null;` (cobre registrar, bipe por chave e por número).

8. `pendenciasService.js:310`: acrescentar `tipo: { not: 'DEVOLUCAO_FORNECEDOR' }`. Senão a rejeitada aparece como "#— · Cliente" apontando para Notas Fiscais.

9. Agente: em `config/agentePoliticaPadrao.js` (junto de `BLOQUEIO_SEFAZ`) adicionar `/^POST \/api\/notas-entrada\/[^/]+\/devolucao-fornecedor(\/.*)?$/`. Sem isso os POSTs caem em PEDE. Rótulos em `agenteRotulos.js`. Não classificar em `agenteClassificacao.js`. Incluir as 4 chaves POST na lista `SEFAZ` de `tests/agentePolitica.test.js:183`, senão o teste espera 202 e falha.

10. `tests/helpers/focusFalso.js`: sob env `FOCUS_FALSO_EMITIR=1`, POST `/v2/nfe` responde 202 processando, GET autorizado, DELETE cancelado. Padrão atual intacto.
11. NOVO `backend/tests/devolucaoFornecedorNfe.test.js` + fixture.
12. `docs/focus-nfe-api.md`, `manuais/abas/notas-recebidas.md`.

### FRONTEND
1. `services/notasEntradaService.js`: `devFornecedor`, `previaDevFornecedor`, `emitirDevFornecedor`, `consultarDevFornecedor`, `cancelarDevFornecedor`.
2. NOVO `pages/Financeiro/DevolucaoFornecedor.jsx` (botão, lista, modal; cards no celular; `SelectBusca` no CFOP).
3. `NotasRecebidasPage.jsx`: renderizar o componente UMA vez em `NotaExpandida` (linha 1279), abaixo de `ConferenciaNota`/`DetalheNota`. Colocar só no rodapé de um deles perde metade dos casos.
 - Visível só se tipo NFE e `temXml`. Botão: `hasPermission('Pode_Emitir_NF') && elegivel`.
 - DANFE/XML: copiar o padrão de `DevolucoesNfTab.jsx:179-215`.
 - Aviso fixo: estoque e contas a pagar continuam manuais.
4. `PermissoesModal.jsx:1317-1321`: mostrar o toggle também para quem tem Notas Recebidas e atualizar o texto.

### CONTRATO (igual para os dois devs)
Erro sempre `{ "error": "texto" }` com 400, 403, 404 ou 409. Números são number, nunca string (códigos fiscais são string).

Objeto `Devolucao`:
```json
{"id":"uuid","status":"PROCESSANDO|AUTORIZADO|ERRO|CANCELADO|DENEGADO","ambiente":"homologacao",
 "numero":null,"serie":null,"chave":null,"mensagemSefaz":null,"motivo":"...","cfop":"5201",
 "valorTotal":207.54,"itens":[{"numeroItem":1,"quantidade":1}],"criadoEm":"ISO","criadoPorNome":"..."}
```

`GET /api/notas-entrada/:id/devolucao-fornecedor` (200 mesmo quando inelegível, com `itens: []` se não houver XML)
```json
{"ambiente":"homologacao","elegivel":true,"motivoBloqueio":null,"emAndamento":false,
 "nota":{"id":"uuid","numero":"1558113","serie":"1","emissao":"ISO","chave":"44 posições",
   "fornecedor":{"nome":"...","documento":"02914460043801","ie":"260326259","municipio":"ITAJAI","uf":"SC"}},
 "cfop":{"padrao":"5201","opcoes":[{"valor":"5201","rotulo":"5201 - Compra para industrialização"},{"valor":"5202","rotulo":"5202 - Compra para comercialização"}]},
 "itens":[{"numeroItem":1,"codigo":"205388","descricao":"BANHA SUINA 18KG","unidade":"CX",
   "quantidade":10,"quantidadeDevolvida":0,"saldo":10,"valorUnitario":207.54,"valorTotal":2075.40,"cfopOrigem":"5102",
   "icms":{"origem":"0","cst":"00","csosn":null,"base":2075.40,"aliquota":12,"valor":249.05},"temSt":false,"temIpi":false}],
 "avisos":[],
 "devolucoes":[ /* Devolucao, mais nova primeiro */ ]}
```

`POST .../devolucao-fornecedor/previa`
```json
{"itens":[{"numeroItem":1,"quantidade":1}],"cfop":"5201","motivo":"opcional na prévia"}
```
200:
```json
{"ambiente":"homologacao","cfop":"5201",
 "itens":[{"numeroItem":1,"codigo":"205388","descricao":"...","unidade":"CX","quantidade":1,"valorUnitario":207.54,"valorProdutos":207.54,
   "unidadeTributavel":"KG","quantidadeTributavel":18,"csosn":"900","baseIcms":207.54,"aliquotaIcms":12,"valorIcms":24.90,
   "baseIcmsSt":0,"valorIcmsSt":0,"valorIpiDevolvido":0}],
 "totais":{"valorProdutos":207.54,"baseIcms":207.54,"valorIcms":24.90,"baseIcmsSt":0,"valorIcmsSt":0,"valorIpiDevolvido":0,"valorNota":207.54},
 "informacoesComplementares":["linha 1","linha 2"],
 "avisos":["..."],
 "payload":{ }}
```
`cfop` omitido = padrão. Aceitos: 5201/5202 (SC) ou 6201/6202 (fora); outro valor dá 400.

`POST .../devolucao-fornecedor/emitir`
```json
{"itens":[{"numeroItem":1,"quantidade":1}],"cfop":"5201","motivo":"obrigatório, 3 a 200 caracteres","ambienteEsperado":"homologacao"}
```
200 `{"ok":true,"devolucao":{}}`. 409 se há PROCESSANDO ou se `ambienteEsperado` difere do servidor. 400 em validação ou recusa da Focus (registro fica ERRO). A tela recarrega o GET após qualquer resposta.

`POST .../devolucao-fornecedor/:notaId/consultar` (corpo vazio) responde `{"ok":true,"devolucao":{}}`.
`POST .../devolucao-fornecedor/:notaId/cancelar` com `{"justificativa":"15 a 255"}` responde igual.

## 3. Riscos

### Tudo que hoje assume `pedidoId` preenchido (grep em todo o backend)
Precisam mudar: `canhotoService.js:303` (lança), `notasFiscaisRoutes.js:361-362` (rótulo "venda"), `pendenciasService.js:305-340`.

Verificados e seguros:
- `focusNfeEmissaoService.js:661` (`marcarPedidoFaturado` sai se tipo diferente de VENDA), `:827-836` (filtro `pedido:{}` exclui sem pedido), `:1461` (só BONIFICACAO), `:965` (devolução de venda).
- `consultarPresas`/`consultarAtualizar` e webhook: funcionam com a nota nova.
- `canhotoService.js:827` (filtra por pedido), `:855` (vem desse filtro); `canhotoService` grava `CanhotoNota.pedidoId` obrigatório, nunca alcançado após a guarda.
- `conferenciaCargaService.js:137-142` (testa `nota?.pedidoId`).
- `boletoAutoService.js:143-154` (tipo VENDA).
- `contaAzulService.js:1122-1126` e `:1371-1375`: o Set passa a conter null, mas só usa `.has(id)` (1209, 1435, 1449).
- `notaEmailService.js:83-156` (barrado pelo prefixo da ref antes de usar `pedidoId`).
- `contabilidadeRoutes.js:1151` (só tipo DEVOLUCAO: a devolução a fornecedor NÃO entra no CSV 07, o que é correto para faturamento; informar a contabilidade).
- `caixa.js:511`, `pedidoHistoricoService`, `devolucaoService.js:216`, `devolucaoElegibilidadeService.js:103`, `pedidoController.js` (1285, 1372, 2242, 2296), `reciboEspecialPdf`, `pedidoService.js:1282`: todos por pedido ou ref.
- `adminExec.js` (750-804, 10905, 10948, 11071, 11122, 11137, 11520, 11551): diagnósticos, com `?.` ou filtro por tipo/pedido.
- Frontend: os `tipo !== 'DEVOLUCAO'` (ListaPedidos, ImpressaoPedido, linhaDoTempo) só veem notas vindas de um pedido.
- O pacote do mês da contabilidade só leva o XML de saída que já estiver em `uploads/xml-nfe` (igual às demais notas; baixar DANFE ou o ZIP popula o cache).

### Banco e publicação
- `db push` sem `--accept-data-loss` aceita: soltar NOT NULL e adicionar colunas/índice.
- Rollback depois de existir nota sem pedido: reverter o schema faz o push falhar e o servidor não sobe. Em rollback, reverter só o código e manter o schema.
- O banco `hardt_local` é compartilhado com outras sessões. Se este worktree fizer push nele, `npm start` de outra branch recusa subir (teria de apagar coluna com dados). Usar banco próprio (`hardt_devfornec`, cópia do `hardt_local`).

### Fiscais e operacionais
- Soma de parciais pode diferir centavos do total (10 x 24,90 = 249,00 contra 249,05). É consequência da fórmula definida; não "corrigir" sozinho.
- Nota de origem CONFERIDA cancelada depois pelo fornecedor continua CONFERIDA (`sefazDfeService.js:451`); quem barra é a SEFAZ.
- Agente: o GET novo fica liberado por leitura (família notas-entrada); os POSTs bloqueados.

## 4. Critérios de aceite
1. Prévia Seara 1 CX: 207,54 / base 207,54 / 12% / ICMS 24,90 / 18 KG. 10 CX: 2.075,40 / 2.075,40 / 249,05.
2. Payload: `tipo_documento 1`, `finalidade_emissao 4`, `local_destino 1`, CFOP 5201, CSOSN 900, PIS/COFINS 99, pagamento 90, frete 9, destinatário Seara com IE e complemento, nenhum campo `ibs*`/`cbs*`/IPI, sem a frase de 3,82%.
3. Referência da origem SÓ no cabeçalho (decisão 18/12/2026: por item é recusado com 321 na homologação), jamais os dois.
4. Bloqueia: acima do saldo (inclusive somando PROCESSANDO), sem XML, NFS-e, CANCELADA/RECUSADA/IGNORADA, destinatário diferente da Hardt.
5. Clique duplo gera um só registro e uma só chamada à Focus. ERRO permite reemitir; cancelada devolve o saldo.
6. Permissões: sem Pode_Emitir_NF não vê o botão e leva 403 no POST; com Notas Recebidas sem Notas Fiscais abre DANFE/XML da devolução e continua 403 nas demais notas.
7. Agente recebe 403 AGENTE_BLOQUEADO nos 4 POSTs.
8. Nota nova não cria canhoto, não fatura pedido, não envia e-mail, não mexe em estoque nem contas a pagar; entra no ZIP de XMLs com o rótulo próprio.
9. `npm test` verde; `scripts/teste-nf-devolucao-bonificacao.js`, `teste-nf-bonificacao.js` e `snapshot-ncm-devolucao.js` sem mudança de payload; `npm run build` verde.
10. Tela em 375px sem rolagem lateral.
11. Revisor: diff em `focusNfeEmissaoService.js` é só export; `ModalDevolucao` e `ListaDevolucoes` intocados; schema só aditivo.
12. Nada na `main` antes de homologação autorizada e XML validado pela contabilidade.

## 5. Como testar

### Preparação (o worktree não tem `.env` nem `node_modules`)
- `npm install` em backend e frontend.
- Copiar `backend/.env` de `/Users/clarksonneitzel/Projetos/CA-Hardt`, apontar `DATABASE_URL` para o banco próprio e fixar `FOCUS_NFE_AMBIENTE=homologacao`. Esse `.env` tem só o token Focus de homologação; não acrescentar o de produção.
- A nota da Seara não está no banco local (há 5 notas). Importar a fixture por Notas Recebidas, "Importar XML". Não há certificado ativo local, então nada vai à SEFAZ por essa via.
- QA na tela: backend com `-r ./tests/helpers/focusFalso.js` e `FOCUS_FALSO_EMITIR=1`.

### Homologação Focus (só com autorização do dono; nada emitido agora)
- Token de homologação testado só com leitura (`GET https://homologacao.focusnfe.com.br/v2/nfe/diag-ref-inexistente` = 404 `nao_encontrado`): autentica.
- A empresa já autorizou notas em homologação (NF 5018 a 5028 em 17/11), série 1, numeração controlada pela Focus. Não conferi a configuração atual da empresa (exige o token de conta, que só existe em produção). Se vier "Duplicidade de NF-e", há o ajuste descrito em `docs/focus-nfe-api.md`.
- Possível impedimento, ainda não verificado: a origem é uma chave de PRODUÇÃO, que a SEFAZ de homologação pode não encontrar. As provas anteriores referenciaram notas emitidas em homologação. Se recusar, levar a mensagem exata ao dono; não criar contorno no código.
- Sem webhook em localhost: usar "Consultar" ou o worker (5 min). Cancelar as notas de teste em até 24h.

## O que NÃO fazer
- Não usar ambiente/token de produção, nem `npm start` apontando para o `hardt_local` compartilhado.
- Não criar `Devolucao` nem passar por `emitirDevolucao` (fluxo protegido do Caixa).
- Não alterar `parseProcNFe` nem os payloads existentes.
- Não usar Cliente/Fornecedor como endereço do destinatário.
- Não mexer em estoque nem contas a pagar.

Depois da liberação (fora desta entrega): página de novidade e `novidades.json`, conforme o CLAUDE.md.
