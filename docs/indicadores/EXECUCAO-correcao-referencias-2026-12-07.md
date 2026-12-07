# Execução da correção de referências de compras — 07/12/2026

Plano: `PLANO-correcao-referencias-compras.md`. Código: commit `ac9aa77f`.
Executada em produção em 07/12/2026, ~09h15–09h25, pelo `/api/admin-exec/correcao-referencias-compras` (dry=1 antes de cada gravação; zero abortos em todos os passos).

## Ponto de restauração

- **Backup do banco antes da execução:** `banco-2026-12-07-0917.dump` (29,2 MB), gerado por `backup-executar?tipo=banco`.
- **Retratos "antes" por nota:** 25 arquivos em `backend/uploads/correcao-referencias/` (volume persistente), confirmados pelo dry da reversão (`notasComRetrato: 25`) — inclusive após um deploy posterior.
- **Desfazer:** `reverter=1&passo=todos&grupo=todos` (tudo-ou-nada; dry=1 primeiro).

## Resultado por passo (tudo conferido contra o ensaio local)

| Passo | Resultado |
|---|---|
| notas grupo calabresa | NF 252383 → LINGUICA CALABRESA KG; custo 17,17 → **17,23** |
| notas grupo gordura | 5 NFs + reprocesso da 705664; unidade `bld`→`KG`; fator 14,5; custo 41,67 → **11,04**/kg; saldo 280 → 482,5 |
| notas grupo leite | 2 NFs (SC×25) → LEITE PO INTEG INST KG; custo nulo → **18,34** |
| notas grupo empanar | 8 NFs Multsoy → FARINHA PARA EMPANAR KG; custo 8,14 → **9,56**; saldo 360,69 → 2.460,69 |
| notas grupo tipo1 | 9 NFs (Maletti + MP-022; a 729600 já viera no grupo gordura) → FARINHA TRIGO TIPO 1; custo → **3,10**; MP-022 saldo → 0 |
| vinculos | 8 vínculos de fornecedor apontados aos destinos (nenhum fora do plano) |
| unidade-itempcp | ItemPcp dos 4 alvos → KG |
| espelho-custo | Ficha lê 3,10 / 9,56 / 18,34 / 17,23 |
| zerar-residuos | 5 origens zeradas por inventário (100 / 30 / 225 / 750 / 250) |
| inativar-origens | 7 cadastros duplicados inativados (6 Produtos + MP-022) |
| recategorizar | 98 produtos; estoque e custo intocados (`estoqueECustoIntocados: true`) |

## Verificação final (Fase 7)

- Dry completo depois da execução: **nada a fazer** em todos os passos (idempotência confirmada).
- `estoque-reconciliacao`: 51 inconsistências, **todas pré-existentes** (50 em produto acabado, sem relação; a da FARINHA TRIGO TIPO 1 — 11.615 kg — já existia antes, mesma diferença recalculada com os números pré-correção; é o estoque fantasma que a contagem física da Fase 4 resolve).
- Alertas `CUSTO_BAIXO` nas notas de gordura eram esperados (R12 do plano): o preço por balde virou preço por kg.

## Pendências (fora deste runbook)

1. **Fase 4 — contagem física** dos 5 insumos (farinha tipo 1, empanar, leite pó, calabresa, gordura) pela equipe + inventário com `recalcularCusto:true`. É o que transforma custo médio sobre saldo inflado em custo real (tipo 1 deve subir de ~3,10 para ~3,5–3,7).
2. **37 órfãos do PCP** (decisão D3 adiada pelo dono).
3. Recalcular a margem real dos produtos e refazer o plano dos +R$ 40k de janeiro.
