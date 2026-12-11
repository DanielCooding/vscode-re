# mini-code — editor web open source inspirado no VS Code

Um editor de código no navegador **inspirado no Visual Studio Code** (layout
do workbench, atalhos e fluxo), escrito do zero em HTML/CSS/JavaScript —
sem copiar código ou assets da Microsoft. Licença **MIT** (ver `LICENSE`):
pode usar, copiar, modificar e distribuir à vontade. Não é afiliado à
Microsoft nem é o produto dela; “Visual Studio Code” é marca da Microsoft.

Duas partes:

1. **Documentação técnica de arquitetura** (`REPORT.md`): como o VS Code para
   a web/desktop se estrutura (Electron, ASAR, `out/`, processos, extensões),
   medida na instalação local (Windows x64, v1.147.0) — referência pro que
   este projeto reproduz. Leia [`REPORT.md`](REPORT.md). Gere a evidência você mesmo:

   ```powershell
   python tools/inventory.py --hash-exe --out evidence/inventory.json
   ```

2. **Um editor web utilizável** (`app/`) — recriação clean-room, escrita do
   zero, do layout e dos conceitos do workbench (explorador, abas, busca,
   paleta de comandos, temas, atalhos estilo VS Code). Rodando com o servidor
   local abaixo, o terminal é **real** (PowerShell/`sh` no seu PC) e os
   arquivos do workspace são os arquivos da pasta, salvos no disco.

   ```powershell
   python terminal_server.py --port 8000   # terminal real + workspace do disco (127.0.0.1)
   python terminal_server.py --port 8000 --root C:\caminho\do\projeto --open
   # http://localhost:8000  — Ctrl+K Ctrl+S mostra todos os atalhos
   ```

   Sem servidor (só hospedar `app/` estático), tudo continua funcionando com
   o terminal virtual sobre o workspace em memória e persistência local.

## Para usar no seu portfólio/sitio

### Vercel (só o site estático — terminal volta ao virtual)

1. Suba esta pasta (`vscode-re/`) para um repositório no GitHub.
2. Vercel → **Add New → Project** → importe o repo. Framework: **Other**;
   Build Command: vazio; Output Directory: `app` (o `vercel.json` já aponta).
3. **Deploy**. Pronto — a URL pública abre o editor.
   (CLI, da pasta `vscode-re/`: `npm i -g vercel` + `vercel --prod`.)

Na Vercel **não** roda o `terminal_server.py` nem PowerShell do seu PC:
funciona o editor completo com terminal virtual (o front detecta a ausência
do `/api/ping` e cai pro modo virtual sozinho; a status bar mostra
`terminal: virtual`). Persistência é o `localStorage` do navegador de cada
visitante — não há workspace compartilhado nem arquivos salvos no servidor.
JavaScript roda no sandbox do navegador e Python via Pyodide (CDN, precisa
de internet na primeira execução). Abrir pasta do disco funciona no Chrome
do visitante via File System Access API, sem sair da máquina dele.

Terminal real online só em servidor contínuo (VPS) rodando o
`terminal_server.py` atrás de HTTPS **com `--token`** — nunca exponha um
endpoint de comandos sem autenticação (seria execução remota aberta).

## Hospedar o terminal em outro lugar (fora do seu PC / fora da Vercel)

O terminal real é um processo Python contínuo (`terminal_server.py`); ele
precisa de uma máquina sempre ligada. Três caminhos, do mais barato ao mais
robusto:

1. **Cloudflare Tunnel no seu PC (grátis, PC tem que ficar ligado)** — túnel
   rápido, o app + API saem pelo mesmo HTTPS (sem CORS):
   ```powershell
   python terminal_server.py --port 8000 --token TROQUE-ESSA-SENHA
   cloudflared tunnel --url http://127.0.0.1:8000
   # copie a URL https://*.trycloudflare.com e abra no navegador
   ```
   Quem abrir recebe pedido de token (é a senha acima). Túnel nomeado +
   domínio seu no Cloudflare dá URL fixa.

2. **VPS 24h (recomendado pra ficar no ar)** — Hetzner/Contabo/etc., Linux:
   ```bash
   git clone <seu-repo> mini-code && cd mini-code
   MINI_CODE_TOKEN='<token-forte>' python3 terminal_server.py --host 127.0.0.1 --port 8000 &
   # Caddyfile:  term.seudominio.com { reverse_proxy 127.0.0.1:8000 }   (HTTPS automático)
   ```
   DNS `A term.seudominio.com → IP da VPS`. Front na Vercel chama ele com
   `?server=https://term.seudominio.com` (ou o campo nas Configurações);
   o servidor já responde CORS (`MINI_CODE_CORS_ORIGIN` restringe a origem).

