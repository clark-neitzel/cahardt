# Animações do Luke (mascote)

Gera as animações de `frontend/public/luke/` (WebP animado com fundo transparente + `luke_tranquilo.png` parado) a partir dos vídeos originais `luke_<estado>.mp4` do dono (os originais NÃO ficam no repositório).

1. Precisa de `ffmpeg`/`ffprobe` e de Python 3 com `numpy`, `scipy` e `pillow` (ex.: `python3 -m venv venv && venv/bin/pip install numpy scipy pillow`).
2. Rodar: `python3 scripts/luke-gifs/processar.py --origem <pasta-dos-mp4> --saida frontend/public/luke --trabalho <pasta-temporaria>` (use `--estados luke_x ...` para refazer só alguns). Ajustes (tela, escala, cortes de loop, fps, qualidade) ficam nas constantes do topo do script.
3. Conferir: `python3 scripts/luke-gifs/folha_contato.py --pasta frontend/public/luke --saida docs/luke-gifs-v2/folha-contato.png` (gera a folha e avisa se o cachorro encosta na borda ou se o loop dá tranco).
4. Se mudar o tamanho da tela (240×194), ajustar `LUKE_W/LUKE_H` em `LukeMascote.jsx` e o recorte do avatar, a sombra e `.lk-hit` em `luke.css`.
