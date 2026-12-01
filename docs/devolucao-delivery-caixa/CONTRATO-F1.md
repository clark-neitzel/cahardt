# Contrato Fase 0 + 1 (botão Devolver em Pedidos) — front e back seguem ESTE texto

Dono aprovou em 30/11/2026 ("ok pode fazer") o preview.html e:
P1 = pedido já entregue pelo motorista PODE devolver pelo botão (bloqueia só o que está na rua).
P2 = só escritório/gerência (permissão nova, nasce desligada).
P3 = quem marca Entregue recebendo dinheiro ganha acesso ao Caixa (Fase 2, não agora).

## Permissão
`Pode_Devolver_Pelo_Pedido`. Caminho novo exige `admin || (Pode_Devolver_Pelo_Pedido && Pode_Fazer_Devolucao)`.
"Caminho novo" = pedido cujo statusEntrega NÃO é ENTREGUE_PARCIAL nem DEVOLVIDO (decidido pelo servidor pelo estado, nunca por flag do cliente).
Fluxo do Caixa (PARCIAL/DEVOLVIDO) continua igual, só com Pode_Fazer_Devolucao.
Sem `permissoes.pedidos.clientes === 'todos'` (e não admin): só pedidos do próprio vendedor.

## GET /api/devolucoes/elegibilidade/:pedidoId
Autorização: admin || Pode_Fazer_Devolucao (403 senão). Pedido inexistente: 404 {error}.
200:
```json
{
  "pode": true,
  "motivo": null,
  "somenteTotal": true,
  "entregue": false,
  "geraNota": true,
  "avisos": [ { "tipo": "NOTA", "texto": "..." } ],
  "pedido": { "id": "", "numero": 4239, "especial": false, "bonificacao": false, "clienteNome": "", "statusEntrega": "PENDENTE", "valorTotal": 205.0 }
}
```
- `pode=false` -> `motivo` é texto leigo pronto para exibir. HTTP 200.
- `tipo` dos avisos: NOTA | CREDITO | COBRANCA | INFO. `texto` pronto para exibir.
- `geraNota=true` -> depois de registrar, o front chama `POST /notas-fiscais/emitir-devolucao/:id` (inclui bonificação com NF autorizada). Especial: false. Pedido normal sem chave de nota: false + aviso NOTA.

## Registro
Rotas existentes: POST /api/devolucoes/especial (especial e bonificação) e POST /api/devolucoes/conta-azul (normal, multipart), mesmos campos de hoje.
O front envia a lista completa de itens como hoje. Quando somenteTotal, o servidor ignora quantidades parciais: se o enviado não for o total, responde 400 {error}; se for, monta a devolução linha a linha de pedido.itens (inclusive produto repetido).
Resposta igual à de hoje (inclui `creditoAoCliente`, `cobrancasCanceladas` quando houver).

## Mostrar o botão (front)
`(admin || (Pode_Devolver_Pelo_Pedido && Pode_Fazer_Devolucao)) && !cancelado && !devolucaoFinalizada && situacaoCA === 'FATURADO' && !(embarqueId && (statusEntrega||'PENDENTE') === 'PENDENTE')`
No detalhe: bloqueado aparece apagado com o motivo (como no preview); no cartão não aparece.
A lista de Pedidos precisa trazer embarqueId, statusEntrega, devolucaoFinalizada (backend confere o select).

## DANFE de pedido sem nota (Fase 0)
Só muda o texto do erro (status 400 igual).

## Ajustes do backend na implementação (30/11) — valem junto com o texto acima
- GET elegibilidade: pedido de OUTRO vendedor no caminho novo responde **403 {error}** (não 200 pode=false), para não entregar nome/valor. Falta da permissão nova continua 200 com `pode=false`.
- `pedido` da resposta ganhou `valorFrete` (campo extra; a taxa não entra na devolução e já vem como aviso INFO).
- `somenteTotal=true` também vem para pedido DEVOLVIDO (a tela trava), mas o servidor só **exige** o total no caminho novo (fluxo do Caixa inalterado).
- No fluxo do Caixa (PARCIAL/DEVOLVIDO) a elegibilidade só bloqueia devolução já finalizada, igual ao POST.
- Motivos extras de `pode=false` no caminho novo: dinheiro/Pix/cartão da entrega sem baixa no Caixa; aguardando Conciliação.
- POST: permissão/escopo = **403**; demais recusas = 400. No caminho novo, especial/bonificação só por `/especial` e pedido normal só por `/conta-azul` (400 se trocado).
- POST reverter: resposta ganhou `aviso` (boleto/PIX cancelado não é recriado).


## Rodada 2 (correções de QA + revisor) — vale sobre o texto acima
- Itens do POST: `[{ itemId, produtoId, quantidade }]`. `itemId` = id da linha do pedido (opcional, para compatibilidade). Com itemId: preço e limite são os DA LINHA. Sem itemId: o servidor distribui a quantidade pelas linhas daquele produto, na ordem, e recusa (400) acima da soma. "Total" exige igualdade, nunca ">=".
- Resposta do POST ganha `alertas: string[]` (texto pronto): falha ao cancelar boleto/PIX no Asaas ("cancele manualmente"), e saldo que ficou sem cobrança ("Sobram R$ X a cobrar: gere um novo boleto/PIX"). O front mostra cada um em aviso que não some rápido.
- Elegibilidade: nota de venda PROCESSANDO => pode=false ("aguarde o retorno da SEFAZ").
- Botão no front também exclui statusEnvio EXCLUIDO.
