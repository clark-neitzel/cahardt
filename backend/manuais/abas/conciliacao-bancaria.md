# Conciliação Bancária

**Rota:** `/financeiro/conciliacao` · **Permissão:** `Pode_Acessar_Financeiro_Gerencial` (ou admin)

Confere o **extrato do banco** contra o que o app registrou: cada entrada/saída do extrato deve corresponder a algo no sistema (boleto do Contas a Pagar, recebimento do Contas a Receber, tarifa…). É o que transforma o saldo de "fé" em fato conferido.

A lógica da tela é uma pergunta só: **"este lançamento do banco é O QUÊ no sistema?"** Cada linha pendente tem no máximo **dois botões**:

- **Conciliar** — aparece quando o sistema encontrou algo com **data E valor batendo exatos**: uma baixa já registrada (aí só amarra) **ou um boleto em aberto do Contas a Pagar** (aí a baixa é criada na hora, com a data e o banco do extrato). Os dados do boleto/nota (fornecedor, NF, parcela, vencimento) aparecem antes de confirmar.
- **Buscar…** — para todo o resto. Abre a janela única de busca (ver abaixo).

> **Entradas (crédito) também dão baixa por aqui** desde 07/2026: o Buscar… de um crédito lista as **contas a receber em aberto** e a baixa é criada na conta do próprio extrato, já conciliada (ver seção da janela Buscar…). O que pagou na **entrega** continua baixando pelo Caixa ("Baixa"), como sempre.

## Conta Asaas: o extrato entra SOZINHO (sem OFX)

Para a conta do **Asaas** (onde caem os PIX da entrega e os boletos emitidos pelo app), **não é preciso importar arquivo nenhum**: o sistema busca o extrato direto no Asaas **a cada 30 minutos** (janela dos últimos 7 dias, sem duplicar) e **já roda a conciliação automática** em seguida. Ao selecionar essa conta na tela:

- Aparece o botão **"Buscar do Asaas"** no topo (contorno verde) — busca o extrato na hora, para quem não quer esperar os 30 minutos. O aviso abaixo dos filtros mostra a data/hora da última busca.
- O restante do fluxo é idêntico ao de qualquer banco (conciliar, buscar, ignorar).
- **Link "Comprovante" (desde 11/2026):** nos lançamentos do Asaas que têm recibo (PIX e pagamentos feitos, recebimentos), aparece um link **Comprovante** logo abaixo da descrição — na lista (celular e computador) e também nas janelas "O que é este lançamento no sistema?" (inclusive a padrão de conciliar um débito, onde aparece no cabeçalho) e "Cadastrar a despesa". Ao tocar, abre o comprovante do Asaas em outra aba. O link aparece logo depois que o lançamento entra (na mesma busca ou na próxima rodada automática); os lançamentos **antigos ganham o link aos poucos** (o sistema busca os comprovantes em segundo plano, sem precisar fazer nada). **Não aparece link** quando o Asaas não emite recibo daquele lançamento (ex.: tarifas) nem nos lançamentos de outro banco (OFX/PDF).
- Se o botão não aparece, a integração Asaas não está configurada no servidor ou a conta financeira do Asaas não foi vinculada (falar com o administrador).

## Fluxo de uso (demais bancos — via arquivo OFX ou PDF)

1. **Exportar o extrato do banco em OFX** — todo internet banking tem essa opção (às vezes "Money/OFX" ou "Extensão .ofx"), geralmente em Extrato → Exportar/Salvar como.
   - **Conta PJ:** de 07/2026 a 09/2026 o extrato dela entrava sozinho (importação automática a cada 3 horas). **Isso foi desligado em 09/2026** — hoje é **só upload manual de OFX ou PDF**, igual a qualquer outro banco. Linhas automáticas geradas antes do corte continuam no histórico (não somem); ao importar um OFX/PDF novo dessa conta, linha que já existe como linha automática antiga **não duplica** (mesmo sentido/valor em ±2 dias é reconhecido — inclusive **crédito de boleto líquido**, que vem R$ 1,50 menor que a baixa por causa da tarifa do boleto).
2. Na tela, **escolher o banco/caixa** (as mesmas contas usadas nas baixas) e clicar **Importar OFX/PDF**.
   - Importar o mesmo arquivo (ou períodos sobrepostos) de novo **não duplica** (identidade FITID; no PDF, uma identidade estável calculada de data+descrição+valor); só **atualiza a descrição** das linhas que já existiam.
   - **O sistema não deixa importar o extrato de um banco na conta de outro** (desde 07/2026) — ver seção "Trava de conta errada" abaixo.

## Trava de conta errada (desde 07/2026)

O arquivo OFX diz, nele mesmo, de qual banco e de qual conta ele é. O sistema lê isso: cada conta **aprende** sua identidade na importação e, da próxima vez, **recusa arquivo de outra conta** — nada é gravado. Aparece uma janela vermelha explicando o motivo e, quando o sistema reconhece o arquivo, dizendo **de qual conta ele parece ser** ("Pelo jeito este arquivo é da conta Conta PJ").

São três conferências (basta uma para barrar):
- **Identidade diferente** — banco/conta do arquivo ≠ o que já foi importado nessa conta. (O mesmo número escrito de formas diferentes, com hífen ou zeros à esquerda, é reconhecido como a mesma conta — isso não barra.)
- **Arquivo repetido** — este mesmo arquivo já foi importado em outra conta.
- **Lançamentos de outra conta** — boa parte dos movimentos do arquivo já existe em outra conta (pega o PDF do extrato e o OFX que não informa a conta).

