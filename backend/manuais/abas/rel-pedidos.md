---
aba: Relatório de Pedidos
rota: /relatorios/pedidos
permissao: pedidos (view) — vendedor vê os próprios; admin vê todos
---

# Relatório de Pedidos

## O que é

Relatório detalhado de pedidos com filtros avançados. Diferente da aba Pedidos (que é operacional), esta tela é focada em análise: você define o período, filtra por situação, tipo e vendedor, e exporta os dados para CSV. Cada pedido é exibido em uma linha expansível com todos os itens, flex por item, pagamentos na entrega e observações.

---

## O que dá pra fazer aqui

- Filtrar pedidos por período de criação, período de venda (pílulas com calendário), vendedor, status de envio, tipo (normal/especial), situação de faturamento, status de entrega e **flex (positivo/negativo/sem flex)**
- O menu de vendedor traz **também os vendedores inativos** (quem saiu da empresa), no fim da lista e marcados "(inativo)" — é assim que se levanta o que um ex-vendedor vendeu
- Buscar por nome do cliente ou CNPJ/CPF
- Ver resumo quantitativo no topo: total de pedidos, itens, valor e ticket médio
- Expandir um pedido para ver:
  - Dados gerais (condição, faturamento, canal, conta a receber, entrega)
  - Data de entrega (quando houver)
  - Pagamentos registrados na entrega (forma + valor)
  - Observações do pedido e da entrega
  - **Tabela de itens** com valor base, valor praticado e **flex gerado por item**
- Exportar o resultado em arquivo CSV (com BOM para abrir corretamente no Excel)

---

## Como fazer (passo a passo real)

### Gerar um relatório
1. Abra a aba Relatório de Pedidos
2. O painel de filtros abre automaticamente
3. Ajuste o período de **Data de criação** (padrão: **Este mês**) e, se quiser, o de **Data da venda** (padrão: **Todo o período**). Cada um é uma pílula `[‹] [Este mês ▾] [›]`: clique no meio, escolha um atalho (Hoje, Últimos 7/30 dias, Este mês, Este ano, Todo o período) ou, no calendário do menu, clique no **dia inicial** e depois no **dia final** — aplica na hora, sem campos De/Até. As setas ‹ › pulam o período inteiro. A escolha de atalho fica lembrada por usuário; **Limpar** volta aos dois padrões
4. Aplique outros filtros opcionais (vendedor, status, tipo, flex)
5. Clique em **Gerar Relatório**
6. Os pedidos aparecem em lista; o painel de filtros fecha

### Filtrar por flex
- No filtro **Flex**, escolha:
  - "Flex Negativo" → pedidos onde o vendedor deu desconto
  - "Flex Positivo" → pedidos com acréscimo
  - "Sem Flex" → pedidos com flex = 0

### Exportar para CSV
1. Gere o relatório
2. Clique no botão verde **CSV** no canto superior direito
3. O arquivo é baixado com separador `;` para funcionar no Excel brasileiro

### Ver os itens de um pedido com flex
- Clique na linha do pedido para expandir
- Na seção "Itens do Pedido" você vê valor base, valor praticado e flex gerado por cada item

---

## Colunas do CSV

| Coluna | Descrição |
|--------|-----------|
| Nº | Número do pedido (com prefixo ZZ se especial) |
| Data Criação / Venda | Datas do pedido |
| Cliente, CNPJ/CPF | Identificação do cliente |
| Vendedor | Nome do vendedor |
| Tipo | Normal ou Especial |
| Status | Status de envio |
| Faturamento | Situação de faturamento do pedido |
| Entrega | Status de entrega |
| Data Entrega | Data real da entrega (se registrada) |
| Condição Pgto | Condição de pagamento usada |
| Qtd Itens, Valor Total, Flex Total | Totais do pedido |
| Canal, Observações | Dados complementares |

---

## Permissões necessárias

| Permissão | Efeito |
|-----------|--------|
| `pedidos` (view) | Acessa o relatório |
| `pedidos.clientes = "todos"` ou `admin` | Pode filtrar por vendedor e ver pedidos de toda a equipe |

---

## Depende de / Interfere em

- **Pedidos** — os dados vêm da mesma base; este relatório é somente leitura
- **Entregas** — o campo "Status Entrega" e "Pagamentos na Entrega" vêm da baixa logística

---

## Arquivos no código

| Caminho | Papel |
|---------|-------|
| `frontend/src/pages/Relatorios/RelatorioPedidos.jsx` | Componente completo da aba |
| `backend/routes/pedidoRoutes.js` | Rota `GET /pedidos/relatorio` |
| `backend/controllers/pedidoController.js` | Função `relatorio` |

---

## Razão social e Fantasia (novo — 12/2026)
- Na lista (computador e celular) o cliente aparece com a **razão social** em destaque (igual à nota fiscal) e a **fantasia** logo abaixo, quando existe e é diferente.
- A **busca** por cliente acha pela **razão social OU pela fantasia** (sem se importar com acento ou maiúscula) ou pelo CNPJ/CPF.
- No **CSV** a coluna "Cliente" virou **duas colunas**: **"Razão social"** e **"Fantasia"** (a fantasia fica vazia quando é igual à razão ou não existe). As demais colunas seguem iguais.
