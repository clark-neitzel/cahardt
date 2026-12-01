---
aba: Contas a Pagar
rota: /contas-pagar
permissao: Pode_Acessar_Contas_Pagar
---

# Contas a Pagar

## O que é

Gestão das despesas da empresa (contas a pagar): lançamento manual de contas com parcelas e **baixa dentro do próprio app**. O **app é o dono do financeiro**: tudo (lançar, pagar, estornar) acontece aqui. Despesas antigas, de antes do app, aparecem como **importadas**.

---

## O que dá pra fazer aqui

- Ver todas as contas a pagar do mês com KPIs no topo:
  - **Vencidas** (todas as parcelas em aberto já vencidas, independente do mês)
  - **Próximos 7 dias** (o que vence na semana)
  - **Em aberto no mês** e **Pago no mês**
- Filtrar por **fornecedor/nota** (campo "Fornecedor ou nota…") e, separadamente, por **descrição** (campo "Descrição (vale, salário…)") — os dois podem ser usados juntos, ex.: fornecedor/pessoa "clarkson" + descrição "vale" —, status da conta, categoria e período de vencimento — a lista mostra **só as parcelas que vencem dentro do período escolhido** (uma conta parcelada aparece apenas com as parcelas daquele período). **Os filtros ficam salvos por usuário**: ao sair da tela e voltar, continuam aplicados (guardados no próprio navegador/dispositivo). Quando há filtro ativo, aparece uma etiqueta **"N filtros ativos"**; o botão **"Limpar filtros"** volta tudo ao padrão (Este mês, sem busca/descrição/status/categoria)
- **Filtro "Tipo de pagamento"** (cinco opções: Boleto · Cartão · Pix · Não informado · Outros — dinheiro, cheque, carteira digital etc.; dá para marcar mais de uma): serve para ver só os boletos e esconder as contas de cartão, que caem sozinhas no vencimento e não precisam ser pagas à mão. O tipo vem da condição de pagamento escolhida ao lançar a despesa/nota (campo editável na despesa). **Atenção:** contas antigas importadas do Conta Azul quase sempre estão sem tipo — aparecem em **"Não informado"**, não em Boleto. Os cartões do topo (Vencidas, Próximos 7 dias, Em aberto, Pago no mês) respeitam esse filtro. O filtro fica salvo por usuário como os demais
- **Cancelados não aparecem por padrão:** com o filtro em "Status: Todos", as parcelas canceladas ficam escondidas. Para vê-las, escolha no filtro de status **"Cancelado"** (só as canceladas) ou **"Todos (com cancelados)"** (tudo junto)
- **Filtro de período (novo formato):** um controle só, com **setas ‹ ›** dos lados e o período no meio. Clicando no meio abre o menu com os atalhos **Hoje · Últimos 7 dias · Últimos 30 dias · Este mês · Este ano · Todo o período · Período personalizado** (neste último, escolha De/Até dentro do próprio menu e toque em Aplicar). As **setas pulam o período inteiro** (ex.: em "Este mês" voltam/avançam mês a mês; em "7 dias", de 7 em 7). O que fica salvo é o **atalho escolhido** — quem deixa "Este mês" sempre abre a tela no mês corrente, nunca preso numa data velha; a navegação com as setas é só um passeio (ao reabrir, volta ao atalho salvo)
- **Clicar em qualquer despesa abre os detalhes completos**: descrição, categoria, observação, todas as parcelas com o histórico de pagamentos — cada pagamento mostra **valor, data, forma de pagamento (Boleto bancário, PIX, Dinheiro…) e o banco/caixa de onde saiu** (quando informado na baixa) — e — quando a conta veio de uma NF-e — os **itens/produtos da nota** (o que foi comprado: descrição, quantidade, unidade, valor unitário e total de cada item), qual produto do estoque cada item alimentou, e as observações da própria nota fiscal. Serve para tirar dúvida do tipo "essa despesa é de quê?" sem sair da tela
- **Imprimir Recibo (folha A4):** nos detalhes da despesa, cada parcela tem o botão **"Recibo"** — imprime um recibo no padrão da empresa (logo e dados da Hardt), com o valor em destaque e **por extenso**, dizendo **a que se refere** (descrição da despesa, nota, categoria, nº da parcela e vencimento), a data por extenso e a linha de assinatura com o **nome e CNPJ/CPF do fornecedor**. Funciona no iPad/PWA (imprime na própria página)
- **Imprimir vários recibos de uma vez (um por folha):** marque as caixinhas das parcelas **já pagas** na lista (dá para usar o "selecionar todas" do cabeçalho) e clique em **"Imprimir N recibos"** na barra verde do topo — sai **um recibo por folha A4**, na ordem da lista. Ideal para imprimir de uma vez os recibos do mês (salários, benefícios etc.). A mesma seleção mostra **"Quitar selecionadas"** para as parcelas que ainda estão em aberto. A barra verde também mostra a **soma do valor das parcelas marcadas** (desde 08/2026) — útil para conferir o total de um lote antes de quitar ou só somar contas rapidamente.
- **Duplicar despesa:** nos detalhes da despesa há o botão **"Duplicar"** — abre a Nova Despesa **já preenchida** com fornecedor, descrição, categoria, observações e as parcelas (datas e valores, todas em aberto), sem número de nota. Ideal para relançar contas recorrentes (aluguel, seguro, assinatura) sem digitar tudo de novo — é só ajustar as datas e salvar
- **Como é a janela "Nova Despesa / Editar Despesa" (desde 12/2026):** no computador é uma janela larga. Em tela grande (a partir de uns 1280 px de largura) são **3 colunas**: (1) **Dados da despesa** (fornecedor, descrição, categoria, nº da nota, competência com atalhos, observações); (2) **Parcelas** e, embaixo, **Documento (PDF opcional)**; (3) **Produtos comprados** e, embaixo, **Pagamento**. Em tela média (de uns 1024 a 1279 px, como iPad deitado ou notebook pequeno) viram 2 colunas, com Produtos e Pagamento embaixo; no celular, no iPad em pé ou com bastante zoom é **uma coluna só**, nesta ordem: Dados, Parcelas, Pagamento, Produtos, Documento. Ao abrir, o cursor já está no campo **Fornecedor** (quando ele pode ser alterado).
  - A **barra de ações fica fixa no TOPO** da janela (não no rodapé), também no celular: título, selo da situação (**Nova / Em aberto / Parcial / Quitada**), **Total**, botões **Cancelar** e o de salvar, e o **X** para fechar. Em tela grande a barra mostra ainda **Parcelas** (quantidade), **1º vencimento** e **Competência**. No celular ela é compacta: título, selo e X em cima; Total e botões embaixo.
  - O botão de salvar muda conforme a situação: **"Criar despesa"** (nova), **"Salvar alterações"** (editando), **"Salvar correção dos produtos"** ou **"Salvar PDF"** (despesa quitada sem permissão de editar os dados). No celular aparecem os nomes curtos **"Criar"** e **"Salvar"**. Quando não há nada que possa ser alterado, só aparece **"Fechar"**.
  - Na edição, a parcela já paga mostra o selo **paga** (ou **em parte**, no pagamento parcial) e fica travada; no celular as demais mostram **aberta** (ou **cancelada**).
  - No **fim da janela**, abaixo das colunas, ficam os quadros **Como fazer** (passo a passo que muda conforme a situação: nova, em aberto, quitada, quitada só para consulta) e **Avisos** (em âmbar).
