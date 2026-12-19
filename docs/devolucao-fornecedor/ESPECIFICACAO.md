# Implementar NF-e de DEVOLUÇÃO A FORNECEDOR no CA-Hardt (emissão pela Focus NFe)

## Contexto
O CA-Hardt (Node.js + Express + Prisma/PostgreSQL, frontend React) já emite NF-e pela **Focus NFe**:
- `backend/services/focusNfeService.js`: cliente HTTP (`emitir`, `consultar`, `cancelar`, `cartaCorrecao`, `enviarEmail`, `baixarArquivo`; ambiente por `FOCUS_NFE_AMBIENTE`).
- `backend/services/focusNfeEmissaoService.js`: monta e emite **venda** (`montarNotaVenda`/`emitirVenda`), **bonificação** (`montarNotaBonificacao`), **devolução de venda** (`emitirDevolucao`) e **devolução de bonificação** (`montarNotaDevolucaoBonificacao`/`emitirDevolucaoBonificacao`).
- Contrato e aprendizados: `backend/docs/focus-nfe-api.md`. Manual da tela: `backend/manuais/abas/notas-fiscais.md`.

Hoje **não existe** devolução a fornecedor: todas as devoluções do app são de ENTRADA (cliente devolvendo para nós, `tipo_documento: 0`, CFOP 1201/1202 ou 1949/2949). Precisamos emitir a devolução de uma COMPRA: nota de **SAÍDA** com o **fornecedor como destinatário**.

A contabilidade (Kontisa) confirmou em 17/12/2026:
> "pode emitir com o CSOSN 900 e destacar conforme a quantidade que irá devolver, mesma aliquota e a base tbm considerar da nota de origem"
> "Não precisa destacar IBS e CBS"

Caso real de teste: NF-e da **Seara** nº **1558113**, série 1, emitida em 16/12/2026, chave **42261202914460043801550010015581131262243733**. Item 1: **BANHA SUINA 18KG**, código 205388, NCM 15011000, CEST 1708701, CFOP 5102, 10 CX a R$ 207,54 = R$ 2.075,40; ICMS CST 00, origem 0, modBC 3, base 2.075,40, 12%, ICMS 249,05; IPI CST 51 sem valor; sem ST. Emitente: SEARA ALIMENTOS LTDA, CNPJ 02.914.460/0438-01, IE 260.326.259, Rod. Antônio Heil, 4155, Itaipava, Itajaí/SC, CEP 88316-003. A observação da nota diz: "NF DEVOLUCAO ARQUIVO XML ENVIAR PARA O ENDERECO: NFESEARA@SEARA.COM.BR". Precedente: em 29/04/2025 a Hardt emitiu a NF 75204 de devolução à Seara no CFOP 5.201.

## 1. Regra fiscal (fechada com a contabilidade)

> **VALIDADE (adicionado 19/12/2026): só Simples Nacional, até 31/12/2026.** A regra abaixo (CRT 1 + CSOSN 900) foi aprovada pela Kontisa apenas para o Simples. A Hardt passa ao regime normal (CRT 3) em 01/01/2027 (`nfeTributacaoService.regimeParaData`). Para emissões a partir dessa data o serviço **falha fechado**: `montarPrevia` e `emitir` recusam com HTTP 422 "Devolução a fornecedor no regime normal (a partir de 01/01/2027): aguardando a regra da contabilidade. A nota não foi emitida.", antes de gravar registro ou chamar a Focus. Consultar/cancelar nota já emitida seguem livres. Não inventar regra de regime normal (ICMS/IBS/CBS) aqui: esperar a orientação escrita da contabilidade e então reabrir esta especificação. Em homologação o regime pode ser forçado (`opts.regimeForcado`) para testar a trava.