3. **PaaS com container (Railway/Render/Fly)** — este repo já traz
   `Dockerfile`, `Procfile` e `render.yaml` (a plataforma injeta `$PORT`);
   basta conectar o repo e definir o **segredo** `MINI_CODE_TOKEN`.
   Atenção: disco é efêmero — o workspace some no redeploy/restart, salvo
   montar disco persistente na `--root`.

   **Render (free) sem susto do cold start:** o serviço dorme após 15 min
   sem tráfego e leva ~1 min pra acordar. Dois mecanismos prontos:
   - No portfólio: inclua `portfolio/open-editor.js`, um link
     `<a data-open-editor data-backend-url="https://SEU.onrender.com" href="https://SEU.vercel.app/?server=https://SEU.onrender.com">`
     e `MiniCodeWake.init()`. O clique abre a aba e faz polling no
     `/api/ping` até o backend responder antes de navegar.
   - No editor: com `?server=` (ou o campo nas Configurações), o boot mostra
     “Iniciando o terminal…” e espera o Render acordar (com botão de
     continuar pro modo virtual), em vez de cair pro virtual na hora.
   Pra acordar *antes* do clique, um monitor de uptime (ex.: UptimeRobot,
   ping a cada 5–10 min em `/api/ping`) mantém o serviço quente — mas um
   serviço acordado 24h consome ~720–744 das 750 horas free do mês: só um
   serviço, e acompanha o uso no painel.

### Outras hospedagens estáticas

- Hospede a pasta `app/` (três arquivos, zero dependências, funciona offline
  depois do primeiro carregamento) em GitHub Pages/Netlify/seu próprio site e
  linke como "editor online de demonstração".
- O `REPORT.md` é a documentação técnica: arquitetura Electron real,
  ASAR, modelo de processos, manifestos de extensão — tudo com hashes e
  comandos para qualquer visitante conferir na instalação dele.

## Limites (declarados, não escondidos)

- Isto **não é** o VS Code da Microsoft, não usa o binário dele e não deve ser
  apresentado como tal. "Visual Studio Code" é marca da Microsoft; o editor
  aqui chama-se `mini-code` de propósito.
- Terminal real só com `terminal_server.py` rodando **na sua máquina**
  (bind padrão `127.0.0.1`, comandos restritos à pasta `--root`, host externo
  exige `--token`). Hospedado estático/site público, volta ao modo virtual —
  nunca exponha o servidor com terminal sem token.
- “Instalar extensão” é toggle local persistido (demonstração), não baixa do
  Marketplace.
- Sessão efêmera: cada abertura usa uma cópia isolada do workspace no servidor
  (apagada ao fechar a aba, ou pelo TTL). Arquivo só fica na máquina do
  visitante via **Salvar Como…** (download) ou pasta aberta do disco dele —
  nada do projeto é salvo no servidor de forma permanente.
- Números do relatório (versão, tamanhos, hashes, 96 extensões) valem para a
  build medida (1.147.0 / commit `8a14f0cc1b…`). Rode a ferramenta para
  regenerar na sua máquina.

## Estrutura

| Arquivo | O que é |
|---|---|
| `REPORT.md` | documentação técnica de arquitetura (Electron, ASAR, processos, extensões, incógnitas) |
| `tools/inventory.py` | inventário reproduzível da instalação do VS Code (Python stdlib, read-only) |
| `LICENSE` | licença MIT do código deste repositório |
| `evidence/inventory.json` | saída gerada da máquina do autor (versão/hashes/extensões medidos) |
| `terminal_server.py` | servidor local (stdlib): serve o app, workspace do disco e terminal real |
| `vercel.json` | deploy estático na Vercel (aponta `outputDirectory` para `app/`; sem terminal real) |
| `Dockerfile` · `Procfile` · `render.yaml` | rodar o `terminal_server.py` em Railway/Render/Fly/VPS com Docker |
| `portfolio/open-editor.js` | snippet pro portfólio: acorda o Render no clique e só abre o editor quando responde |
| `app/index.html` · `styles.css` · `app.js` | o editor web `mini-code` (recriação original) |