- **Lançamento retroativo (despesa antiga):** em **Competência (mês)** use os atalhos **Este mês / Mês passado / Há 2 meses** ou escolha o mês no campo. Numa despesa nova, quando o mês é anterior ao atual, aparece o texto **"Retroativo: entra nos relatórios de <Mês/Ano>, emissão 01/MM/AAAA"**. Regras: a **competência é só o mês** (numa despesa lançada manualmente ela define a data de emissão, dia 1º, e o mês nos relatórios e na DRE); a **data de cadastro é sempre hoje** e não muda, nem em lançamento retroativo; **vencimento no passado é aceito**. Se a despesa antiga **já foi paga**, no quadro **Pagamento** (a caixa **"Registrar forma de pagamento e banco"** já vem marcada) escolha a forma e o banco/caixa, toque em **"Já paguei"** e informe a **data real do pagamento** (não a de hoje). Sem competência informada numa despesa nova, vale a data de hoje.
- Criar uma conta a pagar: fornecedor, descrição, categoria de despesa, número da nota, competência, observações e parcelas (valor + vencimento de cada uma).
  - O campo **Categoria** é uma lista de escolha (não aceita nome digitado livre). Se a categoria que você precisa não estiver lá, crie em **Financeiro → Categorias de Despesa**, card "Nova categoria" — ela aparece nessa lista logo em seguida