| Campo Focus | Valor |
|---|---|
| `tipo_documento` | `1` (saída) |
| `finalidade_emissao` | `4` (devolução) |
| `natureza_operacao` | `"Devolucao de compra"` |
| `local_destino` | `1` se fornecedor em SC, `2` se outra UF |
| `consumidor_final` | `0` |
| `presenca_comprador` | `9` (igual à nota de origem da Seara) ou `0` — manter um só valor e registrar no doc |
| Destinatário | dados do **emitente da NF-e de origem**, lidos do XML salvo da `NotaEntrada`: `cnpj_destinatario` (ou `cpf_destinatario`), `nome_destinatario`, `inscricao_estadual_destinatario` + `indicador_inscricao_estadual_destinatario` (1 com IE; 2 sem IE; 9 se CPF), `logradouro_destinatario`, `numero_destinatario`, `complemento_destinatario` (se houver), `bairro_destinatario`, `municipio_destinatario`, `uf_destinatario`, `cep_destinatario`, `pais_destinatario: "Brasil"`. **Não** usar o cadastro de Cliente nem o modelo `Fornecedor` para o endereço (o `Fornecedor` não guarda logradouro/número/bairro/CEP). |
| Emitente | constante `EMITENTE` já existente (Hardt, CRT 1 / Simples) |
| CFOP | **5201** (SC) / **6201** (outra UF) — devolução de compra para industrialização/produção (padrão). Permitir trocar no modal para **5202/6202** (compra para comercialização) quando aplicável. Se o item de origem tiver ST, avisar na tela e sugerir 5411/6411 só para a contabilidade decidir; não trocar sozinho. |
| Itens | copiar da origem: `codigo_produto` (= `cProd` do fornecedor), `descricao` (`xProd`), `codigo_ncm`, `cest` (se houver), `unidade_comercial`/`unidade_tributavel`, `valor_unitario_comercial`/`valor_unitario_tributavel`. Quantidade = a quantidade devolvida (na unidade comercial da origem). Se `uTrib` ≠ `uCom` (Seara: CX e KG), a quantidade tributável é proporcional: `qTrib_origem × qDevolvida / qCom_origem`. `valor_bruto` = quantidade devolvida × valor unitário comercial da origem. |
| ICMS | `icms_situacao_tributaria: "900"`; `icms_origem` = origem do item na nota de origem (Seara: 0); `icms_modalidade_base_calculo` = `modBC` da origem (Seara: 3); `icms_base_calculo` = base do item na origem × (qDevolvida / qCom da origem), 2 casas; `icms_aliquota` = `pICMS` da origem (Seara: 12); `icms_valor` = base proporcional × alíquota, 2 casas. Se a origem tiver `pRedBC`, repetir em `icms_reducao_base_calculo`. Se a origem não tiver ICMS destacado no item (ex.: fornecedor do Simples com CSOSN), **não inventar** base/alíquota: emitir CSOSN 900 sem destaque e mostrar aviso na prévia. |
| Totais de ICMS | deixar a Focus somar; se precisar informar, os campos de total são `icms_base_calculo_total`/`icms_valor_total`. |
| IPI | Se a origem tiver IPI **com valor**: usar `percentual_devolvido` (pDevol) e `valor_ipi_devolvido` (vIPIDevol) proporcionais. Se a origem tiver IPI sem valor (Seara: CST 51) ou não tiver IPI: **omitir** o grupo IPI (o código atual já omite IPI nas devoluções porque CST sozinho gera IPITrib inválido). |
| ICMS-ST | Se a origem tiver ST (`vBCST`/`vICMSST`): destacar proporcional em `icms_modalidade_base_calculo_st`, `icms_base_calculo_st`, `icms_aliquota_st`, `icms_valor_st`. Sem ST (Seara): não enviar. |
| PIS/COFINS | `pis_situacao_tributaria: "99"`, `cofins_situacao_tributaria: "99"`, sem valores (mesmo padrão das devoluções atuais). |
| IBS/CBS | **NÃO enviar** nenhum campo IBS/CBS (`ibs_cbs_*`, `ibs_*`, `cbs_*`). |
| Pagamento | `formas_pagamento: [{ forma_pagamento: "90", valor_pagamento: 0 }]`; sem fatura/duplicatas. |
| Frete | `modalidade_frete: 9` (sem frete), valores de frete/seguro/desconto/outras despesas 0. |
| Referência da origem | **ATUALIZADO 18/12/2026: SEMPRE só no cabeçalho (`notas_referenciadas`), nunca por item — a homologação da Focus recusou a referência por item (321) nesta nota de saída. Ignorar o texto riscado abaixo.** ~~seguir a MESMA regra já provada no app (`refItemLigada()`, chave `nfe_devolucao_ref_item`): com a referência por item ligada, enviar em cada item `chave_acesso_dfe_referenciado` = chave da NF-e de origem e `numero_item_dfe_referenciado` = `nItem` do item na nota de origem, e **NÃO** enviar `notas_referenciadas`. Só com o modo `nunca` enviar `notas_referenciadas: [{ chave_nfe }]` no cabeçalho. **Nunca os dois juntos**: a SEFAZ rejeita quando a referência vai no cabeçalho e por item ao mesmo tempo.~~ |
| Informações complementares | `informacoes_adicionais_contribuinte`, linhas separadas por `#`: `DEVOLUCAO DE COMPRA REFERENTE A NF-e N <serie>-<numero> DE <dd/mm/aaaa> CHAVE <chave>` · `MOTIVO: <motivo digitado>` · `ICMS DESTACADO CONFORME NF-e DE ORIGEM` quando houver destaque · depois os `cfg.textosLegais` ("DOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL." e "NAO GERA DIREITO A CREDITO FISCAL DE IPI."). **Nunca** incluir a frase de crédito de 3,82% (é do CSOSN 101). |

