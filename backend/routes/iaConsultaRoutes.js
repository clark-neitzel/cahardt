// API de consulta somente-leitura para assistentes de IA externos (ex.: bot de WhatsApp / Antigravity).
// Reaproveita a mesma lógica pública já usada pelo site do Kit Festa, atrás de uma chave própria
// (x-ia-api-key) para permitir auditoria e revogação independentes do site.
//
// Contrato versionado por caminho (/v1). Ver regras completas em backend/docs/ia-consulta-api.md:
// não remover/renomear campo já existente em /v1 — mudança que quebra o formato exige um novo /v2
// mantendo /v1 no ar até o app consumidor migrar.
const express = require('express');
const router = express.Router();
const kitFestaCtrl = require('../controllers/kitFestaController');
const congeladosCtrl = require('../controllers/congeladosController');
const iaClienteCtrl = require('../controllers/iaClienteController');
const iaCatalogoCtrl = require('../controllers/iaCatalogoController');
const { verificarChaveIA, envelopeVersao, exigirClienteCongelados } = require('../middlewares/iaConsultaMiddleware');

const v1 = express.Router();
v1.use(verificarChaveIA, envelopeVersao);

// Health-check — o app consumidor deve chamar isso antes de responder ao cliente (ou periodicamente)
// para saber se a API está no ar e se há avisos de mudança futura em `meta.avisos`.
v1.get('/status', (req, res) => res.json({ ok: true }));

// Kit Festa — catálogo, agenda e condições de entrega
v1.get('/kitfesta/catalogo', kitFestaCtrl.catalogo);
v1.get('/kitfesta/categorias', kitFestaCtrl.categorias);
v1.get('/kitfesta/config', kitFestaCtrl.config);
v1.get('/kitfesta/agenda', kitFestaCtrl.agenda);
v1.get('/kitfesta/slots', kitFestaCtrl.slots);
v1.post('/kitfesta/validar-cupom', kitFestaCtrl.validarCupom);
v1.post('/kitfesta/verificar-entrega', kitFestaCtrl.verificarEntrega);
// Kit Festa — criação de pedido pela IA (cai na fila de aprovação; webhook automático desligado,
// quem confirma é a Ana na conversa). Identifica por telefone; cliente novo informa nome+CPF.
v1.post('/kitfesta/pedido', kitFestaCtrl.criarPedidoIA);
v1.post('/kitfesta/pedido/:id/dados-cadastro', kitFestaCtrl.atualizarDadosCadastro);

// Congelados — catálogo, grupos e ficha técnica (preço GENÉRICO, tabela "Site")
// v1.6.0: `catalogo` aponta para catalogoIA (mesma URL; resposta antiga + objeto único de
// produto: nomeCurto/nomeCompleto/embalagemInfo/tamanho/pesoUnidadeG/preparoTipo/precoTabela/
// disponivel/promocao…). A rota pública do site NÃO recebe esses campos.
v1.get('/congelados/catalogo', congeladosCtrl.catalogoIA);
v1.get('/congelados/grupos', congeladosCtrl.grupos);
v1.get('/congelados/config', congeladosCtrl.config);
v1.get('/congelados/produto/:id/ficha', congeladosCtrl.ficha);
// v1.6.0 — promoções vigentes (contexto tabela "Site") e produtos do site sem estoque
v1.get('/congelados/promocoes', congeladosCtrl.promocoes);
v1.get('/congelados/indisponiveis', congeladosCtrl.indisponiveis);

// Congelados — reconhecimento automático pelo telefone de quem manda a mensagem (nenhum dado
// sensível é liberado sem essa checagem bater com o cadastro real do cliente).
v1.post('/congelados/reconhecer-telefone', congeladosCtrl.catalogoPorTelefone);
v1.post('/congelados/criar-senha-telefone', congeladosCtrl.criarSenhaPorTelefone);

// Congelados — criação de pedido pela IA (cai na fila de aprovação do site; preço recalculado no
// servidor). Identifica por telefone; cliente novo informa nome+CPF. Faturamento aprova no painel.
v1.post('/congelados/pedido', congeladosCtrl.criarPedidoIA);

// Congelados — fluxo manual por CPF/CNPJ (quando o telefone não bate com o cadastro): descobre a
// situação, faz login com a senha existente, cria senha (só se ainda não tiver) ou envia/confirma
// um código de verificação — o código só vai para o telefone JÁ CADASTRADO, nunca pra quem pediu.
v1.post('/congelados/check-doc', congeladosCtrl.checkDoc);
v1.post('/congelados/login', congeladosCtrl.login);
v1.post('/congelados/criar-senha', congeladosCtrl.criarSenha);
v1.post('/congelados/esqueci-senha', congeladosCtrl.esqueciSenha);
v1.post('/congelados/reset-senha', congeladosCtrl.resetSenha);

// Congelados — dados do cliente já autenticado (por telefone, senha ou código) via
// Authorization: Bearer <token> retornado por login/criarSenha/criarSenhaPorTelefone/resetSenha.
v1.get('/congelados/meu-catalogo', exigirClienteCongelados, congeladosCtrl.meuCatalogoIA); // v1.6.0: + objeto único de produto
v1.get('/congelados/perfil', exigirClienteCongelados, congeladosCtrl.perfil);