- **Gerar várias parcelas de uma vez (assinatura/seguro):** na seção Parcelas da Nova Despesa há o botão **"⚡ Gerar várias"** — informe o **nº de parcelas**, o **valor de cada**, a **data da 1ª** e a **recorrência** (**Todo mês no mesmo dia** = dia fixo, com o dia 31 caindo no último dia dos meses menores; ou **A cada N dias**). Apertar **Enter** no valor ou na data também gera. O sistema cria todas de uma vez (substituindo as em aberto) e mostra o total; cada parcela ainda pode ser ajustada depois. Evita adicionar dezenas de parcelas uma a uma
- **Forma de pagamento e banco/caixa (registro local):** no quadro **Pagamento** da Nova Despesa, com **"Registrar forma de pagamento e banco"** marcado (já vem marcado), escolha a **forma de pagamento** (Pix, **Dinheiro**, transferência, boleto, cartão…) e o **banco/caixa** (ex.: o **caixinha**) — isso é usado para os **Saldos por conta** do app. Escolha também:
  - **Ainda vou pagar** — a despesa entra **em aberto** (para pagar depois);
  - **Já paguei** — para o que já saiu (ex.: **dinheiro do caixinha**): informe a **data do pagamento** e a despesa entra **já quitada** (o app registra a baixa no banco/caixa escolhido).
- **Lançar os produtos da compra junto com a despesa manual (opcional)**: na janela de Nova Despesa há o quadro **"Produtos comprados (opcional)"** (3ª coluna no computador; depois do Pagamento no celular) — clique em "Lançar os produtos desta compra", busque o produto **do catálogo de produtos** (insumos do PCP não aparecem nessa busca, igual ao de-para das Notas Recebidas) e informe a **quantidade** (na nossa unidade) e o **valor unitário OU o valor total** — preenchendo um, o outro é calculado sozinho. Fornecedor, categoria e produto usam **busca com filtro** (combobox digitável, não lista gigante). Ao criar a despesa, cada produto:
  - dá **entrada no estoque** (motivo COMPRA) — produto que não controla estoque só atualiza o custo;
  - recalcula o **custo** pela regra das compras recentes — a **média das compras válidas mais recentes que cobrem o estoque atual** (a compra que fecha o estoque entra inteira; sem compra válida o custo é mantido). Produto → custo manual; insumo PCP → custo unitário das receitas;
  - entra no **histórico de compras** do produto (fornecedor, quantidade, custo).
  É o mesmo efeito da conferência de uma NF-e, mas para compras sem nota capturada (ex.: compra no mercado, pagamento por PIX sem NF-e). Os produtos aparecem depois nos detalhes da despesa ("Produtos da despesa").
