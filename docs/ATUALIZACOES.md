# Atualizações do CA-Hardt

Registro de cada mudança relevante (mais recente primeiro). Cada PR acrescenta a sua entrada aqui, no mesmo PR.

## 28/11/2026 — Produto acabado e demanda pendente na rota de estoque do Luke

**Por quê:** a Josi avalia o que produzir pelos produtos acabados e pela demanda dos pedidos, não pelo estoque mínimo.

**O que foi acrescentado**
- Filtro `?somenteAcabados=true`: só produtos com categoria de estoque "Produto Acabado" (o mesmo rótulo da tela Posição). Não usa o item de PCP (`ItemPcp.tipo = PA`).
- Campos em cada item: `demandaPendente` (igual a `estoqueReservado`: soma das quantidades em pedidos com status ABERTO, ENVIAR, SINCRONIZANDO ou ERRO) e `faltaProduzir` (`max(0, demandaPendente − estoqueTotal)`).

**Removido:** nada. **Mudado:** `agenteEstoqueService.js` (filtro e dois campos) e os testes de estoque. **Mantido:** a rota, a autenticação, a ordem (menor saldo primeiro) e os demais filtros. Sem migração e sem variável de ambiente nova.

## 28/11/2026 — Estoque só leitura para o Luke (`GET /api/agente/v1/estoque`)

**Por quê:** a Josiane perguntou ao Luke, no chat interno, qual produto estava com o estoque mais baixo e ele não conseguiu responder pelo caminho próprio do agente (`/api/agente/v1` só tinha rotas de conta/solicitação/chat).

**O que foi acrescentado**
- `GET /api/agente/v1/estoque` — lista produtos com `saldo` (estoque disponível = total − reservado), `estoqueTotal`, `estoqueReservado`, `estoqueMinimo`, `unidade`, `categoria`, `abaixoMinimo` e `ativo`. Ordem padrão: menor saldo primeiro.
  - Filtros: `?busca=` (nome ou código), `?abaixoMinimo=true`, `?limite=` (padrão 50, máximo 500), `?categoria=`, `?incluirInativos=true` (por padrão só ativos).
  - Resposta: `{ total, retornados, ordenacao, itens: [...] }`. `total` ignora o limite.
- `GET /api/agente/v1/estoque/:chave` — um produto, pelo id ou pelo código (404 se não existir ou se a permissão de estoque do agente não alcançar a categoria).
- `services/agenteEstoqueService.js` — só `prisma.produto.findMany`; nenhuma escrita. Mesma visibilidade da tela Posição (permissão de estoque por categoria).
- Rótulos em `config/agenteRotulos.js` para a tela Permissões da API.
- Testes: `tests/agenteEstoque.test.js` (rota, filtros, permissões, escrita barrada, 401) e ajuste da matriz em `tests/agentePolitica.test.js` (a rota nova entra no catálogo como leitura LIBERADA).

**Política:** todo `GET` de `/api/agente/v1` já é LIBERADO para o agente (regra "sempre liberado"), então a rota nova não pede autorização e nenhuma exceção do dono foi alterada. Escrita (`POST/PUT/DELETE/PATCH`) em `/estoque` segue barrada.

**Removido:** nada. **Mudado:** só o teste da matriz (inclui a rota nova) e os rótulos. **Mantido:** todas as rotas e a autenticação do agente, a política padrão, as rotas `/api/estoque/*` e a tela Posição, sem migração de banco e sem variável de ambiente nova.