Exemplo esperado para devolver **1 CX** da Seara 1558113: valor R$ 207,54; base ICMS R$ 207,54; alíquota 12%; ICMS R$ 24,90. Devolução total (10 CX): R$ 2.075,40 / base R$ 2.075,40 / ICMS R$ 249,05.

## 2. Backend
1. **Ler os impostos da origem pelo XML.** `NotaEntradaItem` (`notas_entrada_itens`) guarda só nItem, código, descrição, NCM, unidade, quantidade, valores e CFOP — **não guarda impostos**. `sefazDfeService.parseProcNFe` também não lê impostos nem CEST/uTrib/qTrib. Criar um parser próprio (função pura) que leia o XML salvo da `NotaEntrada` (`xmlPath`, `uploads/notas-xml/{chave}.xml`, helper `xmlAbsPath` em `backend/routes/notasEntrada.js`) e devolva, por item: nItem, cProd, xProd, NCM, CEST, CFOP, uCom, qCom, vUnCom, vProd, uTrib, qTrib, vUnTrib, grupo ICMS (CST/CSOSN, orig, modBC, vBC, pRedBC, pICMS, vICMS, ST), IPI (CST, vIPI), e o emitente completo com endereço. Não alterar o comportamento de `parseProcNFe`.
2. **Novo serviço** `backend/services/devolucaoFornecedorNfeService.js`:
   - `montarPrevia(notaEntradaId, { itens: [{ numeroItem, quantidade }], cfop?, motivo })`: valida e devolve os valores calculados (por item e totais: produtos, base ICMS, ICMS, IPI devolvido, ST) e o payload que seria enviado, **sem gravar e sem chamar a Focus**.
   - `emitir(notaEntradaId, dados, usuario)`: chama `assertNaoAgente('NFE')`, monta o payload, grava o registro e envia com `focusNfe.emitir(ref, nota)`, atualizando com `aplicarRetornoFocus` (exportar do `focusNfeEmissaoService` se ainda não for exportado, sem mudar o comportamento).
   - Validações: nota do tipo NFE (não NFS-e) com XML salvo; status diferente de `CANCELADA_EMITENTE`, `RECUSADA` e `IGNORADA`; quantidade > 0 e, somando devoluções anteriores **autorizadas ou processando** da mesma nota/item, não passar da quantidade da origem; chave de 44 posições válida (`utils/documento.js`); destinatário com endereço completo.
   - Idempotência: bloquear duplo clique/reenvio enquanto houver uma devolução da mesma nota em PROCESSANDO; reemitir só depois de ERRO.
3. **Banco (Prisma).** `NotaFiscalApp` (`notas_fiscais_app`) hoje exige `pedidoId`:
   - `pedidoId` passa a ser opcional (`String?`), mantendo a relação;
   - novo campo `notaEntradaId String?` com relação para `NotaEntrada` (e lista inversa em `NotaEntrada`);
   - novo `tipo`: `'DEVOLUCAO_FORNECEDOR'`;
   - campos opcionais úteis: `criadoPorId`, `motivo`;
   - `ref`: `nfdf-<h|p>-<notaEntradaId>-<sequencia>`;
   - mudança somente aditiva (`npx prisma db push`), sem perda de dados.
4. **Efeitos colaterais que precisam ignorar o novo tipo:**
   - `marcarPedidoFaturado` já só age em `tipo` VENDA/nulo — conferir.
   - `registrarCanhoto` → `canhotoService.registrarDeNotaApp`: com `pedidoId` nulo não pode quebrar nem criar canhoto.
   - Reconciliação de `sincronizarEventos`: conferir que notas sem pedido não entram nem dão erro.
   - `GET /api/notas-fiscais/xmls-zip` (pacote da contabilidade) deve **incluir** as devoluções a fornecedor, com rótulo próprio no nome do arquivo.
   - `notaEmailService`: **não** enviar e-mail automático.
   - Não mexer em estoque nem em contas a pagar nesta entrega (só mostrar aviso na tela de que estoque/financeiro da devolução continuam sendo ajustados manualmente).