- **Editar despesa quitada e corrigir pagamento já lançado (desde 10/2026, sem estornar)**: exige a permissão própria **`Pode_Editar_Pagamento_Pagar`** ("Editar Pagamento e Despesa Quitada", perigosa) **além** de `Pode_Baixar_Contas_Pagar`; administrador sempre pode. Tudo fica registrado no histórico de auditoria (quem, antes e depois).
  - **Despesa QUITADA**: dá para mudar descrição, fornecedor, categoria, nº da nota, competência, observações e a forma/banco da despesa. **Parcelas e valores NÃO mudam** (a API responde "despesa quitada: parcelas e valores não mudam por aqui"). Despesa cancelada continua sem edição.
  - **Fornecedor também acha pessoas cadastradas em Clientes**: no campo Fornecedor da despesa aparecem os fornecedores já cadastrados **e** qualquer pessoa de Clientes marcada com o perfil Fornecedor **que tenha CPF/CNPJ** — mesmo que ainda não esteja na tela Fornecedores. Ao escolher uma dessas pessoas, o sistema cria o fornecedor na hora (sem duplicar: se já existe um com o mesmo documento, usa o que já existe — vale o primeiro cadastrado). Pessoa **sem CPF/CNPJ** não entra: o sistema avisa para preencher o documento no cadastro dela. A pessoa "só fornecedor" continua fora de rota, pedido e catálogo. Quem vê essas pessoas: quem tem acesso a Clientes ou ao Contas a Pagar; quem cria o fornecedor na hora: acesso a Clientes ou permissão de lançar/baixar Contas a Pagar.
  - **Fornecedor** só troca em despesa lançada manualmente; despesa que veio de nota fiscal (NF-e/NFS-e) tem o fornecedor travado ("vem da nota fiscal e não pode ser trocado").
  - **Competência**: escolha o mês (ex.: 10/2026) — o app grava o **dia 1º** desse mês. Em despesa lançada manualmente a data de emissão acompanha a competência; em despesa que veio de **nota fiscal (NF-e/NFS-e)** a **emissão da nota nunca muda** (só a competência).
  - **Pagamento já lançado**: na linha do pagamento dá para corrigir **data, forma, banco/caixa e observação** sem estornar. A data não pode ser futura. Se nada mudou, o app responde "Nada foi alterado".
  - **Baixa travada (só forma e observação)**: pagamento **importado (antigo) ou do DDA** não aceita mudar data nem banco/caixa — a tela mostra o aviso de que a baixa é antiga. Forma de pagamento e observação continuam livres. O app marca esses pagamentos com `baixaTravada`.
  - **Baixa conciliada com o extrato**: forma e observação continuam livres, mas trocar **banco ou data** é recusado ("Esta baixa está conciliada com o extrato. Desfaça a conciliação antes de trocar banco ou data").
  - **Baixa antiga (importada)**: só forma e observação. Pagamento estornado não edita.
