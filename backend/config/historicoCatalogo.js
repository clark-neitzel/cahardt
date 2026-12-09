// =====================================================================
// CATÁLOGO DO HISTÓRICO DE EVENTOS (formato genérico por entidade)
//
// É a DOCUMENTAÇÃO que o agente (Luke) e a tela leem: cada fato que pode aparecer num
// histórico tem aqui um `codigo` estável em MAIÚSCULAS, a `categoria`, uma descrição, o
// tom padrão e a FUNÇÃO que escreve a frase a partir dos dados estruturados.
//
// REGRAS (valem para todas as fases e entidades — ver docs/historico-pedido/PLANO-FASE-1.md):
//  - Um evento = um fato. Nunca se edita nem se apaga evento; correção é evento novo.
//  - `codigo` NUNCA é renomeado ou removido; só se acrescenta código novo.
//  - Dado estruturado primeiro, frase depois: `titulo`/`detalhe` são GERADOS aqui a partir
//    dos campos estruturados. Nada pode existir só dentro do texto.
//  - Categoria vem do catálogo (o bloqueio por área, no futuro, é aplicado em cima dela).
//
// Quem consome: backend/services/pedidoHistoricoService.js (monta) e
// backend/utils/historicoEvento.js (valida e ordena). Doc para agentes:
// backend/docs/historico-eventos.md.
// =====================================================================

const VERSAO_FORMATO = 1;

const CATEGORIAS = ['PEDIDO', 'LOGISTICA', 'ENTREGA', 'FINANCEIRO', 'FISCAL', 'COMUNICACAO'];
const ORIGENS_DADO = ['REGISTRADO', 'DERIVADO', 'DEDUZIDO'];
const TIPOS_QUEM = ['USUARIO', 'SISTEMA', 'WEBHOOK', 'CLIENTE', 'DESCONHECIDO'];
const TONS = ['normal', 'ouro', 'vermelho', 'aviso'];
const PRECISOES = ['HORA', 'DIA'];

// Rótulo de "onde" o fato aconteceu (selo na tela). Acrescentar sim; renomear não.
const ONDE = {
    ROTA: 'Cobrança em Rota',
    CAIXA: 'Caixa',
    CONTAS_RECEBER: 'Contas a Receber',
    CONCILIACAO: 'Conciliação bancária',
    ASAAS: 'Asaas',
    SYNC_CA: 'Sincronização do Conta Azul',
    AUTOMATICO: 'Automático',
    PEDIDOS: 'Pedidos',
    DEVOLUCAO: 'Devolução',
    NOTA_FISCAL: 'Nota fiscal',
    NAO_REGISTRADO: 'Origem não registrada',
    WHATSAPP_ANA: 'WhatsApp (Ana)'
};

const NOME_NAO_REGISTRADO = 'Não registrado';

// ── Formatadores usados pelas frases ────────────────────────────────────────
function brl(n) {
    const v = Math.round(Number(n || 0) * 100) / 100;
    const [inteiro, dec] = Math.abs(v).toFixed(2).split('.');
    const milhar = inteiro.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return `${v < 0 ? '-' : ''}R$ ${milhar},${dec}`;
}

// 'YYYY-MM-DD' → 'dd/mm'
function ddmm(ymd) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ''));
    return m ? `${m[3]}/${m[2]}` : null;
}

const minusc = (s) => String(s || '').trim().toLowerCase();

// "Parcela 2/3" ou "Parcela 1" (quando não se sabe o total)
function rotuloParcela(d) {
    if (!d.numeroParcela) return 'Parcela';
    return d.totalParcelas > 1 ? `Parcela ${d.numeroParcela}/${d.totalParcelas}` : `Parcela ${d.numeroParcela}`;
}

