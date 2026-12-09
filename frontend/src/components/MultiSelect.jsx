import React, { useState, useRef, useEffect } from 'react';
import { ChevronDown, X, Check } from 'lucide-react';
import { chaveBusca } from '../utils/cidade';

// Supports string arrays OR object arrays { value, label }
// `summary`: ao invés de listar todos os chips selecionados, mostra um resumo
//   compacto ("N selecionado(s)") para economizar espaço.
// `searchable`: exibe um campo de busca dentro do dropdown.
//
// `variante="filtro"` (opcional — padrão 'padrao' = visual antigo, sem mudança para os demais usos):
//   campo de filtro no estilo da tela de Clientes — gatilho em caixa com os nomes marcados
//   ("Araquari, Joinville") + contador, linhas com checkbox de 44px no toque, busca sem acento,
//   rodapé "Limpar / N marcadas". Props só dessa variante (todas opcionais):
//   - `countKey`: campo do objeto com o total mostrado ao lado do nome (ex.: nº de clientes);
//   - `groupKey`: campo do objeto com o título de grupo (linhas consecutivas do mesmo grupo
//     ganham um cabeçalho — ex.: "Cadastro incompleto"); sem grupo = lista corrida;
//   - `marcadaNoun`: palavra do rodapé ("marcada" → "2 marcadas");
//   - `placeholderBusca`: texto do campo de busca do menu (padrão "Buscar...");
//   - `aviso`: texto de estado do menu (ex.: "Carregando cidades...", "Não foi possível carregar...") —
//     aparece no lugar de "Nenhuma opção disponível" quando a lista está vazia, ou como linha de aviso
//     acima das opções que já existem (ex.: as já marcadas).
//   Na variante "filtro" a tecla Esc fecha o menu.
const MultiSelect = ({ options, selected, onChange, placeholder = "Selecione...", valueKey, labelKey, summary = false, searchable = false, summaryNoun = 'selecionado', variante = 'padrao', countKey, groupKey, marcadaNoun = 'marcada', placeholderBusca = 'Buscar...', aviso }) => {
    const [isOpen, setIsOpen] = useState(false);
    const [query, setQuery] = useState('');
    const dropdownRef = useRef(null);
    const gatilhoRef = useRef(null);

    const getValue = (opt) => valueKey ? opt[valueKey] : opt;
    const getLabel = (opt) => labelKey ? opt[labelKey] : opt;

    useEffect(() => {
        const handleClickOutside = (event) => {
            if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
                setIsOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    // Esc fecha o menu da variante "filtro" (e o foco volta ao gatilho). Ouvido na captura e
    // sem deixar o evento seguir: uma janela aberta atrás não fecha junto (perderia o que foi digitado).
    useEffect(() => {
        if (variante !== 'filtro' || !isOpen) return undefined;
        const aoTeclar = (e) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.stopPropagation();
            setIsOpen(false);
            gatilhoRef.current?.focus({ preventScroll: true });
        };
        document.addEventListener('keydown', aoTeclar, true);
        return () => document.removeEventListener('keydown', aoTeclar, true);
    }, [variante, isOpen]);

    const toggleOption = (opt) => {
        const val = getValue(opt);
        if (selected.includes(val)) {
            onChange(selected.filter(item => item !== val));
        } else {
            onChange([...selected, val]);
        }
    };

    const removeOption = (e, val) => {
        e.stopPropagation();
        onChange(selected.filter(item => item !== val));
    };

    const getLabelForValue = (val) => {
        if (!valueKey) return val;
        const opt = options.find(o => getValue(o) === val);
        return opt ? getLabel(opt) : val;
    };

    // ── Variante "filtro" ────────────────────────────────────────────────────
    if (variante === 'filtro') {
        const q = chaveBusca(query);
        const visiveis = options.filter((o) => !q || chaveBusca(getLabel(o)).includes(q));
        const ativo = selected.length > 0;
        const textoGatilho = ativo ? selected.map(getLabelForValue).join(', ') : placeholder;
        // 44px de altura no toque (celular/iPad); compacto no mouse
        const abrir = () => {
            setQuery('');
            setIsOpen((v) => !v);
        };
        const comFoco = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(pointer: fine)').matches;
        let grupoAnterior;
        return (
            <div className="relative w-full" ref={dropdownRef}>
                <button
                    ref={gatilhoRef}
                    type="button"
                    onClick={abrir}
                    aria-haspopup="listbox"
                    aria-expanded={isOpen}
                    className={`w-full min-h-[44px] md:min-h-[38px] border rounded-lg flex items-center gap-2 px-2.5 text-sm text-left focus:outline-none focus:ring-1 focus:ring-primary focus:border-primary ${ativo ? 'border-primary bg-mint/35 text-primaryDark font-semibold' : 'border-gray-300 bg-white text-gray-700'}`}
                >
                    <span className="flex-1 min-w-0 truncate">{textoGatilho}</span>
                    {ativo && (
                        <span className="shrink-0 bg-primary text-white text-[11px] font-bold rounded-full px-1.5 min-w-[20px] text-center leading-5">{selected.length}</span>
                    )}
                    <ChevronDown className="h-3.5 w-3.5 text-gray-400 shrink-0" />
                </button>

                {isOpen && (
                    <div className="absolute z-50 left-0 mt-1.5 w-full md:w-auto md:min-w-[290px] bg-white rounded-xl border border-gray-200 shadow-lg p-2">
                        {searchable && (
                            <input
                                autoFocus={comFoco}
                                type="text"
                                value={query}
                                onChange={(e) => setQuery(e.target.value)}
                                placeholder={placeholderBusca}
                                className="w-full h-10 md:h-9 border border-gray-300 rounded-lg px-2.5 text-sm mb-1.5 focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                            />
                        )}
                        <div className="max-h-64 overflow-y-auto" role="listbox" aria-multiselectable="true">
                            {options.length > 0 && aviso && (
                                <div className="py-2 px-2 text-xs font-semibold text-amber-700">{aviso}</div>
                            )}
                            {options.length === 0 ? (
                                <div className="py-2 px-2 text-sm text-gray-500">{aviso || 'Nenhuma opção disponível'}</div>
                            ) : visiveis.length === 0 ? (
                                <div className="py-2 px-2 text-sm text-gray-500">Nada encontrado</div>
                            ) : visiveis.map((option) => {
                                const val = getValue(option);
                                const grupo = groupKey ? option[groupKey] : undefined;
                                const cabecalho = grupo && grupo !== grupoAnterior ? grupo : null;
                                grupoAnterior = grupo;
                                const marcado = selected.includes(val);
                                const contagem = countKey ? option[countKey] : undefined;
                                return (
                                    <React.Fragment key={val}>
                                        {cabecalho && (
                                            <div className="text-[10px] font-extrabold uppercase tracking-wider text-gray-500 px-2 pt-2.5 pb-1">{cabecalho}</div>
                                        )}
                                        <label className="flex items-center gap-2.5 px-2 min-h-[44px] md:min-h-[34px] rounded-lg cursor-pointer text-sm text-gray-800 hover:bg-gray-50">
                                            <input
                                                type="checkbox"
                                                checked={marcado}
                                                onChange={() => toggleOption(option)}
                                                className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary shrink-0"
                                            />
                                            <span className="flex-1 min-w-0 truncate">{getLabel(option)}</span>
                                            {contagem != null && (
                                                <span className="text-[11px] font-semibold text-gray-500 shrink-0">{contagem}</span>
                                            )}
                                        </label>
                                    </React.Fragment>
                                );
                            })}
                        </div>
                        <div className="flex items-center justify-between border-t border-gray-100 mt-1.5 pt-1 px-1 text-xs font-semibold">
                            <button
                                type="button"
                                onClick={() => onChange([])}
                                disabled={!ativo}
                                className="text-primary disabled:text-gray-400 min-h-[44px] md:min-h-[32px] px-1"
                            >
                                Limpar
                            </button>
                            <span className="text-gray-500">
                                {ativo ? `${selected.length} ${marcadaNoun}${selected.length !== 1 ? 's' : ''}` : 'Nenhuma marcada'}
                            </span>
                        </div>
                    </div>
                )}
            </div>
        );
    }

    return (
        <div className="relative w-full" ref={dropdownRef}>
            <div
                className="w-full bg-white border border-gray-300 rounded-md shadow-sm pl-3 pr-10 py-2 text-left cursor-pointer focus:outline-none focus:ring-1 focus:ring-primary focus:border-primary sm:text-sm min-h-[38px] flex flex-wrap gap-1 items-center"
                onClick={() => setIsOpen(!isOpen)}
            >
                {selected.length === 0 ? (
                    <span className="text-gray-500 block truncate">{placeholder}</span>
                ) : summary ? (
                    <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-blue-100 text-blue-800">
                        {selected.length} {summaryNoun}{selected.length !== 1 ? 's' : ''}
                        <button
                            onClick={(e) => { e.stopPropagation(); onChange([]); }}
                            className="ml-1 text-blue-600 hover:text-blue-800 focus:outline-none"
                            title="Limpar"
                        >
                            <X size={12} />
                        </button>
                    </span>
                ) : (
                    selected.map(val => (
                        <span key={val} className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-blue-100 text-blue-800">
                            {getLabelForValue(val)}
                            <button
                                onClick={(e) => removeOption(e, val)}
                                className="ml-1 text-blue-600 hover:text-blue-800 focus:outline-none"
                            >
                                <X size={12} />
                            </button>
                        </span>
                    ))
                )}
                <span className="absolute inset-y-0 right-0 flex items-center pr-2 pointer-events-none">
                    <ChevronDown className="h-4 w-4 text-gray-400" />
                </span>
            </div>

            {isOpen && (
                <div className="absolute z-50 mt-1 w-full bg-white shadow-lg max-h-60 rounded-md py-1 text-base ring-1 ring-black ring-opacity-5 overflow-auto focus:outline-none sm:text-sm">
                    {searchable && (
                        <div className="sticky top-0 bg-white px-2 pt-1 pb-2 border-b border-gray-100">
                            <input
                                autoFocus
                                type="text"
                                value={query}
                                onChange={(e) => setQuery(e.target.value)}
                                onClick={(e) => e.stopPropagation()}
                                placeholder="Buscar..."
                                className="w-full border border-gray-300 rounded px-2 py-1 text-sm focus:ring-1 focus:ring-primary focus:border-primary"
                            />
                        </div>
                    )}
                    {options.length === 0 ? (
                        <div className="py-2 px-4 text-gray-500">Nenhuma opção disponível</div>
                    ) : (
                        options
                            .filter((option) => !searchable || !chaveBusca(query) || chaveBusca(getLabel(option)).includes(chaveBusca(query))) // busca sem acento/caixa
                            .map((option) => {
                            const val = getValue(option);
                            const label = getLabel(option);
                            const isSelected = selected.includes(val);
                            return (
                                <div
                                    key={val}
                                    className={`cursor-pointer select-none relative py-2 pl-3 pr-9 hover:bg-gray-100 ${isSelected ? 'bg-blue-50 text-blue-900' : 'text-gray-900'}`}
                                    onClick={() => toggleOption(option)}
                                >
                                    <span className={`block truncate ${isSelected ? 'font-semibold' : 'font-normal'}`}>
                                        {label}
                                    </span>
                                    {isSelected && (
                                        <span className="absolute inset-y-0 right-0 flex items-center pr-4 text-primary">
                                            <Check className="h-4 w-4" />
                                        </span>
                                    )}
                                </div>
                            );
                        })
                    )}
                </div>
            )}
        </div>
    );
};

export default MultiSelect;