- **Corrigir os produtos de uma despesa já lançada (desde 08/2026)**: quantidade errada não obriga mais a cancelar e refazer a despesa. Na **edição** da despesa, o quadro **"Produtos desta despesa"** aparece também: dá para **mudar a quantidade/valor, trocar o produto, acrescentar ou tirar** produtos.
  - O app **desfaz o lançamento anterior e refaz com a lista nova**: o estoque volta ao que era e sobe só a quantidade certa, e o **custo é recalculado** (o histórico de compras registra a linha antiga como estornada e cria a nova — nada é apagado).
  - **Mudando a QUANTIDADE na correção, o valor total NÃO se mexe** — ele é o que o fornecedor cobrou e já foi pago; quem é recalculado é o **valor unitário**. Ex.: nota de R$ 950,00 lançada com 20 UN; corrigindo para 2 UN, o total continua R$ 950,00 e o unitário passa a R$ 475,00. (Na **criação** é o contrário, e continua como sempre foi: mudar a quantidade recalcula o total a partir do unitário.) Se o errado for o valor, digitar o **total** recalcula o unitário, e digitar o **unitário** recalcula o total. O campo que o app acabou de calcular fica marcado com a palavra **"calculado"**, em verde, ao lado do rótulo — é o aviso de que aquele número não foi digitado pelo usuário.
  - A **descrição que o fornecedor usou** (a linha cinza embaixo do nome do produto, ex.: "PALMITO PUPUNHA") é **preservada** ao salvar: como a correção regrava a lista inteira, as linhas que o usuário não tocou continuam com a descrição original, em vez de virarem o nome do catálogo. Produto **adicionado agora** entra com o nome do catálogo. Quando duas linhas do mesmo produto foram juntadas numa só, fica a descrição da **primeira** — que é justamente a exibida na tela.
  - **A despesa em si não muda**: valor, parcelas e pagamentos ficam exatamente como estavam. Por isso **funciona até em despesa já quitada** — que é justamente o caso em que o erro só aparece depois.
  - Se a soma dos produtos ficar diferente do valor da despesa (frete, imposto, serviço), o app **só avisa** — não bloqueia e não altera o valor.
  - **Despesa que veio de nota fiscal não se corrige aqui**: o app recusa e manda para **Notas Recebidas → Corrigir entrada** (lá quem manda é o XML).
  - **Despesa cancelada** também recusa (os produtos já voltaram para o estoque).
  - Se o estoque ficar **negativo** (a mercadoria já tinha sido usada) ou se um **insumo do PCP** já tiver sido consumido, a operação conclui assim mesmo e a tela mostra o **aviso** dizendo o que acertar pelo ajuste manual.
  - **Cada produto entra uma vez só**: se o mesmo produto for escolhido em duas linhas, o app recusa e pede para deixar uma linha só, somando as quantidades (duas linhas do mesmo produto na mesma despesa fazem a tela editar uma e mexer na outra sem avisar).
  - A **data da compra é preservada**: corrigir hoje uma despesa de julho mantém a compra em **julho** — os relatórios de custo por mês do produto não mudam de lugar.
  - Quem pode: precisa das **duas** permissões — **`Pode_Baixar_Contas_Pagar`** / "Operar Contas a Pagar" (é a que libera o botão Editar da despesa) **e** **`Pode_Corrigir_Entrada_Estoque`** / "Corrigir Entrada de Estoque" (a mesma de corrigir a entrada de uma nota, porque mexe em estoque e custo). Faltando qualquer uma, a API recusa (403, com mensagens diferentes para dar para saber qual das duas travou).
  - **O que a pessoa SEM permissão vê** (não é "some tudo"): quem tem `Pode_Baixar_Contas_Pagar` mas não tem `Pode_Corrigir_Entrada_Estoque` **abre a despesa em Editar normalmente e a seção de produtos APARECE em modo consulta** — os produtos ficam listados em texto (nome, quantidade × valor unitário = total, sem campos para digitar), seguidos da explicação *"Estes produtos já deram entrada no estoque. Para corrigir quantidade, valor ou trocar de produto é preciso a permissão 'Pode corrigir entrada de estoque' — fale com o gerente"*. Se a despesa **não tiver nenhum produto lançado**, aí sim não há seção nenhuma para mostrar. Quem **não tem `Pode_Baixar_Contas_Pagar`** sequer chega nessa tela: o botão **Editar** não aparece nos detalhes da despesa — mas os produtos continuam visíveis para consulta ali mesmo, na seção "Produtos da despesa" dos detalhes.
  - **Despesa quitada aberta por quem NÃO pode corrigir os produtos vira tela de consulta**: a tarja amarela diz que não há mais o que alterar e a barra do topo mostra **só "Fechar"** e o X (antes oferecia "Salvar correção dos produtos" e o clique respondia "Nada foi alterado"). O mesmo vale para despesa quitada cujos produtos vieram de **nota fiscal**. **Anexar um PDF continua liberado**: ao escolher o arquivo, aparece o botão **"Salvar PDF"** no topo, ao lado do Fechar.