// Cliente — GERAL, para qualquer linha (não é específico de Kit Festa/Congelados). Existe pra
// substituir o SQL direto que o bot rodava antes (ver backend/docs/ia-consulta-api.md). Mesma
// regra de segurança: nunca aceitar CPF/CNPJ sozinho pra liberar dado de cliente — só telefone
// batendo com o cadastro real.
v1.post('/cliente/reconhecer-telefone', iaClienteCtrl.reconhecerTelefone);
v1.post('/cliente/historico-pedidos', iaClienteCtrl.historicoPedidos);
v1.post('/cliente/criar-lead', iaClienteCtrl.criarLead);
// v1.6.0 — agregado do que o cliente compra (janela 12 meses) e "meu pedido chegou?" (por
// número, SÓ do cliente do telefone — Pedido.numero não é único no banco).
v1.post('/cliente/produtos-comprados', iaClienteCtrl.produtosComprados);
v1.get('/cliente/pedido/:numero', iaClienteCtrl.pedidoPorNumero); // exige ?telefone=
// v1.9.0 — a Ana grava o ENDERECO DE ENTREGA e o LINK DA LOCALIZACAO de UM pedido (Kit Festa ou pedido comum). PODE ser
// tool da IA: e acao transacional provocada pelo cliente na conversa. Identifica por telefone + numero do pedido (nunca
// CPF/CNPJ). Nao grava no cadastro do cliente nem envia WhatsApp; o endereco so aparece para o escritorio/Delivery.
v1.post('/cliente/pedido/endereco-entrega', iaClienteCtrl.gravarEnderecoPedido);
// v1.10.0 — a Ana acrescenta uma INFORMACAO a UM pedido ainda nao entregue (pedido, fila do site ou Kit Festa). PODE ser
// tool da IA: e acao transacional provocada pelo cliente na conversa. Identifica por telefone (nunca CPF/CNPJ). Nao
// envia WhatsApp nem altera o pedido; a informacao e interna (nao sai na nota, recibo nem vai ao cliente).
v1.post('/cliente/pedido/observacao', iaClienteCtrl.acrescentarObservacaoPedido);
// v1.11.0 — LOCAL DE ENTREGA pela Ana. Os dois PODEM ser tool da IA: sao acoes transacionais provocadas por um ato concreto do
// cliente na conversa (quer receber em outra loja / quer mudar o local de um pedido). Identificam por telefone (nunca CPF/CNPJ).
// Nao enviam WhatsApp. Com o recurso desligado respondem 409 LOCAL_ENTREGA_DESLIGADO e nao gravam nada. O campo opcional
// `localEntrega` do POST /congelados/pedido e `locaisEntrega`/`localEntrega` das leituras so aparecem com o recurso ligado.
v1.post('/cliente/local-entrega', iaClienteCtrl.cadastrarOutraLoja);          // cadastra a "outra loja" (so cria; nunca troca a que existe)
v1.post('/cliente/pedido/local-entrega', iaClienteCtrl.alterarLocalPedido);   // muda o local de UM pedido (fila ou pedido) antes da carga

// Cliente — busca/ficha para o PAINEL da equipe do bot (v1.5.0). NÃO entram nas tools da IA:
// quem chama é o backend do bot a partir da tela logada da equipe, para vincular a conversa ao
// cadastro. A IA continua identificando cliente só pelo telefone autenticado (regra acima).
v1.post('/cliente/buscar', iaClienteCtrl.buscar);
v1.post('/cliente/ficha', iaClienteCtrl.ficha);
// v1.6.0 — situação financeira (inadimplência). 🔒 SÓ PAINEL, igual a buscar/ficha: a Ana não
// fala de cobrança; o bot usa isso só para avisar a equipe quando um pedido entra para um
// cliente inadimplente. NUNCA expor como tool da IA.
v1.post('/cliente/situacao', iaClienteCtrl.situacao);
// v1.6.3 — painel vincula manualmente uma conversa a um cliente (por documento) e grava o
// WhatsApp no cadastro, pro reconhecimento por telefone passar a ser automático dali pra frente
// (inclusive pra Ana). 🔒 SÓ PAINEL, igual buscar/ficha/situacao — NUNCA vira tool da IA. Não
// libera dado nenhum (só acrescenta um número), por isso não fere a regra "nunca só com CPF/CNPJ".
v1.post('/cliente/adicionar-whatsapp', iaClienteCtrl.adicionarWhatsapp);

// Catálogo personalizado (v1.6.5) — a Ana monta uma lista de preços pro cliente e manda o link
// pelo WhatsApp (mesmo snapshot/página pública /lista/:token da tela Produtos → Catálogo). PODE
// ser tool da IA: é ação transacional provocada por um ato concreto do cliente na conversa
// (diferente de /cliente/situacao e /cliente/buscar, que são só painel). Identifica por
// telefone — nunca aceita CPF/CNPJ sozinho.
v1.post('/catalogo/gerar', iaCatalogoCtrl.gerar);
v1.get('/catalogo/:token', iaCatalogoCtrl.obter);
v1.post('/catalogo/listar', iaCatalogoCtrl.listar);

router.use('/v1', v1);

module.exports = router;