// Forma de pagamento "crua" do banco (PIX_PAGAMENTO_INSTANTANEO, DINHEIRO, BOLETO_BANCARIO...) → rótulo legível.
// Só texto de tela: o valor original continua em `dados.forma`. Nome já legível (tem minúscula, ex.: "PIX Asaas",
// "Cartão de Crédito") é mantido como está.
function formaLegivel(forma) {
    const orig = String(forma == null ? '' : forma).trim();
    if (!orig) return null;
    if (/[a-zà-ú]/.test(orig)) return orig;
    const k = orig.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, '_');
    if (k.startsWith('PIX')) return 'Pix';
    if (k.startsWith('DINHEIRO')) return 'Dinheiro';
    if (k.startsWith('BOLETO')) return 'Boleto';
    if (k.includes('CREDITO')) return 'Cartão de crédito';
    if (k.includes('DEBITO')) return 'Cartão de débito';
    if (k.startsWith('CARTAO')) return 'Cartão';
    if (k.startsWith('TRANSFERENCIA') || k === 'TED' || k === 'DOC') return 'Transferência';
    if (k.startsWith('DEPOSITO')) return 'Depósito';
    if (k.startsWith('CHEQUE')) return 'Cheque';
    const palavras = k.split('_').filter(Boolean).map((w) => w.toLowerCase());
    return palavras.length ? palavras[0].charAt(0).toUpperCase() + palavras[0].slice(1) + (palavras.length > 1 ? ' ' + palavras.slice(1).join(' ') : '') : orig;
}

// "no mesmo minuto" / "1 minuto antes" / "N minutos antes" (nunca "0 min antes")
function minutosAntes(min) {
    if (min == null) return 'pouco antes';
    if (min <= 0) return 'no mesmo minuto';
    return min === 1 ? '1 minuto antes' : `${min} minutos antes`;
}

const nomeQuem = (d) => (d.quem && d.quem.tipo !== 'DESCONHECIDO' && d.quem.nome) ? d.quem.nome : null;
// Só pessoa de verdade (nome do sistema/webhook já está no próprio texto da frase)
const nomePessoa = (d) => (d.quem && d.quem.tipo === 'USUARIO' && d.quem.nome) ? d.quem.nome : null;
const tipoCobranca = (d) => (d.tipoCobranca === 'PIX' ? 'QR Pix' : 'Boleto');

const CAUSAS_CANCELAMENTO = {
    MANUAL: 'cancelado manualmente',
    VALOR_ALTERADO: 'valor do pedido alterado',
    PEDIDO_QUITADO: 'pedido quitado',
    PARCELA_QUITADA: 'parcela quitada',
    PEDIDO_CANCELADO: 'pedido cancelado',
    PEDIDO_EXCLUIDO: 'pedido excluído',
    DEVOLUCAO: 'devolução do pedido',
    ASAAS: 'cancelado direto no Asaas'
};

// ── Nota fiscal (eventos FISCAIS, 12/2026) ─────────────────────────────────
const ROTULO_TIPO_NOTA = { VENDA: 'NF-e', DEVOLUCAO: 'NF-e de devolução', BONIFICACAO: 'NF-e de bonificação' };
const rotuloNota = (d) => `${ROTULO_TIPO_NOTA[d.tipoNota] || 'NF-e'}${d.teste ? ' (teste)' : ''}`;
const numNota = (d) => (d.numeroNota != null ? ` nº ${d.numeroNota}` : '');

/**
 * Motivo devolvido pela SEFAZ/Focus em texto legível: tira o prefixo "Rejeicao:" / "Validação Focus:",
 * junta espaços, põe maiúscula inicial e ponto final, e corta mensagem enorme. O texto original
 * continua em `dados.mensagemSefaz`.
 */
function mensagemSefazLegivel(msg) {
    let m = String(msg == null ? '' : msg).replace(/\s+/g, ' ').trim();
    m = m.replace(/^((valida[cç][aã]o focus|rejei[cç][aã]o)\s*:\s*)+/i, '').trim(); // repetido também ("Rejeicao: Rejeicao: …")
    if (!m) return null;
    if (m.length > 500) m = `${m.slice(0, 497).trim()}...`;
    m = m.charAt(0).toUpperCase() + m.slice(1);
    return /[.!?]$/.test(m) ? m : `${m}.`;
}
const motivoNota = (d) => (d.motivo ? `Motivo: ${d.motivo}` : 'O motivo não foi informado.');