- **Cancelar a despesa devolve o estoque** (estorna as entradas) **e recalcula o custo** pela regra das compras recentes (a média das compras válidas que ainda cobrem o estoque — não "volta ao valor de antes"). Quando **não sobra nenhuma compra válida**, o app **mantém o custo e avisa** para conferir o Custo Manual do produto — nunca zera calado.
- **Anexar o documento em PDF (boleto, nota, contrato, recibo)**: cada despesa guarda **um** arquivo PDF (máx. **30 MB**). Dá para anexar em três momentos: (1) na **Nova Despesa**, no quadro **"Documento (PDF opcional)"** (embaixo das Parcelas no computador; último quadro no celular) — o arquivo sobe junto quando a despesa é criada; (2) **depois**, abrindo a despesa na lista, na seção **"Anexos"** (ver "Vários anexos por despesa", abaixo); (3) ao **editar** a despesa, no mesmo quadro "Documento" (substitui o PDF anterior). Onde ele aparece depois:
  - a despesa ganha um **selo com o ícone de documento** na lista, com a quantidade de anexos (ou "PDF") — dá para ver quais têm documento;
  - nos **detalhes**, o arquivo aparece na seção **"Anexos"**, onde dá para abrir e remover;
  - **na hora de dar a baixa da parcela**, uma faixa âmbar no topo do modal de pagamento mostra o documento com o botão **"Ver documento"** — a pessoa confere o boleto e paga sem sair da tela. É o principal motivo do anexo: conferência na hora do pagamento e consulta futura.
  O PDF fica **só no app**.

- **Vários anexos por despesa (comprovantes, notas, boletos, fotos)**: além do PDF acima, cada despesa passa a aceitar **vários arquivos** — **PDF, fotos (JPG, PNG, WebP) e XML**, até **30 MB cada** e **10 por vez**. Cada arquivo recebe um **tipo** (Comprovante, Nota fiscal, Boleto, Contrato ou Outro, que dá para trocar depois) e mostra **quem anexou e quando**. Regras:
  - **Ver/abrir** os anexos: quem tem acesso a Contas a Pagar (`Pode_Acessar_Contas_Pagar`). **Anexar, trocar o tipo e remover**: quem pode alterar contas a pagar (`Pode_Baixar_Contas_Pagar`); **remover só o autor do anexo ou o administrador** (o PDF antigo da despesa, que não tem autor registrado, pode ser removido por quem altera contas a pagar).
  - O sistema confere o **conteúdo** do arquivo, não só o nome: um programa renomeado para ".pdf" é recusado, e arquivo acima de 30 MB volta com aviso claro. Se o mesmo arquivo já foi anexado antes (aqui ou em outra despesa), aparece um **aviso de duplicado**, mas o anexo é salvo normalmente.
  - Os arquivos **não têm endereço público**: só abrem dentro do app, com login e permissão.
  - **Remover** um anexo não apaga o arquivo se outra despesa ainda usa o mesmo arquivo.
  - O **PDF antigo** de cada despesa continua funcionando e aparece também na lista de anexos (como o primeiro item). Remover esse anexo remove também o "PDF" antigo da despesa. Se o arquivo desse PDF antigo se perdeu no servidor, ele aparece na lista mesmo assim, marcado como "Arquivo não encontrado no servidor": basta remover e anexar de novo. A despesa que só tem foto ou outro anexo também conta como "com anexo" nos relatórios da Contabilidade (coluna de anexo).
