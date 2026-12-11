# Pedidos Online

**Rota:** `/pedidos-online` (aba escolhida via `?aba=site` ou `?aba=kit-festa`, lembrada por usuário)
**Permissão:** `admin` ou `kitFesta` (mesma dos dois canais).

Casca de navegação criada em 09/2026 (plano de navegação/design): antes o Site (Congelados) e o Kit
Festa eram duas entradas separadas no menu, embora sejam a mesma tarefa — uma fila de pedidos chegando
de fora que alguém precisa vincular a um cliente e virar pedido de verdade. Agora existe **uma única
entrada de menu**, "Pedidos Online", com uma aba para cada canal.

**Visual (14/09/2026):** a tela segue o mesmo desenho da aba de Pedidos — um único cabeçalho no topo
("Pedidos Online") com os botões **Abrir site** e **Copiar link do cliente** do canal escolhido à
direita; abaixo, as abas em "pasta" **Site (Congelados)** | **Kit Festa**; e logo abaixo as sub-abas do
canal (Pedidos, Produtos, Configurações no Site; Pedidos, Agenda, Produtos, Bairros, Cupons, Indicações,
Configurações no Kit Festa) como chips arredondados. Não há mais o segundo cabeçalho do canal dentro da tela.

**Isto é só casca visual — a lógica de negócio de cada canal não mudou em nada.** Catálogo, regras de
entrega, vínculo de cliente, conversão em pedido normal/especial/bonificação: tudo continua exatamente
como descrito nos manuais de cada canal.

- **Aba "Site (Congelados)"** → ver [site-congelados.md](site-congelados.md) para o funcionamento completo.
- **Aba "Kit Festa"** → ver [kit-festa.md](kit-festa.md) para o funcionamento completo.

## Compatibilidade com links/favoritos antigos

As rotas antigas continuam no ar como **redirecionamento automático**:
- `/site-admin` → `/pedidos-online?aba=site`
- `/kit-festa-admin` → `/pedidos-online?aba=kit-festa`

Um favorito do menu salvo apontando para `/site-admin` ou `/kit-festa-admin` continua levando à aba
certa dentro de Pedidos Online.

## Como abrir cada aba

1. No menu, clique em **Pedidos Online**.
2. Logo abaixo do título, escolha a aba **Site (Congelados)** ou **Kit Festa**; os botões "Abrir site" e
   "Copiar link do cliente" no cabeçalho passam a valer para o canal escolhido.
3. A última aba escolhida fica lembrada (por usuário) na próxima vez que a tela for aberta, a não ser
   que o link usado já traga `?aba=...` explícito (caso dos redirects acima).

## Informações acrescentadas ao pedido (12/2026)
Quando a **Ana** (WhatsApp) acrescenta uma informação a um pedido que ainda está na fila — ou a equipe acrescenta ao pedido já gerado —, a linha da fila mostra o selo **"N informações"** e o detalhe mostra todas numa faixa amarela, com autor e hora, **antes de aprovar**. Ao aprovar, elas continuam aparecendo no pedido gerado (aba Pedidos), sem duplicar. Na fila é só leitura; a equipe acrescenta pelos Detalhes do pedido na aba **Pedidos** (depois de aprovado). São internas: não saem na nota, no recibo nem vão ao cliente. Pedido recusado ou cancelado não aceita mais. Vale para as duas abas (Site e Kit Festa).

## Local de entrega: cliente com outra loja (novo — 12/2026)
Vale para a aba **Site (Congelados)** e para o pedido que a **Ana** fecha no WhatsApp, quando o cliente tem uma **outra loja para entrega** (Clientes → "Outra loja para entrega"). Cliente sem outra loja: nada muda.
- **Quando o robô da Ana estiver atualizado para isso**, ela pergunta onde entregar (outra loja, endereço do cadastro ou outro endereço com cidade) e leva a escolha junto com o pedido. **Enquanto o robô não for atualizado, o pedido dela chega sem escolha e fica "Falta escolher o local"** (próximo item). Com a escolha vinda da Ana, na aprovação ela **já vira o local de entrega do pedido** (aba Pedidos mostra a faixa laranja `OUTRA LOJA: …`).
- **Pedido sem escolha** (site ou Ana antiga) de cliente com outra loja: ao **Aprovar**, o pedido nasce com a faixa vermelha **"Falta escolher o local"** — **a aprovação segue normal**, mas o pedido **não entra em carga** até alguém escolher (em Pedidos, botão **Escolher local**; também no Delivery e no Mapa das Entregas). Pedido de **retirada**, pedido feito **antes** de a loja ser cadastrada e pedido cuja loja foi removida **nascem no endereço do cadastro** e não ficam travados.
- Se a escolha era "outra loja" e a loja já foi removida quando você aprova, o pedido vai para o cadastro (sem travar). Erro ao gravar o local **nunca** desfaz a aprovação: no pior caso o pedido nasce "Falta escolher o local" e o escritório escolhe.
- O sistema já permite que a Ana, **quando o administrador liberar e o robô passar a usar esse recurso**, **cadastre a outra loja** de um cliente que ainda não tem nenhuma (nunca troca a que já existe, e sem aceitar só CPF/CNPJ: ela precisa do telefone do cliente) e **mude o local de um pedido** enquanto ele ainda não está em carga — pedido da fila ou já aprovado. Depois que entra em carga, a Ana passa para a equipe.
- **Kit Festa** tem fluxo próprio e **nunca fica "Falta escolher o local"**: o endereço digitado no pedido do Kit é lido pelo sistema — igual ao cadastro vale cadastro; igual à outra loja vale a loja; qualquer outro vira "outro endereço". Corrigir o texto do endereço do Kit muda também o local. Kit de retirada não tem local.
- A fila (Site) em si **não mostra** o local escolhido; ele aparece no pedido, depois de aprovado, na aba **Pedidos**.

## Cliente em atraso na fila do site
Pedido de cliente em atraso mostra o selo ao lado do nome. Se o atraso trava a venda, aparece a caixa "Aguardando liberação de um responsável" e o botão **Aprovar e gerar pedido** fica desabilitado para quem não tem a permissão "Vender para inadimplente" (ou admin); quem tem vê **Assumir responsabilidade e aprovar** e o nome entra na observação do pedido. O pedido continua na fila. Selo amarelo (a confirmar) não trava.

O tipo do pedido (Normal/Especial) na janela de aprovação já vem **sugerido pelos últimos 3 pedidos do cliente** (maioria especial → abre em Especial; condição a prazo nunca sugere Especial); quem aprova pode trocar.
