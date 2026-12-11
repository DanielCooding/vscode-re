# mini-code — arquitetura e referência técnica

Documento de referência do **mini-code**, editor web open source (licença MIT)
inspirado no Visual Studio Code. Descreve a arquitetura observada na instalação
local do VS Code em Windows x64 (medida em 2026-12-10): cabeçalho PE,
`product.json`/`package.json`, cabeçalho ASAR, árvore de `out/` e manifestos de
extensão — levantamento read-only dos arquivos instalados, reproduzível com a
ferramenta `tools/inventory.py`. Nenhuma execução/injeção no binário e nenhuma
cópia de código da Microsoft: o `app/` é uma **recriação clean-room**, escrita
do zero a partir dos conceitos observados.

> **Aviso de marca/legal:** "Visual Studio Code" é marca/produto da Microsoft.
> O software é open source (licença MIT no repositório público; o build de
> produto declara `licenseName: Multiple, see https://code.visualstudio.com/license`
> no `product.json` medido). Este portfólio **não** redistribui o binário nem
> trechos do código-fonte; descreve comportamento e estrutura observáveis.

## 1. Identidade do alvo (medido)

| Fato | Valor medido | Fonte no disco |
|---|---|---|
| Produto / versão | Visual Studio Code **1.147.0**, `stable` | `resources/app/product.json` |
| Commit | `8a14f0cc1b08d531eb83255ea3764ae22aa932b5` | `product.json` (confere com a pasta `8a14f0cc1b\` da instalação) |
| Data do build | `2026-11-17T02:46:11Z` | `product.json` |
| `applicationName` / protocolo | `code` / `vscode://` | `product.json` (`urlProtocol`) |
| Pasta de dados do projeto | `.vscode` | `product.json` (`dataFolderName`) |
| `Code.exe` | 238.353.728 bytes, `InternalName: electron.exe` | propriedades do arquivo |
| SHA-256 de `Code.exe` | `EBE5BB2F4B9E0DF218919BE2B3617C52E71AAF10026250A8AB8AD191BF5F86E8` | `inventory.py --hash-exe` |
| Arquivo `version` na raiz da instalação versionada | conteúdo literal `43.8.9` | arquivo `version` (interpretado como versão do runtime Electron/Chromium empacotado — ver §6) |

Reproduza qualquer linha acima com:

```powershell
python tools/inventory.py --hash-exe --out evidence/inventory.json
```

## 2. Binário nativo (PE) — o que é o `Code.exe`

Medido com o parser em `tools/inventory.py` (stdlib, sem executar nada):

- Assinatura `MZ` + `PE\0\0`, `machine=0x8664` (**x64**), formato **PE32+**
  (`optional magic 0x20b`), **15 seções**.
- A primeira seção (`.text`) já declara ~186 MB de tamanho bruto — ou seja,
  **o executável é, ele próprio, um runtime Electron inteiro** (Chromium +
  Node.js linkados estaticamente), não um launcher fino. Os metadados de
  versão confirmam: `InternalName: electron.exe`.
- Conclusão estrutural: o "programa" que o usuário vê como VS Code é
  **duas camadas**: (1) esse runtime nativo Electron e (2) a aplicação
  JavaScript/TypeScript empacotada em `resources/app/` (próxima seção),
  carregada pelo runtime na inicialização (`package.json → "main": "./out/main.js"`).

## 3. A aplicação: Electron + ASAR + `out/`

```
Code.exe                        ← runtime Electron (Chromium + Node)
└─ <commit>/                    ← pasta nomeada pelo hash do commit (update atômico)
   ├─ resources/app/
   │  ├─ product.json           ← identidade do produto (131 chaves medidas)
   │  ├─ package.json           ← "main": "./out/main.js"
   │  ├─ node_modules.asar      ← 61.383.856 bytes; header ASAR válido
   │  │                          (size pickle=4 ⇒ formato ASAR padrão do Electron)
   │  ├─ extensions/            ← 96 extensões built-in em disco (ver §5)
   │  └─ out/                   ← código da aplicação compilado/minificado
   │     ├─ main.js             (101.106 bytes)      — bootstrap do processo principal
   │     ├─ mainImpl.js         (1.443.433 bytes)    — lógica do main
   │     ├─ bootstrap-fork.js   (124.123 bytes)      — fork de processos utilitários
   │     ├─ cli.js              (275.448 bytes)      — CLI (`code` no terminal)
   │     └─ vs/                 ← o workbench e as plataformas (árvore abaixo)
   └─ tools/                    ← inno_updater.exe, vcruntime140.dll (cadeia de update/runtime)
```

Árvore de `out/vs/` medida (nomes reais no disco):

```
vs/
├─ code/
│  ├─ electron-browser/workbench/     ← janela/workbench desktop
│  ├─ electron-utility/sharedProcess/ ← processo compartilhado (serviços)
│  └─ node/cliProcessMain.js          (792.337 bytes)
├─ editor/common/{languages,services}← núcleo do editor (Monaco)
├─ platform/                          ← files, terminal, accessibilitySignal,
│                                        agentHost, browserView, profiling…
└─ workbench/
   ├─ api/{node,worker}               ← API de extensões exposta ao host
   ├─ browser/parts/                  ← activity bar, sidebar, tabs, panel, status bar
   ├─ contrib/                        ← chat, debug, extensions, notebook, terminal,
   │                                    webview, welcome… (funcionalidades)
   └─ services/                       ← extensions, search, textMate…
```

Observação que importa: `workbench.desktop.main.js` (22.881.753 bytes) e
`sessions.desktop.main.js` (25.214.220 bytes) são bundles únicos gigantes —
o workbench inteiro da janela é **um único artefato JS** carregado num
renderer Chromium. Não há "um .exe por tela".

## 4. Modelo de processos (inferido da estrutura, §3)

Separar observação de inferência: os **nomes de pasta/arquivo acima foram
medidos**; o papel de cada processo abaixo é a inferência padrão desse layout
(Electron multi-processo), coerente com os entry points:

| Processo | Entry point medido | Papel (inferido) |
|---|---|---|
| Main | `out/main.js` → `mainImpl.js` | janela, ciclo de vida, update, IPC central |
| Shared process | `out/vs/code/electron-utility/sharedProcess/` via `bootstrap-fork.js` | serviços compartilhados entre janelas (arquivos, update, logs) |
| Renderer (workbench) | `workbench.desktop.main.js/.css` | UI: activity bar, sidebar, editor, painel, status bar |
| Extension host | `workbench/api/node` + `worker` | executa extensões; API (`vscode.*`) é servida daqui |
| PTY host | `platform/terminal/node` | pseudo-terminal dos terminais integrados |
| CLI | `out/cli.js`, `vs/code/node/cliProcessMain.js` | `code <pasta>`, instalação de extensões etc. |

Implicação de design (é o que a recriação em `app/` espelha em miniatura):
UI nunca toca disco/shell direto; tudo passa por serviços/IPC, e extensões
rodam isoladas do renderer.

## 5. Sistema de extensões (medido)

- **96** pastas em `resources/app/extensions/` (95 com `package.json` próprio
  + `node_modules`). Amostra medida:

| Extensão (pasta) | publisher.nome | `main` | `activationEvents` | `contributes` (amostra) |
|---|---|---|---|---|
| `git` | `vscode.git` v10.0.0 | `./dist/main` | `*`, `onFileSystem:git`… | commands, menus, keybindings, colors… |
| `css-language-features` | `vscode.css-language-features` | `./client/dist/node/cssClientMain` | `onLanguage:css/less/scss` | configuration, jsonValidation |
| `python` | `vscode.python` | — (só gramáticas) | — | languages, grammars |
| `theme-seti` | `vscode.vscode-theme-seti` | — | — | iconThemes |

- O contrato é declarativo: um `package.json` por extensão descreve
  `contributes` (o que ela injeta: linguagens, temas, comandos, menus…) e
  `activationEvents` (quando o host a carrega). Extensões puramente
  declarativas (temas/gramáticas) **não têm `main`** — prova de que o host
  interpreta o manifesto sem executar código delas.
- `product.json` embute a galeria (`extensionsGallery`: marketplace da
  Microsoft) e a lista `builtInExtensions` com `sha256` por item — ou seja,
  **integridade por extensão é verificável no manifesto do produto**, não só
  na assinatura do instalador.
- Categorias visíveis nas 96: linguagens (bat…yaml), LSPs
  (`typescript/css/html/json-language-features`), temas (`theme-*`),
  debug (`ms-vscode.js-debug`), autenticação GitHub/Microsoft, notebooks,
  `copilot`, terminal-suggest, simple-browser…

## 6. Incógnitas e limites desta análise (honesto)

- O arquivo `version` (`43.8.9`) foi lido literalmente; **não** afirmei ser a
  versão exata do Electron sem o `process.versions` do runtime — para fechar
  isso: rode o VS Code com `--version`/`--status` ou leia `process.versions`
  num renderer de devtools. Fica como pendência nomeada, não como fato.
- Não desassemblei o `Code.exe` além do cabeçalho PE/seções: o interesse
  público/educacional aqui é a arquitetura da aplicação, e o runtime é
  Chromium/Node upstream.
- Tamanhos/hashes valem **só para esta build** (1.147.0, commit acima).
  Builds novas mudam bundles e hashes — por isso a ferramenta anexa
  regenera tudo; rode-a na sua instalação antes de citar números.

## 7. O que foi recriado (clean-room) e pode ser usado pelo público

`app/` é uma recriação **original** dos conceitos do workbench — layout
(activity bar/sidebar/abade editor/status bar), abas com dirty-state,
árvore de arquivos, busca no workspace, paleta de comandos, terminal
*sandbox* em JS (não executa comandos do sistema), temas e persistência —
sem copiar código, assets ou o binário da Microsoft. Rode:

```powershell
python -m http.server 8000 -d app
# depois abra http://localhost:8000
```

Ou hospede a pasta `app/` em qualquer host estático (GitHub Pages, seu site).