- Contas também **chegam sozinhas via NF-e** (origem NFE): a aba **Notas Recebidas** captura as notas dos fornecedores na SEFAZ e gera a conta a pagar já com número da nota, chave da NF-e, fornecedor e parcelas das duplicatas (ver manual [notas-recebidas.md](notas-recebidas.md)). Lá a nota tem **três caminhos**: gerar a conta a pagar, vincular a parcela já lançada, ou **registrar como entrada sem pagamento** (bonificação, amostra grátis, remessa/troca, comodato — a mercadoria entra no CNPJ mas **não gera despesa aqui**)
- **Importação antiga — DESLIGADA (09/2026):** o botão de importar despesas (CSV) e a sincronização automática de 3h foram removidos. As contas que já tinham chegado por essas vias continuam na base com origem de importação antiga (aparecem como importadas). O que já foi importado não some; só não chega mais gente nova.
- **Categoria "Vários" / rateio:** uma conta pode ter **mais de uma categoria** de despesa quando vem de uma NF-e com itens de categorias diferentes. Nesse caso a categoria aparece como **"Vários"** e a conta guarda o **rateio** (quanto do valor foi para cada categoria) — é o que alimenta a DRE por categoria
- Editar uma conta (campos e parcelas ainda não pagas — bloqueado se quitada/cancelada): edição livre (adicionar/remover parcela, mudar valor e vencimento). *(Despesas antigas importadas têm edição restrita às parcelas em aberto.)*
- Dar **baixa manual** numa parcela: no campo **"Valor pago"** digite o **total que saiu do banco** — o app faz a conta sozinho, sem precisar calcular nada:
  - **Pagou a mais que o saldo** (boleto vencido, por exemplo): o modal pergunta se a diferença é **juros** ou **multa** e preenche o campo escolhido. Precisando dividir entre os dois, é só digitar nos campos na mão.
  - **Pagou a menos que o saldo**: o modal pergunta se a diferença é **desconto** (a parcela fica **quitada**) ou **pagamento parcial** (a parcela fica **PARCIAL**, com saldo restante em aberto).
  - Um resumo embaixo mostra quanto abate da parcela e se ela fica quitada ou parcial antes de confirmar. Também dá para informar banco/caixa e forma de pagamento.
- **Quitar várias de uma vez (baixa em lote)**: marque as caixinhas das parcelas em aberto (há um "selecionar todas" no cabeçalho da tabela) e clique em **"Quitar selecionadas"**. Informe **uma vez só** a data, a forma de pagamento e o banco/caixa — todas as marcadas são quitadas pelo **saldo restante** com essa condição (registro só no app). Útil quando um único PIX/dinheiro pagou várias notas (ex.: nota de serviço + nota de peça).
- **Estornar** um pagamento específico. Baixa feita no app estorna direto.
- **Aviso de "custo fora da curva" nos produtos da despesa (20/10/2026):** ao **criar** a despesa com produtos ou ao **corrigir os produtos** (inclusive de despesa quitada), o app confere o custo por unidade (valor ÷ quantidade) de cada produto. Se estiver **mais de 3 vezes acima ou menos de 1/3** da referência — a **mediana das últimas 5 compras** do produto (ou o custo do cadastro, se nunca foi comprado) — abre um aviso mostrando o custo digitado e a última compra. Escolha **"Voltar e corrigir"** (nada é gravado) ou **"Confirmar mesmo assim"** (exige marcar "Conferi quantidade e conversão"); confirmar apenas autoriza gravar como está e fica registrado no log. Na correção, linhas **iguais às que já estavam lançadas** não são reavaliadas. Despesa manual não tem unidade do fornecedor, por isso não há o aviso de "embalagem com fator 1" (esse existe só nas Notas Recebidas). Se a conferência do aviso falhar por instabilidade, a gravação segue normalmente.
- Cancelar uma conta (só se não tiver pagamento registrado; estorne antes se precisar). Se a despesa manual tinha **produtos lançados**, o cancelamento **devolve o estoque e recalcula o custo** automaticamente (ver detalhes na seção "Lançar os produtos da compra", acima)

---

## Status das parcelas e da conta

| Status | Significado |
|--------|-------------|
| PENDENTE | Nada pago ainda |
| PARCIAL | Pagamento parcial registrado |
| PAGO | Parcela quitada |
| CANCELADO | Parcela cancelada |

A conta fica ABERTO / PARCIAL / QUITADO / CANCELADO conforme o conjunto das parcelas.

---

## Nota fiscal vinculada a uma parcela

Uma parcela **já lançada aqui** pode ter **uma ou mais notas fiscais vinculadas** — é o caminho usado quando a despesa foi lançada primeiro (ex.: contrato de serviço parcelado) e a **NF só chegou depois**, às vezes depois do pagamento. O vínculo é feito lá em **Notas Recebidas** ("vincular a parcela já lançada"), **não** cria despesa nova aqui e **não mexe na baixa** da parcela.