Para insistir (banco trocou o número da conta, por exemplo) é preciso marcar **"Conferi e o arquivo é mesmo desta conta"** e clicar em **Importar mesmo assim** — o padrão da janela é cancelar.

## Arquivos importados nesta conta (desfazer importação)

Card recolhível no rodapé da tela: lista os arquivos já importados naquela conta, com data, período, quantos lançamentos trouxe e **de qual conta bancária o arquivo era**.

- Botão **Remover** apaga do extrato **os lançamentos que aquele arquivo trouxe** — é o conserto de "importei o arquivo errado".
- Só funciona **enquanto nenhuma linha daquele arquivo tiver sido conciliada, ignorada ou marcada como transferência**; se já houver, o card mostra "N já conciliado(s)" e o sistema recusa a remoção, pedindo para **Desfazer** essas linhas primeiro.
- **Nenhuma baixa, despesa ou pagamento do sistema é apagado** — sai só a linha do extrato.
3. Clicar **"Conciliar automático"** — fecha sozinho todo lançamento com **exatamente uma** baixa já registrada de mesmo valor (±R$ 0,01) e data próxima (±3 dias) na mesma conta. (O automático **não** cria baixa em boleto aberto — isso sempre pede um clique seu no Conciliar da linha.)
   - **Conta do Asaas (desde 07/2026):** os créditos "Cobrança recebida" trazem o código da cobrança (`pay_...`), e o automático usa esse código para achar a baixa **exata** do boleto/PIX — funciona mesmo quando: o cliente pagou **com juros/multa** (a diferença fica registrada no grupo como "Juros/multa recebidos", aceita até 10% do crédito); o dinheiro caiu **mais de 3 dias** depois do pagamento (fim de semana); ou há **dois boletos de mesmo valor** no mesmo dia (cada código acha o seu). Crédito MENOR que a baixa ou juros acima do teto continuam pendentes para análise manual.
   - **PIX da ENTREGA pago antes do Caixa (11/2026):** o crédito do QR do motorista só fecha na baixa **do próprio pedido**. Enquanto o Caixa não registrar a baixa daquele pedido, o crédito fica **PENDENTE** (de propósito) — o sistema **não** liga o crédito à baixa de outro título só porque o valor difere por centavos (caso real: o PIX de R$ 234,45 grudava no boleto de R$ 234,44 de outro cliente e os dois vínculos se trocavam). Quando o Caixa registra a baixa do pedido, a próxima rodada automática (a cada 30 min, ou **Buscar do Asaas**) fecha na baixa certa — isso vale **dentro da janela de 7 dias** que a busca automática do Asaas cobre; se a baixa do Caixa demorar mais que isso, use o botão **"Conciliar automático"** com um **período maior** ou a busca manual (**Buscar…**). Na janela de sugestões desse crédito, só aparecem baixas do pedido/parcela da própria cobrança. Crédito sem cobrança conhecida no app (ex.: "Pix recebido" gerado direto no Asaas) continua casando por valor/data como antes.
   - **Cobrança que sobra no Asaas sai sozinha (11/2026):** além do cancelamento no instante da baixa, uma rotina automática confere a cada 20 minutos as cobranças (boleto/PIX) ainda abertas de **títulos já quitados no app** e cancela no Asaas — com carência de 10 minutos depois da quitação. Se o Asaas recusar (fora do ar, ou cobrança que acabou de ser paga lá), ela **tenta de novo mais tarde** (30 min, 1h, 2h, 6h e depois 1x ao dia) sem intervenção manual. Parcela quitada cancela só as cobranças daquela parcela; pedido cancelado e cobrança já recebida nunca são mexidos. Quem administra acompanha pelo diagnóstico `diag-asaas-faxina`.
