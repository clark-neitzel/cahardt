// Tipos de uso de conta financeira (valor gravado → rótulo para a tela)
export const TIPOS_USO = [
    { value: 'CONTA_CORRENTE', label: 'Conta corrente' },
    { value: 'BOLETO_BANCARIO', label: 'Banco (boleto)' },
    { value: 'DINHEIRO', label: 'Dinheiro / caixa' },
    { value: 'ASAAS', label: 'Asaas' },
    { value: 'CARTAO_CREDITO', label: 'Cartão de crédito' },
    { value: 'APLICACAO', label: 'Aplicação' },
    { value: 'POUPANCA', label: 'Poupança' },
    { value: 'OUTROS', label: 'Outros' },
    { value: 'CONTA_SOCIO', label: 'Conta do sócio' }
];

// Tipo desconhecido (conta antiga) mostra o valor cru, sem quebrar
export const rotuloTipoUso = (valor) => {
    if (!valor) return '—';
    return TIPOS_USO.find(t => t.value === valor)?.label || String(valor);
};