5. **Rotas** (em `backend/routes/notasEntrada.js`, montado em `/api/notas-entrada`):
   - `POST /:id/devolucao-fornecedor/previa` — prévia.
   - `POST /:id/devolucao-fornecedor/emitir` — emitir.
   - `GET /:id/devolucao-fornecedor` — devoluções a fornecedor já emitidas para essa nota (status, número, série, chave, mensagem da SEFAZ).
   - `POST /:id/devolucao-fornecedor/:notaId/consultar` — atualizar status na Focus.
   - `POST /:id/devolucao-fornecedor/:notaId/cancelar` — cancelar na Focus (`focusNfe.cancelar`, justificativa de 15 a 255 caracteres).
   - DANFE e XML: reaproveitar `GET /api/notas-fiscais/:id/danfe` e `GET /api/notas-fiscais/:id/xml`.
   - Permissão: emitir/cancelar exige `admin` ou `Pode_Emitir_NF` (`checkEmitir` em `backend/routes/notasFiscaisRoutes.js`); ver exige acesso a Notas Recebidas (`Pode_Acessar_Notas_Recebidas`) ou Notas Fiscais.
   - Classificar as rotas novas na política do agente (`backend/config/agentePoliticaPadrao.js` / `agenteClassificacao.js`): emissão e cancelamento de NF-e são **bloqueados** para o agente.

## 3. Frontend
Na tela **Notas Recebidas** (`frontend/src/pages/Financeiro/NotasRecebidasPage.jsx`, serviço `frontend/src/services/notasEntradaService.js`), no detalhe da nota, ao lado das ações existentes:
- Botão **"Emitir devolução"**, visível só para NF-e com XML salvo, status permitido e usuário com permissão de emitir NF.
- Modal:
  - cabeçalho com fornecedor, nº/série, data e chave da nota de origem;
  - tabela dos itens: descrição, unidade, quantidade da origem, **quantidade já devolvida**, **quantidade a devolver** (editável, total ou parcial), valor unitário e, da origem, CST/CSOSN, base, alíquota e ICMS;
  - seleção do CFOP (padrão 5201/6201; opção 5202/6202);
  - campo **Motivo da devolução** (obrigatório, ex.: "mercadoria faltante na entrega");
  - **prévia** calculada pelo backend: valor dos produtos, base de ICMS e ICMS por item e totais (e IPI devolvido/ST se houver), com avisos;
  - botão "Emitir NF-e de devolução" com confirmação, mostrando se o ambiente é homologação ou produção;
  - depois de emitir: status (processando/autorizada/rejeitada com mensagem da SEFAZ legível), botões DANFE, XML, "Consultar" e "Cancelar" quando autorizada.
- Lista "Devoluções a fornecedor" no detalhe da nota de origem, com o vínculo visível nos dois sentidos.

## 4. Testes (obrigatório antes de produção)
1. Testes locais com a Focus simulada (`backend/tests/helpers/focusFalso.js`) usando o XML da Seara 1558113:
   - devolução de 1 CX: R$ 207,54 / base R$ 207,54 / 12% / ICMS R$ 24,90; 1 CX tributável = 18 KG;
   - devolução total 10 CX: R$ 2.075,40 / base R$ 2.075,40 / ICMS R$ 249,05;
   - payload: `tipo_documento: 1`, `finalidade_emissao: 4`, CFOP 5201, CSOSN 900, pagamento 90, destinatário Seara com IE, **sem** campos IBS/CBS, **sem** IPI, referência só no cabeçalho (decisão de 18/12/2026);
   - bloquear quantidade acima do saldo, nota sem XML, NFS-e e nota cancelada.
2. Regressão: rodar os testes existentes de venda, bonificação, devolução de venda e devolução de bonificação (`backend/scripts/teste-nf-devolucao-bonificacao.js`, `backend/scripts/teste-nf-bonificacao.js` etc.) garantindo payload idêntico.
3. **Homologação da Focus** (`FOCUS_NFE_AMBIENTE=homologacao`): emitir a devolução da Seara 1558113 (parcial e total), conferir autorização, XML gerado (`tpNF 1`, `finNFe 4`, CFOP, CSOSN 900, `vBC`/`pICMS`/`vICMS`, `DFeReferenciado`, ausência de `IBSCBS`), DANFE e cancelamento em homologação.
4. Só liberar em produção depois de homologação autorizada e XML validado com a contabilidade.

## 5. Entrega
- Não alterar o fluxo protegido de devolução de cliente no Caixa.
- Atualizar `backend/docs/focus-nfe-api.md` e `backend/manuais/abas/notas-recebidas.md`.
- Relatar: arquivos alterados, migração, resultado dos testes locais, números/chaves das notas de homologação e prints da tela.