4. Revisar os pendentes: **Conciliar** quando a sugestão está certa; **Buscar…** para escolher manualmente.
5. **Desfazer** (ícone de seta) — uma regra só para a saída (desde 12/2026; antes o desfazer simples não perguntava nada, não estornava e não deixava registro). Todo desfazer **abre uma janela** (nunca desfaz direto no clique) que **mostra, antes de você confirmar, a frase do sistema dizendo o que vai acontecer naquela linha** — vale para recebimento, linha ignorada, transferência, grupo e saída conciliada. A janela **pede o motivo (obrigatório) só na saída conciliada** (baixa 1↔1 ou "vários títulos", esta com as duas opções ou só o estorno, conforme o caso). Em **recebimento de venda (entrada), linha ignorada, transferência e grupo não pede motivo** — só mostra a frase e o botão de confirmar. A exceção entre as entradas é a **receita avulsa** (cadastrada pelo "Cadastrar receita"), que tem as duas opções e pede o motivo:
   - **Saída (débito) conciliada com uma baixa:** duas opções — **"Manter a baixa paga, só soltar do extrato"** (a linha volta para pendente e o boleto/despesa continua **Pago** no Contas a Pagar — é o que o desfazer sempre fez) ou **"Estornar também a baixa e reabrir"** (a baixa é estornada e o título volta a **"em aberto"**; a despesa **não é cancelada**, só reabre). A janela mostra qual é a baixa (fornecedor, descrição, nota, parcela, valor) antes de você escolher. Se a baixa **veio do Conta Azul** (importada) — ou se a baixa ligada à linha **não foi encontrada** (a janela diz qual dos dois casos é) —, a opção de estornar fica desligada com a explicação — para estornar essa, use o Contas a Pagar; aqui só dá para manter e soltar a linha.
   - **Saída conciliada por "vários títulos"/parcial:** só existe "estornar" (as baixas foram criadas pela própria conciliação), com motivo.
   - **Receita avulsa (entrada cadastrada por "Cadastrar receita"):** duas opções — **"Manter a receita, só soltar do extrato"** (a linha volta para pendente e a receita continua **recebida**; dá para conciliar de novo) ou **"Estornar e cancelar a receita"** (a receita é **cancelada**: ela não volta a ficar em aberto, não vira cobrança e sai de Outras receitas na DRE).
   - **Entrada de venda (crédito: Pix, cartão, Asaas `pay_`), ignorada, transferência ou grupo:** segue como sempre — volta para pendente, sem pedir motivo e sem estornar nenhum pagamento (num lançamento conciliado **em grupo**, o desfazer **dissolve o grupo inteiro**; a baixa NÃO é estornada — se preciso, estorne no Contas a Pagar/Receber). Se o grupo era de **tarifa do boleto** e gerou uma despesa de tarifa, essa **despesa é cancelada junto** e a janela **avisa isso antes de confirmar** (a frase inclui "a despesa da tarifa criada por este lançamento será cancelada"). Na ignorada a linha deixa de ser ignorada; na transferência o registro da transferência é apagado.
   - **Registro de quem desfez:** **todo desfazer fica registrado** no histórico de auditoria com **quem fez, quando, qual era a linha (data, valor, tipo), o que ela era (recebimento, ignorada, transferência, grupo, parcial ou saída), quem tinha conciliado e o que foi afetado** (grupo, linhas do grupo, despesa da tarifa cancelada). O **motivo só é pedido na saída conciliada**; nos demais casos o registro sai sem motivo. Se o registro falhar por algum problema do banco, o desfazer **não é cancelado** (a operação vale e o erro vai para o log do servidor).
   - **Fica registrado** (histórico de auditoria `CONCILIACAO_DESFEITA`): quem, quando, qual escolha, o motivo e se a baixa foi estornada. Dois cliques/duas pessoas ao mesmo tempo no "Estornar": só um vale, o outro recebe "a linha mudou, recarregue" — a baixa nunca é estornada duas vezes.
6. **Estornou uma baixa que estava conciliada?** O caminho inverso é automático: ao estornar uma baixa (no Contas a Pagar, no Contas a Receber ou por estorno de cobrança Asaas), a linha do extrato que estava presa nela **volta sozinha para pendente** (se era grupo, o grupo inteiro é desfeito). Assim o extrato nunca fica "Conciliado" apontando para uma baixa morta — é só conciliar de novo com a baixa/conta certa.

## Conciliar VÁRIOS títulos de uma vez e conciliação PARCIAL (saída/débito) — 11/2026

Vale só para linha de **saída (débito)** do extrato com títulos do **Contas a Pagar**. Uma saída do banco pode pagar vários boletos/títulos de uma vez (ou só parte deles agora e o resto depois).

- **Como funciona:** marque os títulos em aberto (filtros: vencimento, condição de pagamento incluindo "Não informado" e "Outros", busca por fornecedor/descrição/nº da nota/categoria, e valor aproximado com tolerância 0/5/10/25%) e clique em Conciliar. Cada título marcado é baixado pelo **saldo inteiro** (valor diferente ou desconto → "modo avançado", o modal antigo). A baixa nasce com a data e o banco do extrato.
- **Juros/multa (desde 11/2026):** se o banco debitou mais que o saldo dos títulos marcados por causa de juros/multa (boleto pago em atraso), aparece abaixo do resumo "Falta R$ X — é juros/multa?" com o botão **Lançar como juros/multa**. Ele abre os campos **Juros** (já preenchido com a diferença) e **Multa**; o botão **Conciliar com juros/multa** só liga quando juros + multa = o que falta (±R$ 0,01) — senão mostra quanto sobra ou falta. Há uma confirmação com os valores antes de enviar. O juros/multa entra na baixa do **título de maior vencimento** e a linha **fecha como Conciliada** (não fica Parcial). O bloco é opcional e some ao mudar a seleção de títulos; **Cancelar juros/multa** volta ao fluxo normal (Conciliar parcial). Atenção: a **DRE não conta esse juros como despesa** — ele aparece só no caixa/extrato e no relatório do contador. **Desconto** continua só no modo avançado.
- **Se a soma for MENOR que a linha:** a linha vira **Parcial** ("Já conciliado R$ X · falta R$ Y") e continua aceitando novas rodadas até fechar; ao completar vira **Conciliado**.
- **Se a soma PASSAR do valor que falta** (tolerância R$ 0,01): o sistema recusa ("Passou do valor") e não grava nada.
- **Duplo clique / duas abas:** gera no máximo **uma baixa por título**; o segundo pedido é recusado ("recarregue a tela").
- **Desfazer UM título** (botão no bloco "Já conciliado"): **estorna a baixa** que a própria conciliação criou — o título volta a "em aberto" no Contas a Pagar — e a linha continua Parcial (ou volta a Pendente se foi o último). Fica registrado no histórico de auditoria.
- **Desfazer a linha inteira** (botão Desfazer na linha Parcial ou conciliada por várias rodadas): estorna TODAS as baixas criadas pela conciliação e volta a linha para Pendente.
- **Estornar a baixa em Contas a Pagar** (em vez de desfazer pela conciliação): só aquele título sai da conciliação; a linha continua Parcial com o valor reduzido (ou volta a Pendente), sem desfazer os outros títulos.
- Linha **Parcial** não aceita conciliar 1↔1, ignorar nem transferência — primeiro conclua por "vários títulos" ou desfaça. Ela entra na contagem de pendências do painel Financeiro e na aba Parcial/"Parciais" do resumo. Reimportar o OFX **não** mexe em linha Parcial; **remover a importação** fica bloqueado enquanto houver Parcial.
- Na Contabilidade (extrato conciliado), essas linhas aparecem como "Vários títulos" (Parcial: mostra quanto já foi conciliado).
- Títulos sem condição de pagamento cadastrada exigem escolher a forma de pagamento na hora (a baixa precisa de uma forma).

