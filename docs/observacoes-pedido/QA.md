# QA — Observações no pedido até a entrega (03/12/2026)

**Veredito: REPROVADO** (1 defeito no romaneio impresso). O resto do fluxo passou com front e back integrados.

Ambiente: backend :3077 + Vite :5173, banco `hardt_obspedido`, Chrome headless (puppeteer), 1366x768 e 375x740.
Capturas e PDFs: `/private/tmp/claude-501/-Users-clarksonneitzel-Library-CloudStorage-GoogleDrive-clarksonneitzel-gmail-com-Meu-Drive-appsheet-Conta-Azul-CA-Hardt/787e54d5-e131-4965-9016-bceea8d6d5b0/scratchpad/qa-capturas/` (scripts `qa_*.js` um nível acima).

## Defeitos

**D1 (bloqueia) — romaneio parte a linha do pedido entre folhas.** `DetalhesCargaModal.jsx`, `pesoRoteiro`.
1. Carga com 40 pedidos, cada um com 3 informações curtas ("ligar antes de ir M0x0z", autor Ana).
2. Embarque > carga > Relatório / Imprimir > PDF A4.
3. A "Pt. 1" e a "Pt. 2" estouram a folha: continuação sem título, linhas 996014 e 996036 cortadas, e a observação sai no topo da folha seguinte sem o número do pedido. O cálculo prevê 22 pedidos por folha; cabem cerca de 15.
Evidência: `11-romaneio-QAZ-E.pdf`, `pgE-folhas.png`. Com 40 pedidos de 1 informação, o rodapé de assinaturas cai sozinho em folha extra (`11-romaneio-QAZ-D.pdf`).
Sugestão ao dev: peso maior por informação curta (ocupa 2 linhas) e `tr { break-inside: avoid }`.

**Ressalva R1 (decisão do dono) — pedido ABERTO/ERRO sem informação não tem como receber a primeira pela tela.** O cartão só tem "Editar", que não mostra o bloco (375 e 1366; pedidos 991007/991008). Inclui pedido recém-aprovado da fila do site. Está descrito no manual e na novidade; o plano (seção 3) diz que PENDENTE aceita.

**Menor R2** — ao salvar a 30ª informação o botão some e o foco vai para o `body`.

**Anterior à mudança (inferido: sem informação o peso é o mesmo de antes; não rodei a versão antiga)** — 70 pedidos sem informação: rodapé da Pt. 1 cai em folha extra (`9-romaneio-3190.pdf`). 1 pedido com 30 x 485 caracteres: nada se perde, mas gasta 8 folhas (`9-romaneio-3189.pdf`).

## Passou
| Caso | Resultado |
|---|---|
| Incluir pela aba Pedidos (3x pelo teclado, clique triplo, Esc, vazio, 501) | 3 registros, sem duplicata; foco volta ao botão; autor/hora; selo; linha do tempo |
| Popup aberto e pedido entregue por fora (quadro Delivery e conclusão do motorista) | 409 com frase, texto preservado, sem Salvar; POST direto 409; retry da antiga 200 |
| "Desfazer entrega" (tela) e estorno do motorista (API) | volta a aceitar e grava |
| Corrida (transação segurando a linha e marcando ENTREGUE) | POST esperou 2,5 s e deu 409; 5 envios com a mesma chave = 1 registro |
| Entregue, quadro Entregue, devolvido, cancelado, limite 30, inexistente | 409/404 com code; tela só leitura |
| Permissões (adm, vend, outro, prod; sem token) | 403/401 como no plano; produção só lê, sem botão |
| Sem rede / falha no GET | texto mantido, reenvio grava 1; "Tentar de novo" recupera |
| API da Ana (pedido, fila, Kit, repetição, telefone errado, alheio, ambíguo, entregue, 501, INT4, chave errada) | conforme contrato; aparece na tela com selo Ana |
| Fila site e Kit Festa aprovadas | aparecem no pedido gerado, sem duplicar |
| Motorista, Delivery, carga, fila do site, Kit, consulta em Atendimentos | texto completo, sem rolagem lateral; HTML sai literal |
| Vazamento: payload NF-e venda/bonificação, 4 mensagens WhatsApp (transporte interceptado), recibo especial em lote (PDF), tela de impressão, etiqueta, site público (2 serviços), leitura da Ana | texto interno ausente em todos; `Pedido.observacoes` intacto |
| Editar e salvar pedido (tela, PUT 200) | salvou; informação acrescentada sobreviveu |
| Novidade (1366/375/320, e aberta pelo app) | sem rolagem lateral, 5 blocos abertos, sem link, sem og:image |
| `npm test` / build (saída fora do projeto) | 961: 954 ok, 0 falhas, 7 pulados / ok |

## Não testado
- Safari/iPad, PWA e AirPrint: só no aparelho. PDF do Chrome não garante a mesma paginação.
- Produção (tabela criada no `db push`; gravar, republicar e ler).
- DANFE de nota autorizada e agenda Google (sem integração local; agenda sem referência ao campo no código).
- Criar pedido novo do zero pela tela (só edição). Itens E do plano (separação/conferência) não fazem parte da entrega.

