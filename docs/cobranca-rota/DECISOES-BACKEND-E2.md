# Entrega 2 — decisões do backend que o contrato não fixa (dev-backend, 01/12/2026)

> Para o dev-frontend: tudo o que está fora do contrato do `PLANO-ENTREGA-2.md` e que o backend decidiu fica aqui. Nomes do contrato NÃO mudaram.

## Contrato de `POST /api/cobrancas-rota/receber`
1. **Erros 400 além dos três do contrato**: lista de notas vazia, com mais de 30, repetida ou sem texto, e `clienteId` ausente.
   - `parcelaIds` inválido (vazio, >30, repetido, item que não é texto) → `400 PARCELAS_INVALIDAS`.
   - `clienteId` ausente ou diferente do cliente de alguma nota → `400 CLIENTE_DIVERGENTE`.
   - `valor` ausente, <= 0 (depois de arredondar para centavos) ou MAIOR que a soma do que dá para cobrar → `400 VALOR_INVALIDO` (a mensagem diz qual dos dois casos). O limite é a soma de `saldoCobravel` das notas LIVRES do lote.
2. **`TITULO_INDISPONIVEL`** devolve `{ error, codigo:'TITULO_INDISPONIVEL', itens:[{ parcelaId, numeroExibicao, numeroParcela, codigo, motivo }] }`. Uma nota que não existe entra com `codigo:'PARCELA_NAO_ENCONTRADA'`. Nada é gravado.
3. **`JA_REGISTRADO`** (409) também traz `itens` (as notas que já têm cobrança registrada) para a tela poder mostrar quais.
4. **`saldoRestante`** de cada item = `saldoCobravel` da nota − `valorAplicado` (o que ainda falta cobrar; já desconta o que está "informado, aguardando banco").
5. **Ordem da alocação**: vencimento, data da compra (`pedido.dataVenda`), número da parcela, id — em centavos inteiros. Nota que não recebe nenhum centavo não é gravada e vai em `naoAplicadas`.
6. **Aviso `CAIXA_CONFERIDO`** só sai quando a forma é **Dinheiro** (é o único que muda o "a prestar" e derruba a conferência). Pix/Cartão/Outro não geram esse aviso. Texto único por requisição.
7. **Aviso `BOLETO_ATIVO`**: um só aviso por requisição, listando as notas que RECEBERAM valor e têm boleto vivo; o texto explica que, se a nota quitar, o Caixa cancela o boleto na baixa, e que se ficar parcial o boleto continua ativo (conferido em `caixa.js`: o cancelamento só roda quando a parcela fica PAGO).
8. **`observacao`** é cortada em 500 caracteres.
9. **Repetido** (`repetido:true`, 200): todas as cobranças COBRADA já existentes entre as notas marcadas são deste usuário, de hoje, mesma forma, e a soma de `valorCobrado` = `valor`. O 200 devolve os mesmos `itens` da primeira vez (sem gravar nada). Qualquer outra sobreposição com COBRADA (de outra pessoa, outro dia, outra forma, outro valor) = `409 JA_REGISTRADO`. Cobrança já BAIXADA não conta como repetição (a nota deixou de estar travada).
10. **Admin cobrando nota pendurada na carga de outro motorista**: segue o que `/avulsa/cobrar` já faz (atualiza a cobrança pendente existente, `cobradoPorId` = o admin). Para o motorista comum a nota de carga alheia continua travada (`EM_CARGA`).

## Regra `ENTREGA_DA_MINHA_CARGA` (nova, em `tituloCobravelService`)
- Vale no contexto COBRAR (busca `para=cobrar`, `/receber`, `/avulsa/cobrar`, `/:id/cobrar`, `/minhas`, `clientes-devendo`), e só quando o pedido do título está com `statusEntrega='PENDENTE'` **e** numa carga cujo `responsavelId` é o usuário que está cobrando. Vira `TRAVADO` / `ENTREGA_DA_MINHA_CARGA`, motivo "Este pedido ainda vai ser entregue por você: o pagamento entra no fechamento da entrega, não aqui."
- Posição: logo depois da regra 10 (carga de outro motorista). Valem antes dela JA_COBRADA/AGUARDANDO_BANCO/PAGO_ASAAS.
- Vale também para admin que é o responsável da carga (a dupla contagem seria a mesma).
- Pedido pendente SEM carga (Delivery/balcão) NÃO é travado: o plano fala de "carga dele".
- O aviso `NAO_ENTREGUE` continua para pedido pendente de carga de outro motorista ou sem carga.

## Caixa fechado
- Função nova `caixaConferenciaService.situacaoDoCaixaParaLancar(vendedorId, dataISO, { cfg, db })` → `{ fechado, status, dinheiroConferido, dataCaixa }`. Independe da chave `caixa_conferencia`. `cfg` é lido (`caixaConferenciaConfig.get()`) FORA da transação; `db` pode ser o `tx`. Sem linha de caixa = aberto.
- Desfazer COBRADA com caixa fechado: `409 CAIXA_FECHADO`, mensagem diz de quem é o caixa e a data. Desfazer NAO_COBRADA não checa.
- `GET /minhas` → `caixa: { fechado, status, mensagem }` do usuário LOGADO (mesmo vendo a rota de outro motorista). `mensagem` é `null` quando aberto. `status` é `'ABERTO'` quando não há linha.
- `POST /caixa/cobrancas-rota/baixar` NÃO foi alterado (a baixa continua só no Caixa).

## Guardas da Entrega 1 (excluir da carga / "não consegui cobrar")
- Passam a rodar em transação com `travarParcelas`. Cobrança que deixou de ser PENDENTE entre a leitura e a gravação → `409 JA_REGISTRADA` (`DELETE /:id` antes respondia 400 nesse caso; agora 409 também no caso "já estava trabalhada").

## `GET /api/cobrancas-rota/clientes-devendo?ids=a,b,c`
- Só devolve chave para cliente que tem pelo menos 1 título LIVRE (cliente sem nota cobrável não aparece no objeto). `ids` repetidos são ignorados; mais de 100 → `400 PARAMETRO_INVALIDO`.
- `total` = soma de `saldoCobravel`; `vencidas`/`totalVencido` usam a mesma régua de data de calendário da busca (vence hoje ainda não está vencida).

## Outros detalhes
- `POST /avulsa/cobrar` e `POST /:id/cobrar` também recusam com `409 CAIXA_FECHADO` (mesma regra do `/receber`). A tela antiga "Cobrar um título" some, mas a API continua valendo para o app antigo em cache.
- Códigos de "mudou no meio": `/receber` usa `JA_REGISTRADO` (contrato); excluir, "não consegui cobrar", cobrar e desfazer seguem com o `JA_REGISTRADA` que já existia. O front deve tratar os dois como "atualize a lista".
- `GET /parcelas-abertas?para=cobrar` passa a devolver `ENTREGA_DA_MINHA_CARGA` como `codigoBloqueio`/`motivoBloqueio` (nota travada, `bloqueada:true`); `para=carga` (escritório) não é afetado.
- `GET /minhas`: título de pedido pendente da própria carga que estava em `pendentes` passa para `indisponiveis` (com o novo código).