### As telas do "vários títulos" (o que você vê e onde clicar)

- **Como abrir:** numa linha de **saída** Pendente ou Parcial, clique em **Buscar…** (ou **Continuar**, na Parcial). Abre uma janela grande (no celular ocupa a tela toda). Entrada (crédito) continua abrindo a janela de sempre.
- **Topo da janela (sempre à vista):** Extrato, Já conciliado (só quando continuando), Marcado, **Falta**/Passou/Fechou, barra de progresso e os botões. O botão muda: **Conciliar** (fecha o valor), **Conciliar parcial** (falta valor — pede confirmação mostrando quanto vai faltar) e **Passou do valor** (bloqueado; desmarque algum título).
- **Sugestão:** quando um grupo de títulos fecha exatamente o valor, aparece "Sugerido: N títulos fecham o valor — Marcar". É só ajuda; nada é marcado sozinho.
- **Ordem da lista:** com o Vencimento "inicial" aberto (sem data de início), os títulos vêm **do mais próximo da data da linha do extrato para o mais distante** (vencidos antes dos futuros quando empatam) — assim os mais prováveis ficam no topo e o corte de 500 não esconde os próximos. Com data de início definida, a lista vem por vencimento crescente.
- **Filtros (numa linha; no celular ficam atrás do botão "Filtros"):** Vencimento (seletor em pílula padrão, com setas), Condição (marcar várias — inclui "Não informado" e "Outros"), busca por texto, Valor aproximado com tolerância (Exato/±5%/±10%/±25%). Período e condição/tolerância ficam lembrados por usuário; busca e valor, não. "Limpar filtros" zera tudo.
- **Lista:** vencimento, fornecedor + nota, categoria, condição, parcela, origem (Importada antiga / DDA) e valor (= saldo do título). No celular vira cards. "Marcar todos os filtrados" e "Desmarcar tudo". A marcação **é mantida ao trocar o filtro**; o topo avisa "N marcados fora do filtro". A lista mostra até 500 títulos (avisa quando corta — refine o filtro).
- **Forma de pagamento da baixa:** só aparece se algum título marcado não tem forma de pagamento cadastrada; vem com PIX escolhido, troque se precisar.
- **Já conciliado nesta linha:** ao reabrir uma linha Parcial, os títulos já baixados aparecem travados, cada um com **Desfazer** (pede confirmação: a baixa é estornada e o título volta a ficar em aberto).
- **Rodapé da janela:** Cadastrar despesa · Transferência entre contas · Ignorar · **Modo avançado** (janela antiga: juros/multa/desconto, baixa já registrada, somar outro lançamento do banco). Na janela antiga há o link "Conciliar vários títulos de uma vez" para voltar.
- **Na lista do extrato:** a linha Parcial tem selo amarelo "Parcial", "Já conciliado R$ X (N títulos) · falta R$ Y", botão **Continuar** e **Desfazer** (aviso de que estorna as baixas). Há o card **Parciais** no topo (quantidade e quanto falta completar) e a opção **Parciais** no filtro de status. Linha conciliada por várias rodadas mostra "Vários títulos: N baixa(s)"; o Desfazer dela também avisa que estorna as baixas.

## A janela "Buscar…" (o que é este lançamento?)

Mostra, para o lançamento clicado:

- **Janela de período** (janela "Vários títulos", aberta a partir de uma linha — desde 12/2026): mostra **todos os boletos vencidos ainda em aberto + os que vencem até 15 dias depois da data do débito** (antes abria só em "Este mês" e escondia justamente o boleto vencido que o débito pagou — aí a pessoa achava que "não estava no sistema" e lançava a despesa de novo, em duplicidade). Um aviso diz "Mostrando vencidas em aberto + até 15 dias depois do pagamento". Mexer no seletor de período passa a valer o que você escolheu (e isso **não** fica salvo como seu período padrão). Na janela antiga (Modo avançado) continua ±15 dias, ajustável para ±30, ±60 ou Tudo.
- **Busca** por fornecedor, descrição ou nº da nota — vale para as duas listas.
- **Boletos em aberto no Contas a Pagar** (só para saídas): TODOS os não conciliados do período, com fornecedor, NF, parcela, vencimento e saldo. Os que fecham com o valor do extrato ganham a etiqueta verde **"valor bate"** e vêm primeiro. Dá para marcar **um ou mais** (um débito pagando vários boletos).
- **Contas a receber em aberto** (só para ENTRADAS/créditos): espelho do de cima. Quando o dinheiro caiu no banco/Asaas (PIX na chave da empresa, transferência, PIX gerado no escritório), a janela lista as contas a receber em aberto do período (cliente, pedido, parcela, vencimento, saldo), com **"valor bate"** nas que fecham. Marque a do cliente, escolha a **forma de pagamento** e **Conciliar** — a **baixa é dada ali mesmo, na conta do próprio extrato**, e o crédito já fica conciliado (um passo só; não precisa ir ao Contas a Receber antes). Se o valor do extrato for menor, a última fica **parcial**; se sobrar, o excedente vira **diferença** com motivo. Se a conciliação **quita** a parcela, o boleto/PIX que estiver em aberto no Asaas é **cancelado automaticamente** (o cliente não consegue pagar em dobro); baixa parcial não cancela.
- **Pagamentos/recebimentos já baixados sem par no extrato**: baixas registradas que ainda não foram amarradas — para o caso de a baixa já existir com data/valor um pouco diferentes.
- **"+ Somar outro lançamento do banco"**: o caso raro de 2 PIX pagarem 1 boleto — marca-se os dois lançamentos.
- Ao marcar boleto em aberto: **forma de pagamento** (o sistema sugere pela descrição: PIX/TED/boleto) e campos de **juros, multa e desconto** — o extrato traz o total que saiu, o sistema separa. O rodapé mostra a conta fechando ao vivo: quita tudo, fica **parcial** no último boleto (mostra quanto sobra) ou aponta o que não fecha.
- **Diferença de valor** (quando só há baixas registradas marcadas e não fecha): dá para conciliar mesmo assim, mas é **obrigatório dizer o que é** (tarifa do banco, juros pagos a mais, desconto, arredondamento, erro de lançamento, outro+descrição). A diferença e o motivo ficam gravados e aparecem em âmbar na linha conciliada — nunca somem.
- No rodapé da janela: **"Cadastrar despesa"** (só em saída: nunca foi lançada no sistema — ver seção abaixo), **"Cadastrar receita"** (só em entrada: dinheiro que não é venda do app — ver seção abaixo), **"Transferência entre contas"** (ver seção abaixo) e **"Ignorar"** (tarifa; pede o motivo).

