const prisma = require('../config/database');

const { ordenarItensPorNome } = require('../utils/ordenarItens');
const { resumoKitFesta } = require('../utils/enderecoEntrega');
const { INCLUDE_ENTREGA_DIRETA, entregaDiretaDe } = require('../utils/entregasDoCaixa');
const ETAPAS = ['PEDIDO', 'PRODUCAO', 'SAINDO', 'ENTREGUE'];

// Kit Festa no card: dados do site + enderecoEntrega/divergeCadastro. `linkLocalizacao` (12/2026) só quando preenchido —
// a coluna vem null na maioria dos Kits e uma chave nova com null mudaria o JSON de todos os cards.
function kitFestaDoCard(kitFestaPedido, cliente) {
    const kf = { ...kitFestaPedido, ...resumoKitFesta(kitFestaPedido, cliente) };
    if (!kf.linkLocalizacao) delete kf.linkLocalizacao;
    return kf;
}

const deliveryService = {
    ETAPAS,

    // ── Config: Categorias ──
    // Mescla categorias cadastradas com categorias distintas encontradas nos produtos.
    listarCategorias: async () => {
        const [cadastradas, produtosDistintos] = await Promise.all([
            prisma.deliveryCategoria.findMany({ orderBy: { nome: 'asc' } }),
            prisma.produto.findMany({
                where: { categoria: { not: null } },
                select: { categoria: true },
                distinct: ['categoria']
            })
        ]);

        const nomesCadastrados = new Set(cadastradas.map(c => c.nome));
        const extras = produtosDistintos
            .map(p => p.categoria)
            .filter(nome => nome && !nomesCadastrados.has(nome))
            .map(nome => ({ id: null, nome, ativo: false, createdAt: null, naoSalva: true }));

        return [...cadastradas, ...extras].sort((a, b) => a.nome.localeCompare(b.nome));
    },

    // Aceita: salvarCategoria(nome, true) | salvarCategoria(nome, { ativo, categoriasComerciaisIds })
    salvarCategoria: async (nome, payload) => {
        const obj = typeof payload === 'object' && payload !== null ? payload : { ativo: !!payload };
        const data = {};
        if (typeof obj.ativo === 'boolean') data.ativo = obj.ativo;
        if (obj.categoriasComerciaisIds !== undefined) {
            data.categoriasComerciaisIds = Array.isArray(obj.categoriasComerciaisIds) && obj.categoriasComerciaisIds.length > 0
                ? obj.categoriasComerciaisIds
                : null;
        }
        return await prisma.deliveryCategoria.upsert({
            where: { nome },
            update: data,
            create: { nome, ativo: data.ativo ?? true, categoriasComerciaisIds: data.categoriasComerciaisIds ?? null }
        });
    },

    // ── Config: Permissões ──
    listarPermissoes: async () => {
        const [vendedores, permissoes] = await Promise.all([
            prisma.vendedor.findMany({
                where: { ativo: true, acessoExterno: false },
                select: { id: true, nome: true, login: true },
                orderBy: { nome: 'asc' }
            }),
            prisma.deliveryPermissao.findMany()
        ]);
        const mapa = new Map(permissoes.map(p => [p.vendedorId, p]));
        return vendedores.map(v => ({
            vendedorId: v.id,
            nome: v.nome,
            login: v.login,
            podeVer: mapa.get(v.id)?.podeVer || false,
            etapasPermitidas: mapa.get(v.id)?.etapasPermitidas || []
        }));
    },

    salvarPermissao: async (vendedorId, { podeVer, etapasPermitidas }) => {
        const etapas = Array.isArray(etapasPermitidas)
            ? etapasPermitidas.filter(e => ETAPAS.includes(e))
            : [];
        const salvo = await prisma.deliveryPermissao.upsert({
            where: { vendedorId },
            update: { podeVer: !!podeVer, etapasPermitidas: etapas },
            create: { vendedorId, podeVer: !!podeVer, etapasPermitidas: etapas }
        });

        // Propaga pro vendedor.permissoes.delivery para o menu lateral aparecer
        const vendedor = await prisma.vendedor.findUnique({ where: { id: vendedorId }, select: { permissoes: true } });
        const permissoesAtuais = (vendedor?.permissoes && typeof vendedor.permissoes === 'object') ? vendedor.permissoes : {};
        await prisma.vendedor.update({
            where: { id: vendedorId },
            data: { permissoes: { ...permissoesAtuais, delivery: !!podeVer } }
        });

        return salvo;
    },

    // Retorna a permissão efetiva do usuário (admin vê tudo).
    permissaoDoUsuario: async (user) => {
        if (user?.permissoes?.admin) {
            return { podeVer: true, etapasPermitidas: ETAPAS, admin: true };
        }
        const perm = await prisma.deliveryPermissao.findUnique({
            where: { vendedorId: user.id }
        });
        return {
            podeVer: perm?.podeVer || false,
            etapasPermitidas: perm?.etapasPermitidas || [],
            admin: false
        };
    },

    // ── Core: quais categorias ativas? ──
    _categoriasAtivasNomes: async () => {
        const cats = await prisma.deliveryCategoria.findMany({
            where: { ativo: true },
            select: { nome: true }
        });
        return cats.map(c => c.nome);
    },

    // Filtros ativos como cláusulas Prisma sobre produto.
    // Retorna [{ categoria: 'X' }] ou [{ categoria: 'X', categoriaProdutoId: { in: [...] } }, ...]
    // Quando vazio: nenhuma categoria ativa.
    _produtoWhereFiltros: async () => {
        const cats = await prisma.deliveryCategoria.findMany({
            where: { ativo: true },
            select: { nome: true, categoriasComerciaisIds: true }
        });
        return cats.map(c => {
            const ids = Array.isArray(c.categoriasComerciaisIds) ? c.categoriasComerciaisIds : [];
            return ids.length > 0
                ? { categoria: c.nome, categoriaProdutoId: { in: ids } }
                : { categoria: c.nome };
        });
    },

    // Cláusulas que excluem pedidos cancelados, excluídos ou devolvidos.
    // Aplicado a todas as queries do Kanban e ao trigger garantirStatusParaPedido.
    // `cancelado` é o campo booleano do cancelamento moderno (pedidoService.cancelarPedido);
    // `situacaoCA: not CANCELADO` continua aqui por segurança (registros antigos/situação legada),
    // mas um pedido cancelado hoje mantém situacaoCA=FATURADO — por isso o campo booleano é obrigatório.
    _pedidoAtivoWhere: () => ({
        cancelado: false,
        situacaoCA: { not: 'CANCELADO' },
        statusEnvio: { not: 'EXCLUIDO' },
        devolucaoFinalizada: false
    }),

    // Backfill: cria delivery_status em PEDIDO para todos os pedidos elegiveis
    // (item de categoria ativa) que ainda não têm registro.
    // `dispararAgenda: false` = quem chama (a conferência de 10 min da agenda Google) cria os eventos ele mesmo,
    // em seguida; evita a fila paralela de sincronização e qualquer chance de evento em dobro.
    backfillStatus: async ({ dispararAgenda = true } = {}) => {
        const filtros = await deliveryService._produtoWhereFiltros();
        if (!filtros.length) return 0;

        const [elegiveis, comStatus] = await Promise.all([
            prisma.pedido.findMany({
                where: {
                    // situacaoCA fica DEPOIS do spread para não ser sobrescrito pelo
                    // `not: 'CANCELADO'` de _pedidoAtivoWhere (mesmo padrão de listarPedidos).
                    ...deliveryService._pedidoAtivoWhere(),
                    situacaoCA: 'FATURADO',
                    itens: { some: { OR: filtros.map(f => ({ produto: f })) } }
                },
                select: { id: true }
            }),
            prisma.deliveryStatus.findMany({ select: { pedidoId: true } })
        ]);
        const jaTem = new Set(comStatus.map(s => s.pedidoId));
        const faltantes = elegiveis.filter(p => !jaTem.has(p.id));
        if (!faltantes.length) return 0;

        await prisma.deliveryStatus.createMany({
            data: faltantes.map(p => ({ pedidoId: p.id, etapa: 'PEDIDO' })),
            skipDuplicates: true
        });

        // Agenda Google Produção: o pedido ENTRA no quadro agora — cria o evento (best-effort, fora de transação)
        if (!dispararAgenda) return faltantes.length;
        try {
            const gcal = require('./googleCalendarService');
            const ids = faltantes.map(p => p.id);
            gcal.disparar(async () => { // em sequência, com pausa: respeita a cota do Google
                for (const pid of ids) { await gcal.sincronizarPedidoDelivery(pid); await new Promise(res => setTimeout(res, 150)); }
            });
        } catch (gErr) { console.error('[Delivery] agenda Produção:', gErr.message); }
        return faltantes.length;
    },

    // ── Kanban: listar pedidos de delivery ──
    // Regras de ordenação:
    //   - etapa ENTREGUE: mais recentes primeiro (scroll, limitado a 50)
    //   - demais: data do pedido (dataVenda) — atrasados/hoje primeiro, futuros crescentes
    listarPedidos: async (user = null) => {
        const filtros = await deliveryService._produtoWhereFiltros();
        if (!filtros.length) {
            return { PEDIDO: [], PRODUCAO: [], SAINDO: [], ENTREGUE: [] };
        }

        // Garante que pedidos antigos com item de categoria ativa entrem no fluxo
        await deliveryService.backfillStatus();

        const statusTodos = await prisma.deliveryStatus.findMany();
        if (!statusTodos.length) {
            return { PEDIDO: [], PRODUCAO: [], SAINDO: [], ENTREGUE: [] };
        }

        const pedidoIds = statusTodos.map(s => s.pedidoId);

        // Lista só pedidos FATURADOS com delivery_status. Não-faturados, cancelados,
        // excluídos e devolvidos são omitidos (pedido do dono em 17/09 — antes os
        // não-faturados apareciam em cinza no Kanban; agora só entram quando o
        // backfill os traz, já faturados). situacaoCA fica DEPOIS do spread para
        // não ser sobrescrito pelo `not: 'CANCELADO'` de _pedidoAtivoWhere.
        const pedidos = await prisma.pedido.findMany({
            where: {
                id: { in: pedidoIds },
                ...deliveryService._pedidoAtivoWhere(),
                situacaoCA: 'FATURADO',
                itens: { some: { OR: filtros.map(f => ({ produto: f })) } }
            },
            include: {
                cliente: {
                    select: {
                        UUID: true, Nome: true, NomeFantasia: true,
                        Telefone: true, Telefone_Celular: true,
                        End_Logradouro: true, End_Numero: true, End_Bairro: true,
                        End_Cidade: true, End_Estado: true, End_CEP: true,
                        End_Complemento: true
                    }
                },
                vendedor: { select: { id: true, nome: true } },
                itens: {
                    include: {
                        produto: { select: { id: true, nome: true, categoria: true, unidade: true } }
                    }
                },
                contaReceber: {
                    include: { parcelas: true }
                },
                entregasDiretas: INCLUDE_ENTREGA_DIRETA,
                // Pedido que nasceu no site do Kit Festa: horário e caixas para as etiquetas
                kitFestaPedido: {
                    select: {
                        numero: true, modo: true, data: true, horario: true, nomeCliente: true, enderecoEntrega: true, linkLocalizacao: true,
                        itens: { select: { nomeProduto: true, opcao: true, quantidade: true, unidadesPorCaixa: true } }
                    }
                }
            }
        });

        const statusMap = new Map(statusTodos.map(s => [s.pedidoId, s]));
        // Endereço/link digitado em pedido COMUM (12/2026): só ADIÇÃO e só onde há algo digitado; falha segue sem o campo.
        try { await require('./localEntregaService').anexarEnderecoDigitado(pedidos); } catch (e) { console.error('[Delivery] enderecoEntregaPedido nos cards:', e.message); }
        // Local de entrega (flag desligada = nada acontece; falha segue sem o campo)
        await require('./localEntregaService').anexarSeLigado(pedidos);

        const cards = pedidos.map(p => {
            const st = statusMap.get(p.id);
            // Valor pago = soma das baixas das parcelas
            const totalPago = (p.contaReceber?.parcelas || []).reduce((acc, par) => {
                return acc + Number(par.valorPago || 0);
            }, 0);
            const totalItens = (p.itens || []).reduce((acc, i) => acc + Number(i.valor) * Number(i.quantidade), 0);
            const frete = Number(p.valorFrete || 0);
            const totalPedido = totalItens + frete;
            const aberto = Math.max(0, totalPedido - totalPago);

            let statusPagamento = 'ABERTO';
            if (totalPago >= totalPedido && totalPedido > 0) statusPagamento = 'QUITADO';
            else if (totalPago > 0) statusPagamento = 'PARCIAL';

            return {
                id: p.id,
                numero: p.numero,
                etapa: st?.etapa || 'PEDIDO',
                etapaAt: st?.etapaAt,
                silenciarWhatsapp: !!st?.silenciarWhatsapp,
                situacaoCA: p.situacaoCA,
                statusEnvio: p.statusEnvio,
                dataVenda: p.dataVenda,
                horaEntrega: p.horaEntrega || null,
                cliente: p.cliente,
                vendedor: p.vendedor,
                itens: ordenarItensPorNome(p.itens).map(i => ({
                    id: i.id,
                    produto: i.produto,
                    quantidade: Number(i.quantidade),
                    valor: Number(i.valor)
                })),
                frete,
                totalItens,
                totalPedido,
                totalPago,
                aberto,
                statusPagamento,
                observacoes: p.observacoes,
                // Entrega x Caixa (12/2026): botões "Desfazer entrega"/"Lançar no caixa" e a janela de recebimento
                entrega: require('./entregaDiretaService').estadoNaTela({
                    pedido: p, etapa: st?.etapa, registro: entregaDiretaDe(p), usuario: user, totalDevolvido: false
                }),
                // Kit Festa: dados do site + enderecoEntrega e divergeCadastro (só acréscimo; null p/ pedido comum)
                kitFesta: p.kitFestaPedido
                    ? kitFestaDoCard(p.kitFestaPedido, p.cliente)
                    : null,
                // Pedido comum com endereço/link digitado (só quando há; ausente = igual a hoje)
                ...(p.enderecoEntregaPedido ? { enderecoEntregaPedido: p.enderecoEntregaPedido } : {}),
                // Local de entrega fora do cadastro / "falta escolher" (só com o recurso ligado; ausente = igual a hoje)
                ...(p.localEntrega ? { localEntrega: p.localEntrega } : {})
            };
        });

        const agora = new Date();
        const sortAtivos = (a, b) => {
            const aAtrasado = new Date(a.dataVenda) <= agora;
            const bAtrasado = new Date(b.dataVenda) <= agora;
            if (aAtrasado !== bAtrasado) return aAtrasado ? -1 : 1; // atrasados/hoje primeiro
            // Dentro do MESMO dia de entrega, ordena pelo horário (HH:MM, texto compara certo);
            // pedido sem horário vai por último do dia. (dataVenda é gravada às 12:00Z, então
            // o "dia" é a parte YYYY-MM-DD — comparar o timestamp inteiro também serve.)
            const diaA = new Date(a.dataVenda).toISOString().slice(0, 10);
            const diaB = new Date(b.dataVenda).toISOString().slice(0, 10);
            if (diaA !== diaB) return new Date(a.dataVenda) - new Date(b.dataVenda);
            if (a.horaEntrega && b.horaEntrega) return a.horaEntrega.localeCompare(b.horaEntrega);
            if (a.horaEntrega) return -1;
            if (b.horaEntrega) return 1;
            return new Date(a.dataVenda) - new Date(b.dataVenda);
        };

        const buckets = { PEDIDO: [], PRODUCAO: [], SAINDO: [], ENTREGUE: [] };
        for (const c of cards) {
            (buckets[c.etapa] || buckets.PEDIDO).push(c);
        }
        ['PEDIDO', 'PRODUCAO', 'SAINDO'].forEach(e => buckets[e].sort(sortAtivos));
        buckets.ENTREGUE.sort((a, b) => new Date(b.etapaAt) - new Date(a.etapaAt));
        buckets.ENTREGUE = buckets.ENTREGUE.slice(0, 50);

        // Informações acrescentadas até a entrega: uma consulta só, apenas para os cartões que vão à tela
        await require('./pedidoObservacaoService').anexarEmPedidos(Object.values(buckets).flat(), { contexto: 'delivery' });

        return buckets;
    },

    // Decide se o movimento NÃO avisa o cliente por WhatsApp.
    //   avisar boolean  -> a escolha deste movimento vence o flag persistente (skip = !avisar)
    //   avisar ausente  -> comportamento antigo: vale o flag persistente `silenciarWhatsapp`
    _skipWhatsapp: (avisar, silenciarFlag) => {
        if (typeof avisar === 'boolean') return !avisar;
        return !!silenciarFlag;
    },

    // ── Movimentar etapa ──
    // Permite avançar e retroceder. Admin sempre pode; vendedor precisa ter a etapa destino permitida.
    moverEtapa: async ({ pedidoId, novaEtapa, avisar, recebimento, user }) => {
        if (!ETAPAS.includes(novaEtapa)) {
            throw new Error('Etapa inválida.');
        }

        const perm = await deliveryService.permissaoDoUsuario(user);
        if (!perm.podeVer) throw new Error('Sem permissão para Delivery.');
        if (!perm.admin && !perm.etapasPermitidas.includes(novaEtapa)) {
            throw new Error('Sem permissão para mover para esta etapa.');
        }

        const atual = await prisma.deliveryStatus.findUnique({ where: { pedidoId } });
        if (!atual) throw new Error('Pedido não está no fluxo de Delivery.');
        if (atual.etapa === novaEtapa) {
            // Nada mudou: nada é disparado (nem webhook, nem WhatsApp, nem agenda)
            return { ...atual, avisarCliente: !deliveryService._skipWhatsapp(avisar, atual.silenciarWhatsapp), semMudanca: true };
        }

        // Pedido precisa estar faturado no Conta Azul antes de mover no Kanban,
        // e não pode estar cancelado/excluído/devolvido — mesmo que o card ainda
        // esteja em cache no navegador de quem clicou (regra de 17/09).
        const pedido = await prisma.pedido.findUnique({
            where: { id: pedidoId },
            select: {
                situacaoCA: true, cancelado: true, statusEnvio: true, devolucaoFinalizada: true,
                embarqueId: true, statusEntrega: true, clienteId: true
            }
        });
        if (pedido?.cancelado) {
            throw new Error('Pedido cancelado não pode ser movimentado no Delivery.');
        }
        if (pedido?.statusEnvio === 'EXCLUIDO') {
            throw new Error('Pedido excluído não pode ser movimentado no Delivery.');
        }
        if (pedido?.devolucaoFinalizada) {
            throw new Error('Pedido com devolução finalizada não pode ser movimentado no Delivery.');
        }
        if (pedido?.situacaoCA !== 'FATURADO') {
            throw new Error('Pedido ainda não foi faturado. Fature primeiro para movimentar no Delivery.');
        }

        const entregaDiretaService = require('./entregaDiretaService');
        const erroQuadro = (codigo, mensagem, statusHttp = 409) => Object.assign(new Error(mensagem), { statusHttp, codigo });

        // Cliente com outra loja e pedido sem local escolhido não sai de "Pedido" (a trava vale mesmo com card velho na tela).
        // Flag desligada = a consulta nem acontece. Falha de leitura propaga: melhor recusar do que deixar passar.
        if (atual.etapa === 'PEDIDO' && novaEtapa !== 'PEDIDO'
            && await require('./localEntregaService').faltaEscolherDoPedido(pedidoId, pedido.clienteId)) {
            throw erroQuadro('LOCAL_NAO_ESCOLHIDO', 'Escolha o local de entrega deste pedido antes de movimentar.', 409);
        }

        // Cartão antigo em "Entregue" que nunca entrou no caixa: voltar de etapa apagaria a única
        // pista de que falta lançar. Só quem acerta o caixa pode (decisão do dono, 12/2026)
        if (entregaDiretaService.cartaoForaDoCaixa(pedido, atual.etapa)
            && !entregaDiretaService.podeAcertarCaixa(user?.permissoes)) {
            throw erroQuadro('SEM_PERMISSAO', 'Este pedido está em "Entregue" mas ainda não entrou em nenhum caixa. '
                + 'Peça ao administrador ou a quem edita o Caixa para usar "Lançar no caixa". '
                + 'Só eles podem voltar a etapa dele.', 403);
        }

        // Sem carga e ainda não entregue: "Entregue" grava a entrega e o recebimento juntos.
        // Em carga (ou já entregue pelo motorista) o quadro só anda, como sempre.
        const exigeRecebimento = novaEtapa === 'ENTREGUE' && !pedido?.embarqueId && pedido?.statusEntrega === 'PENDENTE';
        // Veio recebimento mas o pedido não aceita mais (entrou numa carga ou já foi entregue):
        // recusa em vez de descartar o dinheiro informado em silêncio
        if (recebimento && novaEtapa === 'ENTREGUE' && !exigeRecebimento) {
            throw erroQuadro('RECEBIMENTO_NAO_SE_APLICA', pedido?.embarqueId
                ? 'Este pedido entrou numa carga: quem recebe é o motorista. Nada foi lançado. Atualize a tela.'
                : 'A entrega deste pedido já foi registrada. Nada novo foi lançado. Atualize a tela.');
        }
        let atualizado;
        let entrega = null;
        if (exigeRecebimento) {
            if (!recebimento) {
                throw erroQuadro('RECEBIMENTO_NECESSARIO', 'Atualize o app para marcar como entregue: agora é preciso informar como o cliente pagou.');
            }
            entrega = await entregaDiretaService.registrar({
                pedidoId, modo: 'DELIVERY', ator: user, pagamentos: recebimento.pagamentos || [], etapaAtual: atual.etapa
            });
            atualizado = await prisma.deliveryStatus.findUnique({ where: { pedidoId } });
        } else {
            atualizado = await prisma.$transaction(async (tx) => {
                // Condicional (e trava a linha): se outra pessoa moveu o cartão no meio, não sobrescreve
                const movido = await tx.deliveryStatus.updateMany({
                    where: { pedidoId, etapa: atual.etapa },
                    data: { etapa: novaEtapa, etapaAt: new Date() }
                });
                if (movido.count !== 1) throw erroQuadro('ETAPA_MUDOU', 'Outra pessoa moveu este pedido no quadro. Atualize a tela.');
                // Entrega já lançada no caixa só sai de "Entregue" pelo "Desfazer entrega"
                // (conferido com a linha travada: o "Lançar no caixa" passa antes ou depois)
                if (atual.etapa === 'ENTREGUE'
                    && await entregaDiretaService.registroAtivo(pedidoId, pedido?.embarqueId, tx)) {
                    throw erroQuadro('USE_DESFAZER', 'Esta entrega já está no caixa. Para voltar o pedido, use "Desfazer entrega".');
                }
                return tx.deliveryStatus.findUnique({ where: { pedidoId } });
            }, { timeout: 20000, maxWait: 10000 });
        }

        // Agenda Google Produção: Kit Festa mostra a etapa do Delivery no título (best-effort, fora de transação)
        try {
            const gcal = require('./googleCalendarService');
            const kf = await prisma.kitFestaPedido.findFirst({ where: { pedidoId }, select: { id: true } });
            if (kf) gcal.disparar(gcal.sincronizarKitFesta, kf.id);
            gcal.disparar(gcal.sincronizarPedidoDelivery, pedidoId); // pedido comum do quadro (kit do site é ignorado lá)
        } catch (gErr) { console.error('[Delivery] agenda Produção:', gErr.message); }

        // Dispara webhook bot + WhatsApp cliente (detached, não trava a resposta)
        // `avisar` (escolha deste movimento) vence o flag persistente; sem `avisar`, vale o flag do card.
        const skipWhatsapp = deliveryService._skipWhatsapp(avisar, atual.silenciarWhatsapp);
        setTimeout(() => {
            const webhookService = require('./webhookService');
            webhookService.notificarDelivery(pedidoId, novaEtapa, { skipWhatsapp })
                .catch(err => console.error('[Delivery] webhook falhou:', err.message));
        }, 0);

        return { ...atualizado, avisarCliente: !skipWhatsapp, semMudanca: false, entrega };
    },

    // Reenvia a notificação da etapa atual (bot + whatsapp cliente)
    reenviarNotificacao: async ({ pedidoId, user }) => {
        const perm = await deliveryService.permissaoDoUsuario(user);
        if (!perm.podeVer) throw new Error('Sem permissão para Delivery.');
        const status = await prisma.deliveryStatus.findUnique({ where: { pedidoId } });
        if (!status) throw new Error('Pedido não está no fluxo.');
        const webhookService = require('./webhookService');
        return await webhookService.notificarDelivery(pedidoId, status.etapa, { skipWhatsapp: !!status.silenciarWhatsapp, forceManual: true });
    },

    // Formata um telefone normalizado (55DDNNNNNNNNN) para exibição: "(DD) NNNNN-NNNN".
    _formatarTelefoneExibicao: (telefoneNormalizado) => {
        const semDDI = telefoneNormalizado.replace(/^55/, '');
        const ddd = semDDI.slice(0, 2);
        const resto = semDDI.slice(2);
        if (resto.length === 9) return `(${ddd}) ${resto.slice(0, 5)}-${resto.slice(5)}`;
        if (resto.length === 8) return `(${ddd}) ${resto.slice(0, 4)}-${resto.slice(4)}`;
        return `(${ddd}) ${resto}`;
    },

    // Prévia da mensagem de WhatsApp que o botão "Reenviar" vai mandar ao cliente
    // — mesma permissão, mesmo texto (montarMensagemDeliveryCliente é a única
    // fonte), mesmos motivos de bloqueio do notificarDelivery.
    previaMensagem: async ({ pedidoId, user }) => {
        const perm = await deliveryService.permissaoDoUsuario(user);
        if (!perm.podeVer) throw new Error('Sem permissão para Delivery.');

        const status = await prisma.deliveryStatus.findUnique({ where: { pedidoId } });
        if (!status) throw new Error('Pedido não está no fluxo.');

        const webhookService = require('./webhookService');
        const bot = require('./botWhatsappService');

        const pedido = await prisma.pedido.findUnique({
            where: { id: pedidoId },
            include: {
                cliente: true,
                itens: { include: { produto: { select: { nome: true } } } }
            }
        });
        if (!pedido || !pedido.cliente) throw new Error('Pedido/cliente não encontrado.');

        const { texto, etapaLabel } = webhookService.montarMensagemDeliveryCliente(pedido, status.etapa);

        const phone = webhookService.formatPhoneComFallback(pedido.cliente);
        const telefoneNormalizado = bot.normalizarTelefone(phone);
        const telefoneOrigem = telefoneNormalizado
            ? (pedido.cliente.Telefone_Celular ? 'celular' : 'telefone')
            : null;
        const telefoneExibicao = telefoneNormalizado ? deliveryService._formatarTelefoneExibicao(telefoneNormalizado) : null;

        let podeEnviar = true;
        let motivoBloqueio = null;
        if (status.silenciarWhatsapp) {
            podeEnviar = false;
            motivoBloqueio = webhookService.MOTIVO_DELIVERY_SILENCIADO;
        } else if (!telefoneNormalizado) {
            podeEnviar = false;
            motivoBloqueio = webhookService.MOTIVO_DELIVERY_SEM_TELEFONE;
        } else if (pedido.cliente.recebeAvisoPedido === false) {
            podeEnviar = false;
            motivoBloqueio = webhookService.MOTIVO_DELIVERY_SEM_AVISO;
        }

        return {
            cliente: {
                nome: pedido.cliente.NomeFantasia || pedido.cliente.Nome || null,
                telefone: telefoneExibicao,
                telefoneOrigem,
            },
            etapa: status.etapa,
            etapaLabel,
            texto,
            podeEnviar,
            motivoBloqueio,
        };
    },

    // Marca/desmarca o card pra não notificar o cliente via WhatsApp.
    setSilenciarWhatsapp: async ({ pedidoId, silenciar, user }) => {
        const perm = await deliveryService.permissaoDoUsuario(user);
        if (!perm.podeVer) throw new Error('Sem permissão para Delivery.');
        const status = await prisma.deliveryStatus.findUnique({ where: { pedidoId } });
        if (!status) throw new Error('Pedido não está no fluxo de Delivery.');
        return await prisma.deliveryStatus.update({
            where: { pedidoId },
            data: { silenciarWhatsapp: !!silenciar }
        });
    },

    // Ajusta só o horário de entrega do pedido (relógio no cartão do quadro). Mesma permissão de ver o quadro.
    setHoraEntrega: async ({ pedidoId, horaEntrega, user }) => {
        const perm = await deliveryService.permissaoDoUsuario(user);
        if (!perm.podeVer) throw Object.assign(new Error('Sem permissão para Delivery.'), { statusHttp: 403 });
        if (horaEntrega === undefined) throw Object.assign(new Error('Informe horaEntrega (ou null para limpar).'), { statusHttp: 400 });
        const hora = require('./pedidoService').normalizarHoraEntrega(horaEntrega); // 400 se inválido
        const existe = await prisma.pedido.findUnique({ where: { id: pedidoId }, select: { id: true } });
        if (!existe) throw Object.assign(new Error('Pedido não encontrado.'), { statusHttp: 404 });
        await prisma.pedido.update({ where: { id: pedidoId }, data: { horaEntrega: hora } });
        // Agenda Produção (best-effort, fora de transação): o evento termina no novo horário
        try {
            const gcal = require('./googleCalendarService');
            const kf = await prisma.kitFestaPedido.findFirst({ where: { pedidoId }, select: { id: true } });
            if (kf) gcal.disparar(gcal.sincronizarKitFesta, kf.id);
            gcal.disparar(gcal.sincronizarPedidoDelivery, pedidoId);
        } catch (gErr) { console.error('[Delivery] agenda Produção (hora):', gErr.message); }
        return { ok: true, horaEntrega: hora };
    },

    // Diagnóstico: por que esse pedido aparece (ou não) no Kanban?
    diagnosticar: async (numeroOuId) => {
        const whereId = /^[0-9a-f-]{36}$/i.test(String(numeroOuId))
            ? { id: numeroOuId }
            : { numero: parseInt(numeroOuId) };
        const pedido = await prisma.pedido.findFirst({
            where: whereId,
            include: {
                itens: { include: { produto: { select: { nome: true, categoria: true, categoriaProdutoId: true } } } }
            }
        });
        if (!pedido) return { encontrado: false, motivo: 'Pedido não encontrado' };

        const filtros = await deliveryService._produtoWhereFiltros();
        const status = await prisma.deliveryStatus.findUnique({ where: { pedidoId: pedido.id } });
        const itensCategorias = pedido.itens.map(i => ({
            produto: i.produto?.nome,
            categoria: i.produto?.categoria,
            categoriaProdutoId: i.produto?.categoriaProdutoId
        }));
        const matchItem = (item) => filtros.some(f => {
            if (item.produto?.categoria !== f.categoria) return false;
            if (f.categoriaProdutoId?.in) {
                return f.categoriaProdutoId.in.includes(item.produto?.categoriaProdutoId);
            }
            return true;
        });
        const temItemElegivel = pedido.itens.some(matchItem);
        const ativo = !pedido.cancelado && pedido.situacaoCA !== 'CANCELADO'
            && pedido.statusEnvio !== 'EXCLUIDO' && !pedido.devolucaoFinalizada;
        const faturado = pedido.situacaoCA === 'FATURADO';

        return {
            encontrado: true,
            pedidoId: pedido.id,
            numero: pedido.numero,
            cancelado: pedido.cancelado,
            situacaoCA: pedido.situacaoCA,
            statusEnvio: pedido.statusEnvio,
            devolucaoFinalizada: pedido.devolucaoFinalizada,
            filtrosAtivos: filtros,
            itensCategorias,
            temItemElegivel,
            deliveryStatus: status,
            // Só aparece no Kanban se: tem delivery_status, item elegível, não está
            // cancelado/excluído/devolvido e está FATURADO (regra de 17/09).
            noKanban: !!status && temItemElegivel && ativo && faturado
        };
    },

    // ── Trigger: ao criar pedido, se tiver item de categoria ativa, cria delivery_status ──
    garantirStatusParaPedido: async (pedidoId) => {
        const filtros = await deliveryService._produtoWhereFiltros();
        if (!filtros.length) return null;

        // Não cria status para pedidos cancelados, excluídos ou já devolvidos.
        const pedido = await prisma.pedido.findUnique({
            where: { id: pedidoId },
            select: { cancelado: true, situacaoCA: true, statusEnvio: true, devolucaoFinalizada: true }
        });
        if (!pedido) return null;
        if (pedido.cancelado || pedido.situacaoCA === 'CANCELADO' || pedido.statusEnvio === 'EXCLUIDO' || pedido.devolucaoFinalizada) return null;

        const tem = await prisma.pedidoItem.findFirst({
            where: {
                pedidoId,
                OR: filtros.map(f => ({ produto: f }))
            },
            select: { id: true }
        });
        if (!tem) return null;

        const existente = await prisma.deliveryStatus.findUnique({ where: { pedidoId } });
        if (existente) return existente;

        return await prisma.deliveryStatus.create({
            data: { pedidoId, etapa: 'PEDIDO' }
        });
    }
};

module.exports = deliveryService;