Dados de teste deixados no banco local: prefixos `QAX-`, `QAY-`, `QAZ-`; Kit Festa 990201 e fila 991101 aprovados; cliente `OBSQA-CLI` com vendedor e condição de pagamento alterados.

---

# Rodada 2 — reteste focado (03/12/2026)

**Veredito: PASSOU COM RESSALVAS.** D1, R1 e R2 da rodada 1 resolvidos nos cenários pedidos. Sobraram 4 pontos menores.

Ambiente: backend :3077 (iniciado do zero) + Vite :5173, banco `hardt_obspedido`, Chrome headless 1366x768 e 375x740; PDFs A4 conferidos folha a folha pelo texto (`pdftotext`) e por imagem. Comparação com a versão anterior: frontend do HEAD copiado para o rascunho (:5174).
Evidências: `/private/tmp/claude-501/-Users-clarksonneitzel-Library-CloudStorage-GoogleDrive-clarksonneitzel-gmail-com-Meu-Drive-appsheet-Conta-Azul-CA-Hardt/787e54d5-e131-4965-9016-bceea8d6d5b0/scratchpad/r2/` (scripts `r2_*.js` um nível acima).

## Romaneio
| Carga | Folhas de romaneio | Resultado |
|---|---|---|
| 40 x 3 informações | 3 | ok (14/14/12 pedidos) |
| 40 x 1 | 2 | ok |
| 40 sem informação | 1 | ok, igual ao HEAD |
| Misto realista: 38 (33 info), 62 (27 info), 20 x 2 de 498 car. | 3 / 4 / 7 | nenhuma linha partida, nenhuma marca perdida, nenhuma folha só de assinaturas |
| A partir da janela estreita (375): 40x3, 40x1, 40x0, misto | igual a 1366 | ok |
| 1 pedido com 9 x 480, ou 30 curtas | cabe | ok |

## Passou
| Item | Resultado |
|---|---|
| ABERTO e ERRO vindos de aprovação da fila do site (1366 e 375) | "Detalhes" abre, grava a 1ª informação, selo no cartão, foco no botão; "Editar" abre a edição; como vendedor, editar e salvar = PUT 200 e a informação sobrevive |
| API da Ana (PEDIDO, FILA, KITFESTA) | chave nova com texto repetido grava; mesma chave + outro texto 409 `CHAVE_REUTILIZADA`; mesma chave + mesmo texto `jaGravado`; número ambíguo, 5 envios simultâneos = 1 linha, entregue, telefone errado, chave errada 401 |
| Tela com falha de rede | sem chegar ao servidor e com resposta perdida: reenvio grava 1; texto editado após a falha é salvo; voltar ao texto original não duplica; recusa por chave mantém o texto e o 2º Salvar grava |
| Excluir da fila o registro convertido, pela tela (site e Kit Festa, 1366 e 375) | informações (Ana e app) continuam no pedido, na lista e no popup |
| 30ª informação (clique e Ctrl+Enter) | foco vai para o aviso, visível e sem nada por cima; 31ª = 409 |
| Fumaça | 3x pelo teclado, clique triplo, vazio, Esc; entrega com popup aberto bloqueia e mantém o texto; quadro Entregue; POST 409; vendedor alheio e produção 403 |
| `npm test` / build (saída no rascunho) | 967: 960 ok, 0 falhas, 7 pulados / ok |

## Ressalvas (menores)
- **R2-1** — pedido gigante (1 pedido com 30 x ~480 car.): quebra em várias folhas, a continuação sai sem o número e os rótulos das assinaturas caem sozinhos numa folha (`rom-desk-G.pdf`, f5). Com 16 x 480 a continuação sai sem número, mas as assinaturas vão junto de texto.
- **R2-2** — carga com informação e muitos clientes de nome curto (56 pedidos, 1 informação): a Pt. 1 estoura por 1 linha e sai folha sem título com 1 pedido + assinaturas (linha inteira). A estimativa dá 16,6 px por linha simples e a real é ~17,4 (`rom-desk-U.pdf`). Cargas sem informação de 44 e 70 pedidos com nomes longos também transbordam, igual ao HEAD.
- **R2-3** — resposta perdida + "Cancelar": a lista não é recarregada (a informação está gravada e não aparece); redigitar o mesmo texto grava em dobro. Reproduzido: banco ficou com 2 linhas iguais.
- **R2-4** — pedido entregue com o popup aberto: depois da recusa o foco cai no `body` (texto e aviso continuam na tela).

## Não testado
Safari/iPad, PWA, AirPrint e a paginação do romaneio no WebKit (`break-inside` em linha de tabela só provado no Chrome). Produção (tabela no `db push`; gravar, republicar e ler). Estado ERRO foi simulado no banco.

Dados de teste deixados no banco local: prefixos `QA2R-`, `QA2S-`, `QA2F-`, `QA2A-`, `QA2U-`, `QA2C-`.