## Créditos IDENTIFICADOS (Venda NNNN = pedido NNNN) — certeza, não sugestão

No extrato da Conta PJ (PDF), as linhas "Recebimento de cobrança - **Venda 1557** - 1/1" trazem o número da venda — e a numeração é **compartilhada** com o app (Venda 1557 = pedido 1557). O sistema usa isso como **identificação com certeza**:

- A linha mostra um painel **verde**: **"✓ Venda 1557 · parcela 1/1"** + pedido, cliente e a baixa correspondente. O botão vira **"Confirmar"** (não é palpite por valor).
- Se a baixa é R$ 1,50 maior que o crédito, é o **boleto com tarifa**: ao confirmar, a diferença fica registrada e a **despesa da tarifa é gerada** automaticamente.
- Se a venda foi identificada mas o **valor não fecha** (nem com a tarifa), o painel fica **âmbar** com o motivo — nada é conciliado sem conferência.
- Botão **"Confirmar identificadas (N)"** no topo: confirma de uma vez todas as identificadas que fecham (exato ou com tarifa) — um clique do usuário; as que não fecham ficam para análise. Nada roda sozinho.
- Sem identificação (ex.: PIX de cliente, sem nº de venda), vale a **sugestão** por valor/data como sempre — claramente separada das identificadas.
- Se os lançamentos foram importados antes desse recurso, **reimporte o mesmo PDF** (não duplica) — a identificação é preenchida nas linhas existentes.

## Diferença composta (juros E tarifa juntos) — decompor

Quando o crédito não fecha com a baixa por **mais de um motivo** (ex.: cliente pagou boleto com **juros de R$ 16,64** e o banco descontou a **tarifa de R$ 1,50** → diferença de R$ 15,14), use o quadro **"Decompor a diferença"** no Buscar…: campos **Tarifa / Juros-multa / Desconto**, com atalho **"+ Tarifa do boleto (R$ 1,50)"**. Ao digitar a tarifa, o app **recalcula o restante** e oferece **"usar R$ X como juros/multa"** com um clique. Fecha quando `banco = baixa + juros − tarifa − desconto`; a tarifa decomposta **gera a despesa automaticamente**. O motivo composto fica registrado na linha ("Juros/multa R$ 16,64 · Tarifa R$ 1,50"). Para diferença de motivo único, o seletor simples continua disponível.

## Pix comum/cartão "Aguardando conciliação" — confirmar um título informado no Caixa (09/2026)

Desde 09/2026, Pix comum e cartão informados no **Caixa** (conferência de entregas, especial ou normal, e Cobrança em Rota) **não quitam mais sozinhos**: a linha nasce no ledger sem conta financeira e marcada como "aguardando" — é aqui, na Conciliação Bancária, que ela vira baixa de verdade.

