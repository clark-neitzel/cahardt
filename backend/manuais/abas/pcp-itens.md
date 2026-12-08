---
aba: Itens PCP (Subprodutos)
rota: /pcp/itens
permissao: pcp.itens
---

# Itens PCP (Subprodutos)

## O que é

Esta tela gerencia os **subprodutos** do PCP — itens intermediários fabricados internamente e usados como ingrediente em outras receitas. Exemplo: massa pré-preparada, recheio, cobertura.

Matérias-primas (MP), Produtos Acabados (PA) e Embalagens (EMB) **não são criados aqui**: eles vêm do cadastro de Produtos do sistema e são importados automaticamente quando você os usa pela primeira vez em uma receita.

## O que dá pra fazer aqui

- Ver a lista de itens do PCP (MP, SUB, PA, EMB — não é mais só subproduto) com estoque atual e mínimo (destaque vermelho quando abaixo do mínimo)
- Buscar por nome ou código
- Filtrar por status (ativos, inativos ou todos) e por **tipo** (09/2026 — antes a tela só listava SUB; agora dá para ver MP/PA/EMB também, o que inclui os itens **órfãos** — sem produto por trás — de qualquer tipo)
- Criar novo subproduto
- **(10/2026) Dados para a Etiqueta da Cozinha** no formulário do item (vale para qualquer item, inclusive os importados do cadastro de Produtos): **Validade refrigerado (dias)**, **Validade congelado (dias)** (de 1 a 730; vazio = sem prazo definido) e **Grupo na cozinha** (Recheio, Massa ou Outro). É isso que a tela **PCP → Etiquetas da Cozinha** usa para sugerir a data de validade e separar os itens nas abas Recheios/Massas/Outros. Itens criados digitando o nome direto na cozinha aparecem aqui com o selo **"Criado na cozinha"**, grupo Outro, e **não** entram no Estoque PCP
- Editar um subproduto existente
- Ativar ou desativar um subproduto
- **(Fase 6) Histórico de compras** no formulário do item: compras vindas das Notas Recebidas (fornecedor, nota, quantidade convertida, custo). O **custo unitário** do insumo é atualizado por média ponderada a cada compra conferida — é ele que alimenta o custo das receitas
- **(09/2026) Item "órfão" (sem produto por trás)**: a coluna/selo **"Produto"** mostra **"sem produto"** (âmbar) quando o item não está ligado a nenhum Produto do cadastro, e **"produto ✓"** (verde) quando está. Só o item órfão ganha as ações abaixo — item já ligado a produto não mostra esses botões (o produto é quem manda)
  - **Enviar para Produtos**: promove o item a um Produto de verdade — escolhe nome, **categoria** (obrigatória), categoria comercial e controle de estoque. Se a categoria for **Matéria-Prima ou Embalagem**, o item do PCP **continua ativo** e vira o espelho do produto novo (usado nas receitas normalmente). Qualquer outra categoria: o item do PCP é **inativado** e o **estoque dele NÃO é transferido sozinho** para o produto — o app avisa isso antes de confirmar
  - **Mudar tipo**: troca o tipo do item (MP/SUB/PA/EMB) — só funciona em item órfão que **não** seja um subproduto resultado de uma receita ativa (nesse caso o app recusa com a explicação: "é um subproduto de verdade, não dá para promover a produto")
  - **Excluir**: só aparece habilitado quando o item **nunca foi usado** (não é ingrediente nem resultado de receita, não tem ordem de produção, movimentação, compra ou de-para de fornecedor apontando para ele). Item em uso mostra o botão desabilitado — a alternativa é **Inativar**. Ação irreversível, pede confirmação

## Como fazer (passo a passo real)

### Criar um novo subproduto

1. Clique em **Novo Subproduto** (canto superior direito).
2. O sistema sugere um código automaticamente — você pode manter ou digitar outro.
3. Preencha os campos:
   - **Código**: identificação interna (obrigatório)
   - **Nome**: nome do subproduto (obrigatório)
   - **Tipo**: sempre "Subproduto" (SUB) — não é possível alterar nesta tela
   - **Unidade**: KG, UN, L, PCT, CX, G ou ML
   - **Custo Unitário**: valor por unidade (opcional, aceita 4 casas decimais)
   - **Estoque Mínimo**: quantidade mínima desejada em estoque (opcional, padrão 0)
   - **Descrição**: texto livre (opcional)
4. Clique em **Criar Subproduto**.

### Editar um subproduto

1. Na lista, clique no ícone de lápis ao lado do subproduto.
2. Altere os campos desejados.
3. Clique em **Salvar**.

> Se o item foi importado do cadastro de Produtos (tipos MP, PA ou EMB), os campos código, nome e unidade ficam bloqueados — dá para editar estoque mínimo, custo unitário, descrição, os dados da etiqueta da cozinha e, só em Matéria-Prima ou Embalagem, o **tipo** (ver abaixo).

### Trocar um item importado entre Matéria-Prima e Embalagem

1. Na lista, abra o item (ícone de lápis).
2. No campo **Tipo**, escolha **Matéria-Prima** ou **Embalagem**.
3. Clique em **Salvar**.

Vale só entre esses dois tipos: Produto Acabado e Subproduto continuam bloqueados. A troca **não muda a categoria do produto** no cadastro. Para que serve: o que está como **Embalagem** (saco, caixa, etiqueta, bolsa) **não é reduzido** na "receita sugerida" dos [Indicadores de Gestão](indicadores-gestao.md); o que está como Matéria-Prima entra na redução.

### Ativar ou desativar um subproduto

1. Na lista, clique no ícone de toggle (liga/desliga) ao lado do item.
2. O status muda imediatamente.
3. Itens inativos ficam esmaecidos na lista e não aparecem como opções ao criar receitas.

### Filtrar a lista

- **Busca**: pesquisa por nome ou código em tempo real.
- **Status**: dropdown para exibir Ativos / Inativos / Todos.
- **Os filtros ficam salvos por usuário**: a busca e o status escolhidos permanecem ao abrir um subproduto e voltar, e também ao sair e entrar de novo no sistema (neste mesmo aparelho). Para ver a lista inteira, limpe o campo de busca.

## Tipos de item no PCP

| Tipo | Sigla | Origem |
|------|-------|--------|
| Matéria-Prima | MP | Importado do cadastro de Produtos |
| Subproduto | SUB | Criado nesta tela |
| Produto Acabado | PA | Importado do cadastro de Produtos |
| Embalagem | EMB | Importado do cadastro de Produtos |

## Permissões necessárias

| Ação | Permissão |
|------|-----------|
| Ver a tela | `pcp.itens` |
| Criar, editar, ativar/desativar | `pcp.itens` |

Admin (`admin: true`) tem acesso sem precisar de `pcp.itens`.

## Depende de / Interfere em

- **Receitas**: subprodutos criados aqui aparecem como opção de "item produzido" e como ingredientes ao montar receitas.
- **Estoque PCP** (`/pcp/estoque`): cada subproduto tem saldo exibido lá. Ao finalizar uma ordem de produção, o estoque do subproduto produzido aumenta.
- **Produtos (cadastro geral)**: MP, PA e EMB são importados automaticamente na primeira vez que você os seleciona numa receita.

## Arquivos no código

| Caminho | Papel |
|---------|-------|
| `frontend/src/pages/PCP/ItensPcp.jsx` | Listagem com filtros, toggle ativo/inativo |
| `frontend/src/pages/PCP/ItemPcpForm.jsx` | Formulário de criação e edição |
| `frontend/src/services/pcpItemService.js` | Chamadas de API para itens PCP |