- Uma nota pode ser dividida entre **várias parcelas** (com valor vinculado em cada uma) e uma parcela pode receber **mais de uma nota**, até o limite do valor dela.
- Se, ao vincular, for escolhida a ação **"ajustar a parcela"**, o **valor das parcelas ainda não pagas** passa a ser o valor vinculado, e o **total e o status da despesa são recalculados** automaticamente. Parcela **já paga nunca é alterada**.
- Esse ajuste vale **só no app**.
- Desvincular a nota **não desfaz** um ajuste de valor já aplicado: se precisar voltar, edite a parcela aqui.

---

## Permissões necessárias

| Permissão | Efeito |
|-----------|--------|
| `Pode_Acessar_Contas_Pagar` | Ver a tela, as contas e os KPIs |
| `Pode_Baixar_Contas_Pagar` | Criar, editar, baixar, estornar e cancelar |
| `Pode_Editar_Pagamento_Pagar` **+** `Pode_Baixar_Contas_Pagar` | **Editar despesa já quitada** (descrição, categoria, competência, fornecedor manual…) e **corrigir data/forma/banco/observação de um pagamento já lançado**, sem estornar. Fica no histórico de auditoria |
| `Pode_Corrigir_Entrada_Estoque` **+** `Pode_Baixar_Contas_Pagar` | **Corrigir os produtos de uma despesa já lançada** (mexe em estoque e custo). Precisa das duas: a de baixar é a que libera editar a despesa, e a de corrigir entrada é a mesma das Notas Recebidas. Faltando só a de corrigir entrada, **a seção de produtos continua aparecendo na edição, mas em modo consulta** — produtos listados em texto, sem campos para digitar, com o recado de que falta a permissão — e a API recusa (403). Faltando a de baixar, nem o botão Editar aparece (os produtos seguem visíveis para consulta nos detalhes da despesa) |
| `admin` | Tudo acima |

---

## Depende de / Interfere em

- **Fornecedores** — cada despesa costuma ter um fornecedor cadastrado no app
- **Saldos por conta** — a forma de pagamento e o banco/caixa informados na baixa alimentam os saldos por conta do app
- **Notas Recebidas** — a captura automática de NF-e na SEFAZ (com o certificado digital instalado nas Configurações) gera contas a pagar com origem NFE a partir das notas dos fornecedores; e uma nota que chega **depois** pode ser **vinculada a uma parcela que já existe aqui** (sem criar despesa nova)

---

## Arquivos no código

| Caminho | Papel |
|---------|-------|
| `backend/routes/contasPagar.js` | Rotas da API (listar, criar, editar, baixar, estornar, cancelar, **detalhe com itens da nota**, produtos-opcoes, **`PUT /:id/itens` = corrigir os produtos da despesa**, **`POST /avaliar-custo`** = prévia do aviso de custo fora da curva) |
| `backend/services/contasPagarCaSyncService.js` | Legado: robôs da importação antiga (desligada) |
| `backend/routes/anexos.js` + `backend/services/anexoService.js` | Anexos múltiplos (`GET/POST /contas-pagar/:id/anexos`, `GET/PATCH/DELETE /anexos/:id`); tabela `anexos`; arquivos em `uploads/anexos/` (pasta persistente) |
| chave de modo legado em `backend/config` | Mantém a importação antiga desligada |
| `backend/services/custoForaDaCurvaService.js` | Regra do aviso de custo fora da curva (mediana das últimas 5 compras) usada por `POST /` e `PUT /:id/itens` — só leitura |
| `backend/services/compraEstoqueService.js` | Entrada de estoque/custo/histórico das compras (nota conferida e despesa manual com produtos); **estorno que devolve o custo** e **`sincronizarComprasConta`** (desfaz e refaz os produtos da despesa numa transação só) |
| `frontend/src/pages/Financeiro/ContasPagar*` | Telas do módulo |