- No **Buscar…** de um crédito, essas linhas aparecem junto com as demais "achadas em outras contas", mas com o rótulo **"Aguardando conciliação (Pix/cartão informado)"** em vez de "SEM banco" — a diferença importa: "SEM banco" continua reservado ao caso raro de uma baixa **já confirmada** só sem conta cadastrada (config faltando); "Aguardando conciliação" é o funcionamento **normal** de todo Pix/cartão do Caixa até este passo.
- O caminho é o mesmo do "banco errado" (ver seção acima): busque pelo cliente, pedido, valor ou parcela, encontre a linha e clique em **"Corrigir para esta conta"**, escolhendo a conta do extrato.
- A diferença é o que acontece por baixo: como a linha ainda não estava confirmada, corrigir a conta **também confirma o pagamento** — a parcela é recalculada na hora (some no valorPago, muda de status para PARCIAL/PAGO conforme o caso) e some o selo "aguardando conciliação" do título (ou continua, se sobrar outra linha aguardando na mesma conta).
- A mensagem de confirmação avisa: **"Confirmado! O Pix/cartão informado no Caixa bateu com o extrato — vinculado a `<banco>` e a parcela foi atualizada."**
- **Pedido ESPECIAL (10/2026):** se o crédito confirmado no extrato do banco (Pix, transferência, boleto… qualquer crédito conciliado a uma baixa) pertence a um pedido **especial (ZZ#)**, o pedido **vira pedido normal** na hora e entra na fila de Notas Fiscais. A mensagem acrescenta *"Pedido ZZ#x virou #y — emitir NF-e"*; na conciliação em grupo aparece *"N pedido(s) especial(is) convertido(s) em pedido com NF"*. A NF-e **não** é emitida sozinha. Pedido cancelado, excluído ou devolvido nunca é convertido. Uma varredura a cada 10 min pega o que tiver escapado (últimos 3 dias, e nunca antes de 21/10/2026).
- Se o título tiver **mais de uma** forma aguardando (ex.: parte em Pix, parte em cartão, cada uma num lançamento diferente do extrato), cada uma é confirmada separadamente, no seu próprio lançamento — a parcela vai virando PARCIAL e depois PAGO conforme cada uma bate.
- **Enquanto não confirmado**, o título aparece em **Financeiro → Contas a Receber** com o selo "Aguardando conciliação" e **não é tratado como inadimplente** em nenhuma tela (não bloqueia venda, não entra na régua) — ver [contas-receber.md](contas-receber.md).

## Baixa no banco errado — ver e corrigir

Se uma baixa foi lançada em **outra conta** (ex.: despesa baixada "no Sicoob" mas o dinheiro saiu da Conta PJ), ela não aparece na conciliação da conta certa. Ao **buscar** no Buscar… (fornecedor, valor, pedido…), o app mostra a seção âmbar **"Achadas em OUTRAS contas (banco errado?)"** com o banco onde a baixa está. O botão **"Corrigir para esta conta"** move a baixa para a conta do extrato. Depois é só marcar a baixa e Conciliar. Não precisa estornar na mão.

## Lançar tarifas em lote (várias despesas de uma vez) e já conciliar

Para **tarifas repetidas** — taxa de boleto, taxa de PIX do Asaas, cada uma com seu número de fatura — não precisa cadastrar uma por uma:

- Todo lançamento **pendente** (entrada ou saída) tem uma **caixinha de seleção** (há um "selecionar todos" no cabeçalho). Com linhas marcadas, a barra verde oferece: **Conciliar com o par (N)** — fecha as que têm identificação ou sugestão; **Lançar despesas (N)** — só as saídas, vira despesa paga+conciliada (tarifas repetidas); **Ignorar (N)** — pede UM motivo e aplica em todas.
- Aparece a barra **"N saída(s) selecionada(s)"** → botão **"Lançar despesas e conciliar"**.
- No pop-up, escolha **uma vez só**: o **fornecedor** (ex.: Asaas), a **categoria da DRE** (ex.: Tarifas de Boletos) e a **forma de pagamento** (ex.: Depósito bancário). A prévia lista todas as linhas com valor e total.
- Ao confirmar, **cada linha vira sua própria despesa** já **paga e conciliada**, no banco deste extrato — mantendo a descrição e o nº do documento do banco (cada tarifa fica identificável). Não precisa clicar em "Conciliar" depois.
- Se alguma falhar (ex.: já tinha sido tratada), as demais são lançadas normalmente e o pop-up mostra a lista das que não deram certo. Máximo de 200 por vez.
- Só **saídas pendentes** entram no lote (as entradas/"cobranças recebidas" não têm caixinha).

## Transferência entre contas (dinheiro movido entre os bancos da empresa)

Para lançamentos que são dinheiro **da própria empresa trocando de conta** (ex.: "PIX RECEBIDO - OUTRA IF - MESMA TIT.", TED entre os bancos da casa) — **não é receita nem despesa** e não deve ser conciliado com boleto nenhum:

- **Buscar… → "Transferência entre contas"**: escolha **de qual conta veio** (se o dinheiro entrou) ou **para qual conta foi** (se saiu). Se a outra conta não estiver cadastrada, escolha **"Conta fora do sistema"**. Observação é opcional.
- A conta de destino/origem pode ser a **conta do sócio ("Banco Clarkson")**: é assim que se registra o dinheiro da empresa repassado ao sócio. Ela aparece no fim da lista de contas e nunca vem pré-selecionada. Vai para o **Relatório para a contabilidade** (Financeiro → Saldos por Conta) e, como toda transferência, **não entra na DRE nem no Fluxo de Caixa**
- A linha sai dos pendentes com a etiqueta roxa **"Transferência"** (mostra de/para qual conta) e pode ser **desfeita** pela setinha — desfazer apaga a transferência junto.
- A transferência aparece na tela **Saldos por Conta**: coluna própria **"Transf. ±"** por conta (entra no Resultado) e linha roxa **"transferência"** no extrato da conta — separada de recebimentos e pagamentos, do jeito que a contabilidade espera.
- Linhas pendentes cujo texto do banco indica transferência ("MESMA TIT.", "TRANSF") mostram uma dica roxa apontando esse botão.
- Filtro de status da tela tem a opção **"Transferências"**; o cartão do topo mostra **Ignorados / Transf.**

Ao confirmar com boleto em aberto marcado: a baixa é criada com a **data e o banco do próprio extrato** (igual ao botão "Baixar" do Contas a Pagar) e o lançamento já fica conciliado.

## Lançar despesa pelo extrato — "Lançar e conciliar" (a saída nunca foi lançada)

Acessível pelo rodapé da janela Buscar… (**"Cadastrar despesa"**). Desde 12/2026 é **um passo só**: o botão **"Lançar e conciliar"** (fica no TOPO da janela; **Enter** também envia) cria a despesa **já paga** e **já concilia a linha do extrato**, tudo junto — não existe mais o segundo clique em "Conciliar" (quem esquecia deixava a despesa paga sem par no extrato). Se a linha já foi tratada (clique duplo, outra pessoa), o sistema responde "já foi conciliada, recarregue a tela" e **não cria nada** — antes três cliques criavam três despesas e três fornecedores.

O que a janela traz e pede:
- **Fornecedor:** se o banco informou o CNPJ/CPF (PIX costuma trazer) e ele está cadastrado, o fornecedor já vem **escolhido** ("achado pelo CNPJ do banco"). Se não está cadastrado, **"+ Cadastrar novo"** vem com o **nome sugerido a partir do texto do banco quando dá para extrair** (se não dá, o nome vem **vazio** e você digita) e o **CNPJ já preenchido** e o fornecedor nasce **com o CNPJ**; o 2º PIX do mesmo CNPJ reaproveita o mesmo fornecedor (mesmo que o nome digitado seja outro). Aparece o aviso "já existe um parecido" para você usar o existente. Se já existir no sistema uma **conta a pagar que parece ser esta** (mesmo fornecedor/valor/data), a janela mostra o aviso **"já existe uma conta que parece ser esta"** antes de lançar, para você conciliar com ela em vez de criar outra em duplicidade. O CNPJ só vale se o **dígito verificador** conferir — os 14 dígitos de um **código de PIX** parecem CNPJ mas não são, e o sistema não os usa.
- **Descrição**, **categoria da DRE (obrigatória)** e **competência — o mês a que a despesa pertence (obrigatória)**, com atalhos "Mês do pagamento" / "Mês anterior" (energia de outubro paga em 30/11 pertence a outubro). A competência fica sempre no dia 1 do mês.
- **Forma de pagamento (obrigatória):** vem **sugerida pelo texto do banco** — só quando aparece "Pix" → Pix; "TED"/"DOC"/"transferência" → Transferência bancária; "título"/"DÉB.TIT.COMPE"/"boleto"/"cobrança de título"/"pagamento de conta" → Boleto bancário ("DÉB.TÍTULO COBRANÇA" é boleto, **não** Pix; "cobrança" sozinho não sugere nada). **Pix nunca vira boleto, e boleto nunca vira Pix.** Se o banco não diz, a forma fica **vazia** e você escolhe.
- **Documento do banco** (somente leitura): o código que o banco mandou (do PIX/boleto). Ele fica na observação da baixa ("Doc. do banco: …"); **não** vai para "Nº da nota". O **Nº da nota** é opcional e vem vazio — preencha só se souber a nota fiscal.
- **Vencimento** (opcional; padrão = data do pagamento), **juros/multa** (o extrato traz o total que saiu; o sistema separa: valor do boleto = total − juros − multa; juros + multa nunca podem igualar/passar o total). Não há campo de observações neste modal.
- Antes de confirmar, a janela avisa o que vai ficar registrado (quem lançou e quando — histórico `LANCAR_E_CONCILIAR`).

A despesa nasce no banco do extrato, com a data e o valor da linha, e **não é enviada ao Conta Azul** (o CA é somente leitura). Para desfazer, use o **Desfazer** da linha (ver "Desfazer" acima: manter a baixa ou estornar e reabrir). O **lote de tarifas** (seção acima) continua com categoria e competência opcionais — é outro fluxo.

## Cadastrar receita pelo extrato (a entrada NÃO é uma venda do app) — 12/2026

Para dinheiro que entrou no banco e **não tem venda, pedido nem título** no app: ressarcimento, indenização, ou um recebimento de saldo que vinha do sistema antigo. Abra **Buscar…** na linha de **entrada** pendente e clique em **"Cadastrar receita"**. Numa saída esse botão não existe (o sistema recusa).

**Antes de usar:** se o cliente pagou um título que já está em aberto no Contas a Receber, **não** cadastre receita — marque o título na janela Buscar…. Se já existir um recebimento que parece ser este, a janela avisa, oferece **"Conciliar com ela"** e só deixa cadastrar se você marcar **"É outra receita — cadastrar mesmo assim"** (cadastrar de novo contaria o mesmo dinheiro duas vezes).

**O que você preenche:** cliente (já cadastrado; inativos também aparecem), histórico (do que se trata), categoria, forma de pagamento (vem sugerida pelo texto do banco quando dá) e competência (o mês a que o dinheiro pertence). **Data, valor e banco vêm da linha do extrato** e não se digitam.

**As duas categorias:**
- **Ressarcimentos e Indenizações** — aparece em "Outras receitas" na DRE e **soma no resultado**.
- **Recebimento de Saldo Anterior (sistema antigo)** — aparece em "Outras receitas" na DRE **só como informação** (não soma no resultado).

**O que o sistema faz, num passo só:** cria a conta a receber **já recebida** (rótulo "Avulsa" no Contas a Receber) e deixa a linha **conciliada**. **Não** cria pedido, venda nem nota fiscal, **não** entra no faturamento, em metas, comissão ou histórico de compras do cliente, **não** passa pelo Caixa e não manda nada ao cliente. Clique repetido ou duas pessoas na mesma linha: só uma receita é criada.

Para voltar atrás, use o **Desfazer** da linha (ver "Desfazer" acima). Pedido feito pelo agente (Luke) cai na fila de **Autorizações** e só vale depois que o administrador autorizar.

## O que a tela mostra

- **KPIs**: Pendentes (com valor a conferir), Conciliados (valor batido), Ignorados, e **"Só no app"** — baixas registradas nesta conta que não bateram com nenhum lançamento do extrato.
- **Filtros**: conta (obrigatório), período e status. O período usa o seletor único em pílula padrão do sistema, com presets **Hoje · Últimos 7 dias · Últimos 30 dias · Este mês · Este ano** e um **calendário** no mesmo menu (clique no dia inicial e depois no dia final: aplica na hora, sem De/Até nem Aplicar) e **setas ‹ ›** que pulam o período inteiro. Aqui **não existe "Todo o período"** (o extrato sempre precisa de um intervalo de datas). Fica lembrado por usuário o **preset** escolhido (recalculado a partir de hoje a cada abertura); padrão: Últimos 30 dias.
- **Filtro da lista** (desde 10/2026, roda em cima do que já foi carregado — não busca de novo no servidor):
  - Botões em pílula **Todos / Créditos / Débitos** para separar entrada de saída (fica lembrado por usuário).
  - **Campo de busca**: procura na descrição do banco, no nome identificado, no documento/CNPJ e no texto da conciliação, **sem diferenciar maiúscula/minúscula nem acento**; também reconhece **valor** digitado em qualquer formato (`330,10`, `330.10`, `1.250,00`, `1.250`, `330`) e acha o lançamento daquele valor exato (tolerância de 1 centavo). Não fica salvo ao reabrir a tela.
  - **"Mais filtros" → faixa de valor** (De R$ / Até R$), para casos tipo "tudo acima de R$ 500". Também não persiste.
  - Contador **"Mostrando X de Y lançamentos"**, soma dos valores filtrados (verde = entradas, vermelho = saídas) e botão **Limpar**.
  - **"Selecionar todos"** e as ações em lote (Conciliar com o par / Lançar despesas / Ignorar) valem só para o que está **visível** com o filtro aplicado — mudar o filtro com algo marcado zera a seleção. Já **"Conciliar automático"** e **"Confirmar identificadas"** continuam agindo sobre **todo o período** (ignoram o filtro da lista), e a janela **Buscar…** de qualquer linha sempre enxerga todos os pendentes do período, filtrados ou não.
- **Lista do extrato**: data, descrição do banco, valor (verde = entrou, vermelho = saiu), status e a coluna de conciliação. Conciliação automática aparece com 🪄.
- **"De quem é esse lançamento?"** — abaixo da descrição, tudo o que dá para saber:
  - **Beneficiário e nº do documento**, quando o arquivo do banco traz (nem todo banco traz).
  - **CNPJ/CPF achado no texto** (comum no PIX) cruzado com o cadastro de fornecedores → nome da empresa. CPF mascarado pelo banco (***.851.799-**) vira "Provavelmente Fulano (CPF parcial)" quando bate um único cadastro.
  - **"Mesmo valor de: FORNECEDOR (vence dd/mm)"** — boletos em aberto com o valor exato mas vencimento em OUTRA data (os com data E valor exatos já viram sugestão com botão Conciliar). "DÉB.TIT.COMPE EFETIVADO" é o texto padrão do banco para boleto pago por compensação e **não diz quem recebeu** — quando o banco não manda o beneficiário, a pista é o valor.
- **Card "Baixas do app sem par no extrato"** (expansível): baixas órfãs — data/valor errado na baixa, conta errada, ou extrato ainda não importado.

## Regras do matching (como o sistema sugere)

- **Baixa já registrada**: mesma conta financeira, valor igual (±R$ 0,01, juros e multa incluídos) e data até 3 dias de diferença.
- **Boleto em aberto** (só saída): valor igual (±R$ 0,01) **e vencimento no MESMO dia** do débito — regra estrita de propósito; vencimento em outro dia não vira sugestão, vai para a janela Buscar….
- Uma baixa do app só concilia com **um** lançamento do extrato (e vice-versa).

## Situações comuns

- **Boleto pago com juros**: o extrato mostra o total (boleto + juros + multa). Se a baixa já foi registrada com juros, concilia normal. Se o boleto está em aberto, use Buscar… → marque o boleto → informe os juros — a conta fecha e a baixa nasce certa.
- **Um débito pagando vários boletos**: Buscar… → marcar os boletos (a soma aparece ao vivo). Todos menos o último precisam ser cobertos por inteiro; o último pode ficar parcial ou ser quitado com desconto.
- **2 PIX pagando 1 boleto**: Buscar… → "+ Somar outro lançamento do banco".
- **Tarifas e rendimentos**: não são contas do sistema — Buscar… → Ignorar (o motivo fica registrado).
- **Boleto da Conta PJ (crédito líquido da tarifa de R$ 1,50)**: o crédito no extrato vem R$ 1,50 menor que a baixa (tarifa descontada). A conciliação **reconhece sozinha** esse padrão: a sugestão aparece com o aviso da tarifa e, ao **Conciliar**, o sistema registra a diferença como "Tarifa/taxa do banco" **e gera automaticamente a despesa da tarifa** (R$ 1,50, fornecedor do boleto, categoria Tarifas de Boletos, já paga na Conta PJ, **só no app**). **Desfazer** a conciliação cancela a despesa da tarifa junto.
- **Dinheiro movido entre as contas da empresa** (mesma titularidade): Buscar… → **Transferência entre contas** (não usar Ignorar — assim o movimento aparece em Saldos por Conta).
- **Nada aparece na janela**: aumente a janela de período (±30/±60/Tudo) ou confira se a despesa foi lançada; se nunca foi, "Cadastrar despesa" ali mesmo (e antes de lançar, confira na janela "Vários títulos" se o boleto não está **vencido em aberto** — ela já mostra os vencidos).