// ── Os eventos ──────────────────────────────────────────────────────────────
// ordem: desempate CAUSAL entre fatos que acontecem quase juntos (ver ordenarEventos):
// gerado/registrado (0) < pago no Asaas (0.5) < baixa/desconto (1) < estorno da cobrança (1.2)
// < estorno da baixa (1.4) < cancelamento do boleto (2) < parcela quitada (3).
const EVENTOS = {
    // ── Pedido ──
    PEDIDO_OBSERVACAO_ADICIONADA: {
        categoria: 'PEDIDO', ordem: 0,
        descricao: 'Uma informação foi acrescentada ao pedido, antes da entrega, pela equipe no app ou pela Ana no WhatsApp. Uso interno: não sai na nota nem vai ao cliente.',
        frase: (d) => ({
            titulo: `${nomeQuem(d) || 'Alguém'} acrescentou uma informação ao pedido`,
            detalhe: d.texto || null
        })
    },

    // ── Asaas ──
    ASAAS_BOLETO_GERADO: {
        categoria: 'FINANCEIRO', ordem: 0,
        descricao: 'Um boleto foi emitido no Asaas para uma parcela do pedido.',
        frase: (d) => ({
            titulo: `${nomeQuem(d) ? `${nomeQuem(d)} emitiu` : 'Emitido'} o boleto de ${brl(d.valor)}${d.vencimentoDDMM ? ` (vence ${d.vencimentoDDMM})` : ''}`,
            detalhe: d.rotuloParcela ? `${d.rotuloParcela}.` : null
        })
    },
    ASAAS_PIX_GERADO: {
        categoria: 'FINANCEIRO', ordem: 0,
        descricao: 'Um QR Pix foi gerado no Asaas para o pedido.',
        frase: (d) => ({
            titulo: `${nomeQuem(d) ? `${nomeQuem(d)} gerou` : 'Gerado'} o QR Pix de ${brl(d.valor)}`,
            detalhe: d.vencimentoDDMM ? `Válido até ${d.vencimentoDDMM}.` : null
        })
    },
    ASAAS_COBRANCA_PAGA: {
        categoria: 'FINANCEIRO', ordem: 0.5, tom: 'ouro',
        descricao: 'O cliente pagou o boleto/QR Pix e o Asaas confirmou o recebimento.',
        frase: (d) => ({
            titulo: `${tipoCobranca(d)} pago pelo cliente: ${brl(d.valor)} (confirmado pelo Asaas)`,
            detalhe: d.baixaNaoRegistrada
                ? 'Atenção: o pagamento chegou, mas a baixa no app ainda não foi registrada.'
                : null
        })
    },
    ASAAS_COBRANCA_CANCELADA: {
        categoria: 'FINANCEIRO', ordem: 2, tom: 'aviso',
        descricao: 'O boleto/QR Pix foi cancelado no Asaas (deixou de ser pagável). Traz a causa e, quando o sistema sabe, quem acionou.',
        frase: (d) => {
            const partes = [];
            if (d.quemDeduzido && nomeQuem(d)) {
                partes.push(`Quem acionou foi deduzido: ${nomeQuem(d)} registrou uma baixa ${minutosAntes(d.minutosAposBaixa)} do cancelamento.`);
            } else if (d.quem && d.quem.tipo === 'SISTEMA') {
                partes.push('Cancelado automaticamente pelo sistema.'); // registro novo sem usuário: rotina/faxina/sincronização
            } else if (nomeQuem(d)) {
                partes.push(`Acionado por ${nomeQuem(d)}.`);
            } else if (d.quem && d.quem.tipo === 'USUARIO') {
                partes.push('Acionado por um usuário não identificado.'); // gravou o id mas o cadastro não resolve o nome
            } else if (d.quem && d.quem.tipo === 'DESCONHECIDO') {
                partes.push('Cancelamento antigo: nessa época o sistema ainda não guardava quem acionou.');
            }
            return {
                titulo: `${tipoCobranca(d)} de ${brl(d.valor)} cancelado no Asaas${d.causaTexto ? ` — ${d.causaTexto}` : ''}`,
                detalhe: partes.join(' ') || null
            };
        }
    },
    ASAAS_COBRANCA_ESTORNADA: {
        categoria: 'FINANCEIRO', ordem: 1.2, tom: 'vermelho',
        descricao: 'O Asaas devolveu ao cliente um boleto/QR Pix que já tinha sido pago.',
        frase: (d) => ({
            titulo: `${tipoCobranca(d)} de ${brl(d.valor)} estornado no Asaas (valor devolvido ao cliente)`,
            detalhe: null
        })
    },

    // ── Cobrança em Rota ──
    COBRANCA_ROTA_INCLUIDA_NA_CARGA: {
        categoria: 'FINANCEIRO', ordem: 0,
        descricao: 'Uma parcela do pedido foi pendurada numa carga para ser cobrada na rua.',
        frase: (d) => ({
            titulo: `${nomeQuem(d) ? `${nomeQuem(d)} pendurou` : 'Pendurada'} a cobrança de ${brl(d.valor)} na carga #${d.embarqueNumero ?? '?'}`,
            detalhe: [d.motoristaNome ? `Motorista da carga: ${d.motoristaNome}.` : null, d.rotuloParcela ? `${d.rotuloParcela}.` : null].filter(Boolean).join(' ') || null
        })
    },
    COBRANCA_ROTA_REGISTRADA: {
        categoria: 'FINANCEIRO', ordem: 0,
        descricao: 'O motorista/vendedor registrou na rua que cobrou o cliente. Isso AINDA não é baixa: o dinheiro só entra no sistema na baixa do Caixa.',
        frase: (d) => ({
            titulo: `${nomeQuem(d) || 'Alguém'} cobrou ${brl(d.valor)}${formaLegivel(d.forma) ? ` em ${minusc(formaLegivel(d.forma))}` : ''} na rota`,
            detalhe: [d.rotuloParcela ? `${d.rotuloParcela}.` : null, d.observacao ? `Obs.: ${d.observacao}` : null].filter(Boolean).join(' ') || null
        })
    },
    COBRANCA_ROTA_NAO_COBRADA: {
        categoria: 'FINANCEIRO', ordem: 0, tom: 'aviso',
        descricao: 'Na rua, não foi possível cobrar o cliente. O título segue em aberto.',
        frase: (d) => ({
            titulo: `${nomeQuem(d) || 'Alguém'} não conseguiu cobrar ${brl(d.valor)} na rota`,
            detalhe: [
                d.responsavelTipo ? `Fica com: ${d.responsavelTipo === 'VENDEDOR' ? 'o vendedor' : 'o escritório'}.` : null,
                d.observacao ? `Obs.: ${d.observacao}` : null
            ].filter(Boolean).join(' ') || null
        })
    },

    // ── Baixas e movimentos da parcela ──
    PARCELA_BAIXA: {
        categoria: 'FINANCEIRO', ordem: 1, tom: 'ouro',
        descricao: 'Uma baixa (recebimento) foi registrada numa parcela. O autor e o "onde" dependem da ORIGEM da baixa: Caixa, Contas a Receber, Conciliação, Asaas (automático) ou Sincronização do Conta Azul (automático).',
        frase: (d) => {
            const forma = formaLegivel(d.forma) ? ` (${formaLegivel(d.forma)})` : '';
            const caixa = d.caixaDDMM ? ` (caixa de ${d.caixaDDMM})` : '';
            let titulo;
            switch (d.ondeCodigo) {
                case 'CAIXA': titulo = `${nomeQuem(d) || 'Alguém'} deu a baixa de ${brl(d.valor)}${forma} no Caixa${caixa}`; break;
                case 'CONTAS_RECEBER': titulo = `${nomeQuem(d) || 'Alguém'} deu a baixa de ${brl(d.valor)}${forma} em Contas a Receber`; break;
                case 'CONCILIACAO': titulo = `Baixa de ${brl(d.valor)}${forma} pela conciliação bancária${nomePessoa(d) ? ` (${nomePessoa(d)})` : ''}`; break;
                case 'ASAAS': titulo = `Baixa de ${brl(d.valor)}${forma} confirmada pelo banco (automático)`; break;
                case 'SYNC_CA': titulo = `Baixa de ${brl(d.valor)}${forma} trazida do Conta Azul (automático)`; break;
                default: titulo = `Baixa de ${brl(d.valor)}${forma} — autor não registrado`;
            }
            const detalhe = [
                d.rotuloParcela ? `${d.rotuloParcela}.` : null,
                d.cobradoPorNome ? `Cobrado na rua por ${d.cobradoPorNome}.` : null,
                d.dataPagamentoDDMM ? `Data do pagamento: ${d.dataPagamentoDDMM}.` : null,
                d.origemInferida ? 'Origem deduzida do texto da baixa (registro antigo).' : null
            ].filter(Boolean).join(' ');
            return { titulo, detalhe: detalhe || null };
        }
    },
    PARCELA_BAIXA_PARCIAL: {
        categoria: 'FINANCEIRO', ordem: 1, tom: 'ouro',
        descricao: 'Baixa PARCIAL: o valor recebido não quitou a parcela. Mesma lógica de autor/onde da PARCELA_BAIXA.',
        frase: (d) => {
            const base = {
                CAIXA: `${nomeQuem(d) || 'Alguém'} deu baixa parcial de ${brl(d.valor)}${formaLegivel(d.forma) ? ` (${formaLegivel(d.forma)})` : ''} no Caixa${d.caixaDDMM ? ` (caixa de ${d.caixaDDMM})` : ''}`,
                CONTAS_RECEBER: `${nomeQuem(d) || 'Alguém'} deu baixa parcial de ${brl(d.valor)}${formaLegivel(d.forma) ? ` (${formaLegivel(d.forma)})` : ''} em Contas a Receber`,
                CONCILIACAO: `Baixa parcial de ${brl(d.valor)} pela conciliação bancária${nomePessoa(d) ? ` (${nomePessoa(d)})` : ''}`,
                ASAAS: `Baixa parcial de ${brl(d.valor)} confirmada pelo banco (automático)`,
                SYNC_CA: `Baixa parcial de ${brl(d.valor)} trazida do Conta Azul (automático)`
            }[d.ondeCodigo] || `Baixa parcial de ${brl(d.valor)} — autor não registrado`;
            return {
                titulo: base,
                detalhe: [d.rotuloParcela ? `${d.rotuloParcela}.` : null, d.saldoAposBaixa != null ? `Saldo da parcela depois desta baixa: ${brl(d.saldoAposBaixa)}.` : null,
                    d.dataPagamentoDDMM ? `Data do pagamento: ${d.dataPagamentoDDMM}.` : null].filter(Boolean).join(' ') || null
            };
        }
    },
    PARCELA_BAIXA_AGUARDANDO_BANCO: {
        categoria: 'FINANCEIRO', ordem: 1, tom: 'aviso',
        descricao: 'Pix comum/cartão INFORMADO no Caixa: ainda NÃO é baixa de verdade — só vira baixa quando a Conciliação Bancária casar o valor com o extrato.',
        frase: (d) => ({
            titulo: `${nomeQuem(d) || 'Alguém'} informou ${brl(d.valor)}${formaLegivel(d.forma) ? ` em ${minusc(formaLegivel(d.forma))}` : ''} no Caixa — aguardando o banco confirmar`,
            detalhe: ['Ainda não quitou a parcela: depende da conciliação com o extrato.', d.rotuloParcela ? `${d.rotuloParcela}.` : null, d.caixaDDMM ? `Caixa de ${d.caixaDDMM}.` : null].filter(Boolean).join(' ')
        })
    },
    PARCELA_BAIXA_CONCILIADA: {
        categoria: 'FINANCEIRO', ordem: 1.1,
        descricao: 'A baixa informada no Caixa foi casada com o extrato do banco na Conciliação Bancária. Em baixa anterior à regra de 09/2026 (`dados.soConferencia = true`) é só uma CONFERÊNCIA: a baixa já valia desde o Caixa e a quitação não muda.',
        frase: (d) => ({
            titulo: d.soConferencia
                ? `${d.auto ? 'Conciliação automática' : (nomeQuem(d) || 'Alguém')} conferiu ${brl(d.valor)} com o extrato do banco`
                : `${d.auto ? 'Conciliação automática' : (nomeQuem(d) || 'Alguém')} confirmou ${brl(d.valor)} no extrato do banco`,
            detalhe: [d.rotuloParcela ? `${d.rotuloParcela}.` : null, d.soConferencia ? 'A baixa já valia desde o Caixa; a conferência não mudou a quitação.' : null].filter(Boolean).join(' ') || null
        })
    },
    PARCELA_BAIXA_LEGADA: {
        categoria: 'FINANCEIRO', ordem: 1,
        descricao: 'Parcela com valor pago mas sem nenhuma linha no registro detalhado de baixas (anterior ao ledger): só se sabe o dia e o valor. Sem autor.',
        frase: (d) => ({
            titulo: `${d.parcial ? 'Baixa parcial' : 'Baixa'} de ${brl(d.valor)}${formaLegivel(d.forma) ? ` (${formaLegivel(d.forma)})` : ''} registrada antes do histórico detalhado`,
            detalhe: [d.rotuloParcela ? `${d.rotuloParcela}.` : null, 'Não há autor nem hora: o sistema ainda não guardava o detalhe das baixas.'].filter(Boolean).join(' ')
        })
    },
    PARCELA_DESCONTO: {
        categoria: 'FINANCEIRO', ordem: 1, tom: 'aviso',
        descricao: 'Foi dado desconto numa parcela.',
        frase: (d) => ({
            titulo: `${nomeQuem(d) || 'Alguém'} deu desconto de ${brl(d.valor)}${d.ondeCodigo === 'CAIXA' ? ' no Caixa' : (d.ondeCodigo === 'CONTAS_RECEBER' ? ' em Contas a Receber' : '')}`,
            detalhe: [d.rotuloParcela ? `${d.rotuloParcela}.` : null, d.motivo ? `Motivo: ${d.motivo}.` : null].filter(Boolean).join(' ') || null
        })
    },
    PARCELA_ABATIMENTO_DEVOLUCAO: {
        categoria: 'FINANCEIRO', ordem: 1, tom: 'aviso',
        descricao: 'Uma devolução de mercadoria abateu o valor de uma parcela (não é dinheiro recebido).',
        frase: (d) => ({
            titulo: `Devolução abateu ${brl(d.valor)} da parcela${nomeQuem(d) ? ` (registrado por ${nomeQuem(d)})` : ''}`,
            detalhe: [d.rotuloParcela ? `${d.rotuloParcela}.` : null, d.motivo ? `${d.motivo}.` : null].filter(Boolean).join(' ') || null
        })
    },
    PARCELA_BAIXA_ESTORNADA: {
        categoria: 'FINANCEIRO', ordem: 1.4, tom: 'vermelho',
        descricao: 'Uma baixa/desconto foi estornado (desfeito). A baixa original continua no histórico; o estorno é um fato novo.',
        frase: (d) => ({
            titulo: d.automatico
                ? `Baixa de ${brl(d.valor)} estornada automaticamente (${d.motivoAutomatico || 'estorno no Asaas'})`
                : `${nomeQuem(d) || 'Alguém'} estornou a baixa de ${brl(d.valor)}`,
            detalhe: [d.rotuloParcela ? `${d.rotuloParcela}.` : null, formaLegivel(d.formaOriginal) ? `Baixa original: ${formaLegivel(d.formaOriginal)}.` : null,
                d.descontoDesfeito > 0 ? `Desfez também o desconto de ${brl(d.descontoDesfeito)} dado junto.` : null,
                !nomeQuem(d) && !d.automatico ? 'O sistema não guardou quem estornou.' : null].filter(Boolean).join(' ') || null
        })
    },
    PARCELA_QUITADA: {
        categoria: 'FINANCEIRO', ordem: 3, tom: 'ouro',
        descricao: 'A parcela ficou totalmente paga (recebido + desconto cobrem o valor).',
        frase: (d) => ({
            titulo: `${d.rotuloParcela || 'Parcela'} quitada`,
            detalhe: d.semLedger ? 'Pagamento anterior ao registro detalhado de baixas: a data é a da parcela.' : null
        })
    },

    // ── Nota fiscal (NF-e emitida pelo app via Focus). Um registro de nota gera NFE_ENVIADA + o resultado. ──
    NFE_ENVIADA: {
        categoria: 'FISCAL', ordem: 0,
        descricao: 'O app mandou a NF-e para a SEFAZ (data = criação do registro da nota). Não vem quando a nota foi barrada pela validação do próprio app (nunca chegou à SEFAZ).',
        frase: (d) => ({ titulo: `${rotuloNota(d)} enviada para a SEFAZ`, detalhe: d.serie != null ? `Série ${d.serie}.` : null })
    },
    NFE_PROCESSANDO: {
        categoria: 'FISCAL', ordem: 0.5,
        descricao: 'A SEFAZ ainda não respondeu sobre a NF-e. Fica em tom de aviso se passar de 15 minutos sem resposta.',
        frase: (d) => ({
            titulo: `${rotuloNota(d)} aguardando resposta da SEFAZ`,
            detalhe: d.minutosParada != null && d.minutosParada > 0 ? `Sem resposta há ${d.minutosParada} minuto${d.minutosParada === 1 ? '' : 's'}.` : null
        })
    },
    NFE_AUTORIZADA: {
        categoria: 'FISCAL', ordem: 1, tom: 'ouro',
        descricao: 'A SEFAZ autorizou a NF-e. Traz número, série e chave (em `dados`) e, com permissão, os documentos DANFE (PDF) e XML.',
        frase: (d) => ({
            titulo: `${rotuloNota(d)}${numNota(d)} autorizada`,
            detalhe: [d.serie != null ? `Série ${d.serie}.` : null,
                d.dataAproximada ? 'A data é a da última atualização do registro da nota no app; pode ser posterior à autorização.' : null].filter(Boolean).join(' ') || null
        })
    },
    NFE_REJEITADA: {
        categoria: 'FISCAL', ordem: 1, tom: 'vermelho',
        descricao: 'A NF-e foi RECUSADA (pela SEFAZ ou pela validação do app antes de enviar) e NÃO foi emitida. Em `dados.chegouNaSefaz` vem se a recusa foi da SEFAZ. Se depois houve nota autorizada para o mesmo pedido, o tom cai para aviso.',
        frase: (d) => ({
            titulo: d.chegouNaSefaz === false
                ? `${rotuloNota(d)} recusada na validação do app — não chegou à SEFAZ`
                : `${rotuloNota(d)} recusada pela SEFAZ`,
            detalhe: `${motivoNota(d)} A nota NÃO foi emitida.`
        })
    },
    NFE_DENEGADA: {
        categoria: 'FISCAL', ordem: 1, tom: 'vermelho',
        descricao: 'A SEFAZ DENEGOU a NF-e (uso não autorizado do emitente/destinatário): a nota não vale.',
        frase: (d) => ({
            titulo: `${rotuloNota(d)} denegada pela SEFAZ`,
            detalhe: `${motivoNota(d)} A nota NÃO foi emitida e não pode ser usada.`
        })
    },
    NFE_CANCELADA: {
        categoria: 'FISCAL', ordem: 1, tom: 'aviso',
        descricao: 'A NF-e foi cancelada. O app só sabe o estado final (a data é a da última atualização do registro).',
        frase: (d) => ({
            titulo: `${rotuloNota(d)}${numNota(d)} cancelada`,
            detalhe: d.motivo ? `Retorno: ${d.motivo}` : null
        })
    },
    NFE_EMAIL_ENVIADO: {
        categoria: 'FISCAL', ordem: 2,
        descricao: 'Um usuário pediu, pelo app, o envio da NF-e por e-mail. Saiu do e-mail da Hardt (com a DANFE e o XML do app) ou, se esse caminho não pôde ser usado, pelo serviço de nota fiscal (Focus NFe). Em ambos o servidor aceitou o envio: não é prova de que o e-mail chegou. Registros antigos, sem o caminho, foram todos pela Focus.',
        // "mandou", nunca "entregue": só se sabe que o pedido de envio foi aceito
        frase: (d) => {
            const para = d.emails && d.emails.length ? `Para: ${d.emails.join(', ')}` : null;
            const caminho = d.via === 'SMTP' ? 'enviado pelo e-mail da Hardt' : 'enviado pelo serviço de nota fiscal (e-mail padrão)';
            return {
                titulo: `${nomeQuem(d) || 'Alguém'} mandou a ${rotuloNota(d)}${numNota(d)} por e-mail`,
                detalhe: para ? `${para} · ${caminho}` : caminho
            };
        }
    }
};

// ── API do catálogo ─────────────────────────────────────────────────────────
function definicao(codigo) {
    const e = EVENTOS[codigo];
    if (!e) throw new Error(`Código de evento fora do catálogo: ${codigo}`);
    return e;
}

/** Escreve a frase (titulo/detalhe) do evento a partir dos dados estruturados. */
function montarFrase(codigo, dados) {
    const r = definicao(codigo).frase(dados || {});
    return { titulo: r.titulo, detalhe: r.detalhe || null };
}

/** Lista pública do catálogo (para o doc do agente e para testes). */
function listarCatalogo() {
    return Object.entries(EVENTOS).map(([codigo, e]) => ({
        codigo, categoria: e.categoria, tom: e.tom || 'normal', ordem: e.ordem, descricao: e.descricao
    }));
}

module.exports = {
    VERSAO_FORMATO, CATEGORIAS, ORIGENS_DADO, TIPOS_QUEM, TONS, PRECISOES, ONDE, NOME_NAO_REGISTRADO,
    CAUSAS_CANCELAMENTO, EVENTOS, definicao, montarFrase, listarCatalogo,
    brl, ddmm, rotuloParcela, formaLegivel, mensagemSefazLegivel
};
