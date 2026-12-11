"use strict";
/* mini-code — recriação clean-room do VS Code para a web (vscode.dev/github.dev).
   Código original deste portfólio. Não é o VS Code da Microsoft nem usa o binário dele. */
const $ = (s) => document.querySelector(s);
const editor = $("#editor"), highlight = $("#highlight"), hlCode = $("#highlightCode"), gutter = $("#gutter");
const WELCOME = "__welcome__";

// ---------- workspace virtual (FS em memória + handles opcionais do disco) ----------
function demoFiles() {
  return {
    "README.md": { content: "# mini-code\n\nWorkspace de demonstração (recriação do VS Code para a web).\n\n- Ctrl+P: arquivos e comandos. Ctrl+`: terminal sandbox.\n- Ctrl+B: barra lateral. F5: executa o JavaScript ativo.\n- Abra uma pasta real pelo menu ☰ → Abrir Pasta…\n", handle: null, dirty: false },
    "src/main.js": { content: "// demo em JavaScript\nconst NAME = \"mini-code\";\n\nfunction greet(who) {\n  return `olá, ${who}! bem-vindo ao ${NAME}`;\n}\n\nconsole.log(greet(\"portfólio\"));\n", handle: null, dirty: false },
    "src/style.css": { content: "/* demo em CSS */\nbody { margin: 0; font-family: system-ui; }\n.card { border-radius: 8px; padding: 16px; }\n", handle: null, dirty: false },
    "index.html": { content: "<!doctype html>\n<html lang=\"pt-BR\">\n<head><title>página demo</title></head>\n<body>\n  <h1>Olá do workspace</h1>\n  <script src=\"src/main.js\"><" + "/script>\n</body>\n</html>\n", handle: null, dirty: false },
    "data.json": { content: "{\n  \"projeto\": \"vscode-re\",\n  \"editor\": \"mini-code\",\n  \"versoes\": [\"1.147.0\"]\n}\n", handle: null, dirty: false },
    "notes.py": { content: "# demo em Python\ndef soma(a, b):\n    return a + b\n\nprint(soma(2, 3))\n", handle: null, dirty: false },
  };
}
let files = demoFiles();
let openTabs = [];
let active = null;
let timeline = [];
let settings = { font: 14, tab: 2, theme: "dark", minimap: true, welcome: true, autoSave: false, installedExts: {} };
try { Object.assign(settings, JSON.parse(localStorage.getItem("mini-code-settings") || "{}")); } catch (e) { /* mantém defaults */ }
try {
  const urlToken = new URLSearchParams(location.search).get("token");
  if (urlToken) {
    settings.serverToken = urlToken;
    try { localStorage.setItem("mini-code-settings", JSON.stringify(settings)); } catch (e) { /* sem storage */ }
  }
} catch (e) { /* URL indisponível */ }
let emptyFolders = new Set();
let commits = [];
let cwd = "";
let backStack = [], fwdStack = [], navigating = false;
let selectedTree = null; /* {path, kind} — item focado/selecionado no Explorador (alvo do F2/Delete) */
let closedStack = [];

/* Sessão efêmera por design: o projeto NÃO persiste entre aberturas.
   Nada de workspace no localStorage — cada abertura começa do estado inicial
   (demo virtual ou cópia de sessão no servidor, apagada ao fechar a aba).
   Só preferências (tema/fonte/token/url do servidor) ficam no navegador. */
const WS_KEY = "mini-code-workspace-v1";
function persistWorkspace() { /* intencionalmente vazio: sessão efêmera */ }
let wsTimer = null;
function schedulePersist() { clearTimeout(wsTimer); wsTimer = setTimeout(persistWorkspace, 300); }
function loadStoredWorkspace() { return false; }
function resetWorkspace() {
  localStorage.removeItem(WS_KEY);
  location.reload();
}

/* ---------- ponte com o terminal_server.py (terminal real no PC do usuário) ---------- */
let serverMode = false;
let serverRootName = "";
function getSessionId() {
  try {
    let sid = sessionStorage.getItem("mini-code-sid");
    if (!sid || !/^[a-f0-9]{32}$/.test(sid)) {
      sid = window.crypto && crypto.randomUUID
        ? crypto.randomUUID().replace(/-/g, "")
        : Array.from(crypto.getRandomValues(new Uint8Array(16))).map((b) => b.toString(16).padStart(2, "0")).join("");
      sessionStorage.setItem("mini-code-sid", sid);
    }
    return sid;
  } catch (e) { return ""; }
}
const SESSION_ID = getSessionId();
function serverBase() {
  let fromParam = "";
  try {
    fromParam = new URLSearchParams(location.search).get("server") || "";
    if (fromParam) localStorage.setItem("mini-code-server-url", fromParam.replace(/\/$/, ""));
  } catch (e) { /* sem URL/localStorage */ }
  let stored = "";
  try { stored = localStorage.getItem("mini-code-server-url") || ""; } catch (e) { /* ignora */ }
  const b = fromParam || stored || (settings && settings.serverUrl) || "";
  if (b === "none") return "";
  if (b) return String(b).replace(/\/$/, "");
  // Front fora do backend (ex.: Vercel): usa o backend público deste projeto como padrão.
  // Override: ?server=https://outro-host ou ?server=none para desligar.
  try {
    if (/^https?:$/.test(location.protocol) && !["localhost", "127.0.0.1", ""].includes(location.hostname)) {
      return "https://vscode-re.onrender.com";
    }
  } catch (e) { /* ignora */ }
  return "";
}
function setTermModeUI() {
  const el = $("#sbTermMode");
  if (el) el.textContent = serverMode ? "terminal: servidor local" : "terminal: virtual";
}
async function serverFetch(path, opts) {
  const headers = { "Content-Type": "application/json" };
  if (settings.serverToken) headers["X-Mini-Code-Token"] = settings.serverToken;
  if (SESSION_ID) headers["X-Mini-Code-Session"] = SESSION_ID;
  const res = await fetch(serverBase() + path, { ...(opts || {}), headers: { ...headers, ...((opts && opts.headers) || {}) } });
  let data = null;
  try { data = await res.json(); } catch (e) { /* corpo não-JSON */ }
  if (!res.ok) throw new Error((data && data.error) || ("HTTP " + res.status));
  return data;
}
let wakeCancelled = false;
async function detectServer() {
  const tryPing = async (timeoutMs) => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs || 2000);
    try {
      const headers = {};
      if (settings.serverToken) headers["X-Mini-Code-Token"] = settings.serverToken;
      if (SESSION_ID) headers["X-Mini-Code-Session"] = SESSION_ID;
      const res = await fetch(serverBase() + "/api/ping", { headers, signal: ctrl.signal });
      if (res.status === 401) return "unauthorized";
      if (!res.ok) return { state: "not-server" };
      let data = null;
      try { data = await res.json(); } catch (e) { return { state: "not-server" }; }
      return data && data.mode === "server" ? { state: "ok", data } : { state: "not-server" };
    } catch (e) { return { state: "unreachable" }; } finally { clearTimeout(t); }
  };
  let tokenAsked = false;
  const askTokenRetry = async (r, timeoutMs) => {
    if (r !== "unauthorized") return r;
    if (tokenAsked) return r;
    tokenAsked = true;
    const tok = prompt("Este servidor do mini-code exige token (--token). Digite o token (ou cancele para usar o modo virtual):");
    if (!tok) return "cancelled";
    settings.serverToken = tok; persistSettings();
    return tryPing(timeoutMs);
  };
  const accept = (r) => {
    serverMode = true; serverRootName = (r.data && r.data.rootName) || "";
    setTermModeUI();
    const ov = $("#wakeOverlay"); if (ov) ov.classList.add("hidden");
    return true;
  };
  let r = await tryPing();
  r = await askTokenRetry(r);
  if (r && r.state === "ok") return accept(r);
  // Servidor configurado/dormindo (Render free): espera acordar em vez de cair pro virtual.
  // Host estático puro responde 404 rápido ("not-server") e NÃO entra na espera.
  const shouldWake = !wakeCancelled && r !== "cancelled" &&
    (serverBase() || (r && r.state === "unreachable" && /^https?:$/.test(location.protocol)));
  if (shouldWake) {
    const ov = $("#wakeOverlay"), txt = $("#wakeText");
    if (ov) ov.classList.remove("hidden");
    const started = Date.now(), deadline = started + 75000;
    while (Date.now() < deadline && !wakeCancelled) {
      await new Promise((res) => setTimeout(res, 3000));
      if (wakeCancelled) break;
      r = await tryPing(5000);
      r = await askTokenRetry(r, 5000);
      if (r === "cancelled") break;
      if (r && r.state === "ok") return accept(r);
      if (txt) txt.textContent = `Acordando o servidor… ${Math.round((Date.now() - started) / 1000)}s — no plano free pode levar ~1 min na primeira vez.`;
    }
    if (ov) ov.classList.add("hidden");
  }
  serverMode = false; setTermModeUI();
  return false;
}
function applyServerWorkspace(data) {
  const fresh = {};
  Object.entries(data.files || {}).forEach(([p, content]) => { fresh[p] = { content, handle: null, server: true, dirty: false }; });
  // Servidor é a fonte da verdade: descarta cópias virtuais antigas do localStorage.
  // Só ficam arquivos locais abertos nesta sessão pelo navegador (com handle do File System Access).
  Object.entries(files).forEach(([p, f]) => { if (!f.server && f.handle && !fresh[p]) fresh[p] = f; });
  files = fresh;
  emptyFolders = new Set(data.dirs || []);
  if (serverRootName) $("#wsName").textContent = serverRootName.toUpperCase();
}
async function loadServerWorkspace() {
  const data = await serverFetch("/api/workspace");
  applyServerWorkspace(data);
  const first = Object.keys(files).find((p) => files[p].server) || Object.keys(files)[0];
  openTabs = [WELCOME, ...(first ? [first] : [])];
  active = WELCOME;
  cwd = ""; updatePrompt();
  return true;
}
async function refreshServerWorkspacePreserve() {
  if (!serverMode) return;
  const prevActive = active, prevSel = [editor.selectionStart, editor.selectionEnd], prevScroll = editor.scrollTop;
  let data;
  try { data = await serverFetch("/api/workspace"); } catch (e) { return; }
  applyServerWorkspace(data);
  openTabs = openTabs.filter((t) => t === WELCOME || files[t]);
  if (prevActive && prevActive !== WELCOME && !files[prevActive]) {
    active = openTabs.length ? openTabs[openTabs.length - 1] : WELCOME;
    if (!openTabs.includes(WELCOME)) openTabs.unshift(WELCOME);
    loadActive(false);
    return;
  }
  renderTree(); renderTabs(); renderBreadcrumbs(); renderOutline(); renderSCM();
  if (isReal(active)) {
    editor.value = files[active].content;
    editor.scrollTop = prevScroll;
    setEditorRange(Math.min(prevSel[0], editor.value.length), Math.min(prevSel[1], editor.value.length));
    syncHighlight(); updateStatus();
  }
  refreshDirtyUI(); scheduleDiagnostics(); persistWorkspace();
}
async function apiWriteServer(path, content) {
  return serverFetch("/api/write", { method: "POST", body: JSON.stringify({ path, content }) });
}
window.addEventListener("pagehide", () => {
  if (!serverMode || !SESSION_ID) return;
  try {
    const headers = { "Content-Type": "application/json" };
    if (settings.serverToken) headers["X-Mini-Code-Token"] = settings.serverToken;
    headers["X-Mini-Code-Session"] = SESSION_ID;
    fetch(serverBase() + "/api/session/delete", {
      method: "POST", keepalive: true, headers,
      body: JSON.stringify({ sid: SESSION_ID, token: settings.serverToken || "" }),
    }).catch(() => {});
  } catch (e) { /* servidor limpa a sessão órfã pelo TTL */ }
});
function isServerPath(p) {
  p = normWsPath(p);
  return Object.entries(files).some(([fp, f]) => f.server && (fp === p || fp.startsWith(p + "/")));
}

function persistSettings() { localStorage.setItem("mini-code-settings", JSON.stringify(settings)); applySettings(); }
function isMobileLayout() { return matchMedia('(max-width: 720px)').matches; }
function editorFontSize() { return isMobileLayout() ? Math.max(16, settings.font) : settings.font; }
function applySettings() {
  document.body.classList.toggle("light", settings.theme === "light");
  const f = editorFontSize() + "px/1.5 Consolas, \"Courier New\", monospace";
  editor.style.font = f; editor.style.tabSize = settings.tab;
  highlight.style.font = f; gutter.style.font = f;
  $("#minimap").style.display = settings.minimap === false ? "none" : "";
  $("#sbTheme").textContent = settings.theme === "light" ? "Light Modern" : "Dark Modern";
  $("#sbIndent").textContent = "Espaços: " + settings.tab;
  $("#optFont").value = settings.font; $("#optTab").value = settings.tab;
  $("#optMinimap").checked = settings.minimap !== false;
  $("#optWelcome").checked = settings.welcome !== false;
  const w2 = $("#optWelcome2"); if (w2) w2.checked = settings.welcome !== false;
  const as = $("#optAutoSave"); if (as) as.checked = settings.autoSave === true;
  const su = $("#optServerUrl"); if (su && document.activeElement !== su) su.value = settings.serverUrl || "";
}
const isReal = (p) => !!p && p !== WELCOME && !!files[p];
function syncActiveToFile() { if (isReal(active)) files[active].content = editor.value; }

/* ---------- caminhos do workspace virtual ---------- */
function normWsPath(input) {
  const parts = [];
  for (const seg of String(input || "").split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop(); else parts.push(seg);
  }
  return parts.join("/");
}
function resolveWsPath(input) {
  const s = String(input || "").trim();
  if (!s) return cwd;
  if (s.startsWith("/")) return normWsPath(s.slice(1));
  return normWsPath((cwd ? cwd + "/" : "") + s);
}
function dirExists(p) {
  p = normWsPath(p);
  if (!p) return true;
  if (emptyFolders.has(p)) return true;
  const prefix = p + "/";
  return Object.keys(files).some((f) => f.startsWith(prefix)) || [...emptyFolders].some((f) => f.startsWith(prefix));
}
function parentOf(p) { const i = p.lastIndexOf("/"); return i < 0 ? "" : p.slice(0, i); }
function baseOf(p) { return p.split("/").pop(); }
function updatePrompt() { $("#termPrompt").textContent = cwd ? `mini-code:/${cwd}$` : "mini-code:~$"; }

/* ---------- diálogos: arquivo/pasta/renomear e confirmação ---------- */
let dlgCallback = null;
function showFileDialog(opts) {
  $("#fileDialogTitle").textContent = opts.title;
  $("#fileDialogLabel").textContent = opts.label || "Nome:";
  $("#fileDialogInput").value = opts.value || "";
  $("#fileDialogError").textContent = "";
  $("#fileDialogOk").textContent = opts.confirmLabel || "OK";
  $("#fileDialog").classList.remove("hidden");
  dlgCallback = opts.onSubmit;
  setTimeout(() => { $("#fileDialogInput").focus(); $("#fileDialogInput").select(); }, 0);
}
function closeFileDialog() { $("#fileDialog").classList.add("hidden"); dlgCallback = null; }
$("#fileDialogCancel").onclick = closeFileDialog;
$("#fileDialogOk").onclick = () => {
  if (!dlgCallback) return;
  const err = dlgCallback($("#fileDialogInput").value.trim());
  if (err) { $("#fileDialogError").textContent = err; return; }
  closeFileDialog();
};
$("#fileDialogInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") $("#fileDialogOk").click();
  if (e.key === "Escape") closeFileDialog();
});
let confirmCallback = null;
function showConfirm(title, text, onOk) {
  $("#confirmTitle").textContent = title;
  $("#confirmText").textContent = text;
  $("#confirmDialog").classList.remove("hidden");
  confirmCallback = onOk;
  setTimeout(() => $("#confirmCancel").focus(), 0);
}
$("#confirmCancel").onclick = () => { $("#confirmDialog").classList.add("hidden"); confirmCallback = null; };
$("#confirmOk").onclick = () => {
  $("#confirmDialog").classList.add("hidden");
  const cb = confirmCallback; confirmCallback = null;
  if (cb) cb();
};

/* ---------- operações de arquivo/pasta (árvore + terminal compartilham) ---------- */
function validateNewPath(raw, isFolder) {
  const p = normWsPath(raw);
  if (!p) return "Digite um nome/caminho (ex.: " + (isFolder ? "docs" : "src/main.js") + ").";
  if (/[\\:*?"<>|]/.test(raw)) return "Caracteres inválidos: \\ : * ? \" < > |";
  if (!isFolder && files[p]) return "Já existe um arquivo: " + p;
  if (isFolder && (emptyFolders.has(p) || dirExists(p))) return "Já existe a pasta: " + p;
  return null;
}
function createFileAt(p) {
  p = normWsPath(p);
  if (serverMode) {
    apiWriteServer(p, "").then(() => refreshServerWorkspacePreserve()).then(() => openFile(p))
      .catch((e) => termLine("erro ao criar no servidor: " + e.message));
    return;
  }
  if (!files[p]) files[p] = { content: "", handle: null, dirty: false };
  openFile(p);
}
function createFolderAt(p) {
  p = normWsPath(p);
  if (serverMode) {
    serverFetch("/api/mkdir", { method: "POST", body: JSON.stringify({ path: p }) })
      .then(() => { termLine("pasta criada no servidor: " + p); return refreshServerWorkspacePreserve(); })
      .catch((e) => termLine("erro ao criar pasta no servidor: " + e.message));
    return;
  }
  const parts = p.split("/");
  for (let i = 1; i <= parts.length; i++) emptyFolders.add(parts.slice(0, i).join("/"));
  renderTree(); schedulePersist();
  termLine("pasta criada: " + p);
}
function movePath(from, to) {
  from = normWsPath(from); to = normWsPath(to);
  if (!from || !to || from === to) return "caminho inválido";
  const isFile = !!files[from];
  if (isFile && files[to]) return "destino já existe: " + to;
  if (!isFile && !dirExists(from)) return "não encontrado: " + from;
  if (isFile) {
    files[to] = files[from]; delete files[from];
  } else {
    const pref = from + "/";
    Object.keys(files).filter((f) => f.startsWith(pref)).forEach((f) => { files[to + f.slice(from.length)] = files[f]; delete files[f]; });
    [...emptyFolders].filter((f) => f === from || f.startsWith(pref)).forEach((f) => { emptyFolders.delete(f); emptyFolders.add(to + f.slice(from.length)); });
  }
  openTabs = openTabs.map((t) => t === from ? to : (t.startsWith(from + "/") ? to + t.slice(from.length) : t));
  if (active === from || (active && active.startsWith(from + "/"))) active = to + (active ? active.slice(from.length) : "");
  if (cwd === from || cwd.startsWith(from + "/")) cwd = to + cwd.slice(from.length);
  return null;
}
function deletePath(p) {
  p = normWsPath(p);
  const pref = p + "/";
  const victims = Object.keys(files).filter((f) => f === p || f.startsWith(pref));
  victims.forEach((f) => delete files[f]);
  [...emptyFolders].filter((f) => f === p || f.startsWith(pref)).forEach((f) => emptyFolders.delete(f));
  openTabs = openTabs.filter((t) => t !== p && !t.startsWith(pref));
  if (active && (active === p || active.startsWith(pref))) active = openTabs[openTabs.length - 1] || (settings.welcome !== false ? WELCOME : null);
  if (!openTabs.length && active === WELCOME) openTabs = [WELCOME];
  if (cwd === p || cwd.startsWith(pref)) { cwd = parentOf(p); updatePrompt(); }
  loadActive(false); schedulePersist();
}
function promptNewFile() {
  let n = 1; while (files[`untitled-${n}.txt`]) n++;
  showFileDialog({
    title: "Novo Arquivo", label: "Nome do arquivo (pode incluir pasta, ex.: src/app.js):",
    value: `untitled-${n}.txt`, confirmLabel: "Criar",
    onSubmit: (v) => { const e = validateNewPath(v, false); if (e) return e; createFileAt(v); return null; },
  });
}
function promptNewFolder() {
  showFileDialog({
    title: "Nova Pasta", label: "Caminho da pasta (ex.: docs/exemplos):",
    value: "", confirmLabel: "Criar",
    onSubmit: (v) => { const e = validateNewPath(v, true); if (e) return e; createFolderAt(v); return null; },
  });
}
function promptRename(oldPath, isFolder) {
  showFileDialog({
    title: isFolder ? "Renomear Pasta" : "Renomear Arquivo", label: "Novo caminho no workspace:",
    value: oldPath, confirmLabel: "Renomear",
    onSubmit: (v) => {
      const to = normWsPath(v);
      if (!to) return "Digite o novo caminho.";
      if (/[\\:*?"<>|]/.test(v)) return "Caracteres inválidos.";
      if (to !== normWsPath(oldPath) && (files[to] || dirExists(to))) return "Já existe: " + to;
      if (serverMode && isServerPath(oldPath)) {
        serverFetch("/api/move", { method: "POST", body: JSON.stringify({ from: normWsPath(oldPath), to }) })
          .then(() => { termLine(`renomeado no servidor: ${oldPath} → ${to}`); return refreshServerWorkspacePreserve(); })
          .then(() => { if (files[to]) openFile(to); })
          .catch((e) => termLine("erro ao renomear no servidor: " + e.message));
        return null;
      }
      const err = movePath(oldPath, to);
      if (err) return err;
      termLine(`renomeado: ${oldPath} → ${to}`);
      loadActive(false); schedulePersist();
      return null;
    },
  });
}
function confirmDelete(oldPath, isFolder) {
  showConfirm(
    isFolder ? "Excluir Pasta" : "Excluir Arquivo",
    `Excluir ${isFolder ? "a pasta" : "o arquivo"} "${oldPath}"${isFolder ? " e todo o conteúdo dela" : ""}? Esta ação não pode ser desfeita.`,
    () => {
      if (serverMode && isServerPath(oldPath)) {
        serverFetch("/api/delete", { method: "POST", body: JSON.stringify({ path: normWsPath(oldPath) }) })
          .then(() => { termLine("excluído no servidor: " + oldPath); return refreshServerWorkspacePreserve(); })
          .catch((e) => termLine("erro ao excluir no servidor: " + e.message))
          .finally(() => showPanel());
        return;
      }
      deletePath(oldPath); termLine("excluído: " + oldPath); showPanel();
    }
  );
}
/* menu de contexto da árvore */
function showCtxMenu(x, y, items) {
  const menu = $("#ctxMenu");
  menu.innerHTML = items.map((it, i) => `<button data-i="${i}" class="${it.danger ? "danger" : ""}">${escHtml(it.label)}</button>`).join("");
  menu.classList.remove("hidden");
  menu.style.left = Math.min(x, innerWidth - 220) + "px";
  menu.style.top = Math.min(y, innerHeight - items.length * 36 - 20) + "px";
  menu.querySelectorAll("button").forEach((b) => b.onclick = () => { hideCtxMenu(); items[Number(b.dataset.i)].run(); });
}
function hideCtxMenu() { $("#ctxMenu").classList.add("hidden"); }
document.addEventListener("click", (e) => { if (!e.target.closest("#ctxMenu")) hideCtxMenu(); });

// ---------- linguagem / ícones / highlight por varredura ----------
function langOf(name) {
  const ext = (name.split(".").pop() || "").toLowerCase();
  return { js: "JavaScript", mjs: "JavaScript", ts: "TypeScript", py: "Python", html: "HTML", htm: "HTML",
           css: "CSS", json: "JSON", md: "Markdown", txt: "Texto" }[ext] || "Texto";
}
/* Local MIT-licensed Material file icons; attribution in icons/SOURCES.md. */
const FILE_ICONS = {
  js: "javascript", mjs: "javascript", cjs: "javascript",
  ts: "typescript", mts: "typescript", cts: "typescript", tsx: "react_ts", jsx: "react",
  html: "html", htm: "html", css: "css", scss: "css", sass: "css", less: "css",
  json: "json", jsonc: "json", md: "markdown", mdx: "markdown", py: "python", pyw: "python",
  png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image", ico: "image", avif: "image", svg: "svg",
  yml: "yaml", yaml: "yaml", sh: "console", bash: "console", ps1: "console", bat: "console", cmd: "console",
  java: "java", c: "c", h: "c", cpp: "cpp", hpp: "cpp", cs: "csharp", go: "go", rs: "rust",
  vue: "vue", svelte: "svelte", toml: "settings", ini: "settings", env: "settings", config: "settings",
};
function iconImageHTML(icon, className = "fic") {
  return `<span class="${className}" aria-hidden="true"><img src="icons/${icon}.svg" width="18" height="18" alt="" draggable="false"></span>`;
}
function fileIconHTML(path) {
  const name = path.replace(/\\/g, "/").split("/").pop().toLowerCase();
  const ext = (name.split(".").pop() || "").toLowerCase();
  let icon = FILE_ICONS[ext] || "document";
  if (/^readme(?:\.|$)/.test(name)) icon = "readme";
  else if (/^(package(?:-lock)?\.json|npm-shrinkwrap\.json|\.npmrc)$/.test(name)) icon = "npm";
  else if (/^(dockerfile|docker-compose|compose\.ya?ml)/.test(name)) icon = "docker";
  else if (/^\.git/.test(name)) icon = "git";
  else if (/^(\.env|tsconfig|jsconfig|vite\.config|eslint|\.eslintrc|prettier|\.prettier)/.test(name)) icon = "settings";
  return iconImageHTML(icon);
}
function folderIconHTML(path = "") {
  const name = path.split("/").pop().toLowerCase();
  const icon = ({src:"folder-src",public:"folder-public",config:"folder-config",node_modules:"folder-node",".github":"folder-github",test:"folder-test",tests:"folder-test","__tests__":"folder-test"})[name] || "folder-base";
  return iconImageHTML(icon);
}
function appIconHTML(size) {
  const s = size || 15;
  return `<svg viewBox="0 0 24 24" width="${s}" height="${s}"><path d="M5.5 3.5 12 12l-6.5 8.5" fill="none" stroke="#23a9f2" stroke-width="2.7" stroke-linecap="round" stroke-linejoin="round"/><path d="M18.5 3.5 12 12l6.5 8.5" fill="none" stroke="#007acc" stroke-width="2.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}
function extIconHTML(kind) {
  const icon = ({git:"git", py:"python", css:"css"})[kind] || "json";
  return `<img src="icons/${icon}.svg" width="24" height="24" alt="" aria-hidden="true" draggable="false">`;
}
function escHtml(s) { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

const JS_KW = new Set("const let var function return if else for while do switch case break continue new class extends import from export default async await typeof instanceof in of try catch finally throw this void delete yield static get set".split(" "));
const JS_CTL = new Set("if else for while do switch case break continue return try catch finally throw".split(" "));
const PY_KW = new Set("def class return if elif else for while import from as with lambda pass break continue raise try except finally yield global nonlocal assert del in is not and or".split(" "));
const PY_CTL = new Set("if elif else for while return break continue raise try except finally".split(" "));

function highlightCode(text, name, matchSet) {
  const lang = langOf(name).toLowerCase();
  const fam = lang === "javascript" || lang === "typescript" ? "js" : lang;
  let out = "", i = 0;
  const push = (txt, cls) => { out += cls ? `<span class="${cls}">${escHtml(txt)}</span>` : escHtml(txt); };
  while (i < text.length) {
    const rest = text.slice(i);
    // comentários
    if ((fam === "js" || fam === "css") && rest.startsWith("//")) { const e = rest.indexOf("\n"); const t = e < 0 ? rest : rest.slice(0, e); push(t, "tok-com"); i += t.length; continue; }
    if (rest.startsWith("/*")) { const e = rest.indexOf("*/"); const t = e < 0 ? rest : rest.slice(0, e + 2); push(t, "tok-com"); i += t.length; continue; }
    if (fam === "py" && rest[0] === "#") { const e = rest.indexOf("\n"); const t = e < 0 ? rest : rest.slice(0, e); push(t, "tok-com"); i += t.length; continue; }
    if (fam === "html" && rest.startsWith("<!--")) { const e = rest.indexOf("-->"); const t = e < 0 ? rest : rest.slice(0, e + 3); push(t, "tok-com"); i += t.length; continue; }
    // tags HTML
    if (fam === "html" && rest[0] === "<") {
      const m = rest.match(/^<\/?|^<|^[a-zA-Z][\w-]*|^[^<>\s]+|^\s+|^>/);
      if (rest.startsWith("</")) { push("</", "tok-tag"); i += 2; continue; }
      if (rest[0] === "<") { push("<", "tok-tag"); i++; continue; }
      if (rest[0] === ">") { push(">", "tok-tag"); i++; continue; }
      const nm = rest.match(/^[a-zA-Z][\w-]*/);
      if (nm && /^[ \t\r\n]*$/.test(out.slice(-2)) === false || nm) {
        // nome da tag logo após '<' ou '</'
        const prev = text[i - 1];
        push(nm[0], (prev === "<" || (prev === "/" )) ? "tok-tag" : "tok-prop"); i += nm[0].length; continue;
      }
      push(rest[0]); i++; continue;
    }
    // strings
    const q = rest[0];
    if (q === '"' || q === "'" || (q === "`" && fam === "js")) {
      let j = 1;
      while (j < rest.length) {
        if (rest[j] === "\\") { j += 2; continue; }
        if (rest[j] === q) { j++; break; }
        if (q !== "`" && rest[j] === "\n") break;
        j++;
      }
      const str = rest.slice(0, j);
      let cls = "tok-str";
      if (fam === "json" && q === '"') { let k = j; while (k < rest.length && rest[k] === " ") k++; if (rest[k] === ":") cls = "tok-key"; }
      push(str, cls); i += j; continue;
    }
    // número
    const num = rest.match(/^\d[\d_]*(\.\d+)?([eE][+-]?\d+)?/);
    if (num && !/[A-Za-z0-9_$]/.test(text[i - 1] || "")) { push(num[0], "tok-num"); i += num[0].length; continue; }
    // título Markdown no início da linha
    if (fam === "md" && (i === 0 || text[i - 1] === "\n") && q === "#") {
      const e = rest.indexOf("\n"); const t = e < 0 ? rest : rest.slice(0, e); push(t, "tok-kw"); i += t.length; continue;
    }
    // classe CSS (.nome)
    if (fam === "css" && q === "." && /[A-Za-z_-]/.test(rest[1] || "")) {
      const m = rest.match(/^\.([A-Za-z_-][\w-]*)/); push(".", null); push(m[1], "tok-type"); i += m[0].length; continue;
    }
    // identificador
    const id = rest.match(/^[A-Za-z_$][\w$]*/);
    if (id) {
      const word = id[0];
      let k = i + word.length; while (k < text.length && text[k] === " ") k++;
      const next = text[k] || "", prevCh = text[i - 1] || "";
      let cls = null;
      if (fam === "js") {
        if (JS_KW.has(word)) cls = JS_CTL.has(word) ? "tok-ctl" : "tok-kw";
        else if (next === "(") cls = "tok-fn";
        else if (prevCh === ".") cls = "tok-var";
        else if (/^[A-Z]/.test(word)) cls = "tok-type";
        else if (/^[A-Z0-9_]+$/.test(word)) cls = "tok-type";
      } else if (fam === "py") {
        if (PY_KW.has(word)) cls = PY_CTL.has(word) ? "tok-ctl" : "tok-kw";
        else if (word === "True" || word === "False" || word === "None") cls = "tok-type";
        else if (next === "(") cls = "tok-fn";
        else if (prevCh === ".") cls = "tok-var";
      } else if (fam === "css") {
        if (next === ":") cls = "tok-prop";
        else if (word === "media" || word === "import" || word === "font-face") cls = "tok-kw";
      }
      push(word, cls); i += word.length; continue;
    }
    if (matchSet && matchSet.has(i)) push(q, "tok-match"); else push(q);
    i++;
  }
  return out + "\n";
}
function findBracketPair(text, idx) {
  const pairs = { "(": ")", "[": "]", "{": "}", ")": "(", "]": "[", "}": "{" };
  const ch = text[idx];
  if (!pairs[ch]) return null;
  const isOpen = "([{".includes(ch);
  const open = isOpen ? ch : pairs[ch], close = isOpen ? pairs[ch] : ch;
  let depth = 0, inStr = null, inLine = false, inBlock = false;
  if (isOpen) {
    for (let i = idx; i < text.length; i++) {
      const c = text[i], nx = text[i + 1] || "";
      if (inLine) { if (c === "\n") inLine = false; continue; }
      if (inBlock) { if (c === "*" && nx === "/") { inBlock = false; i++; } continue; }
      if(inStr && inStr.length===3){if(text.slice(i,i+3)===inStr){inStr=null;i+=2;}continue;}
    if(isPy && (c===String.fromCharCode(34)||c===String.fromCharCode(39)) && text.slice(i,i+3)===c.repeat(3)){inStr=c.repeat(3);i+=2;continue;}
    if (inStr) { if (c === "\\") i++; else if (c === inStr) inStr = null; continue; }
      if (c === "/" && nx === "/") { inLine = true; continue; }
      if (c === "/" && nx === "*") { inBlock = true; continue; }
      if (c === '"' || c === "'" || c === "`") { inStr = c; continue; }
      if (c === open) depth++;
      else if (c === close) { depth--; if (depth === 0) return new Set([idx, i]); }
    }
  } else {
    for (let i = idx; i >= 0; i--) {
      const c = text[i];
      if (c === close) depth++;
      else if (c === open) { depth--; if (depth === 0) return new Set([idx, i]); }
    }
  }
  return new Set([idx]);
}
function bracketMatchAtCaret(text) {
  const pos = editor.selectionStart;
  for (const cand of [pos - 1, pos]) {
    if (cand >= 0 && "()[]{}".includes(text[cand] || "")) return findBracketPair(text, cand);
  }
  return null;
}

// ---------- chrome do editor: gutter, linha atual, status, breadcrumbs, minimapa ----------
function currentLnCol() {
  const before = editor.value.slice(0, editor.selectionStart);
  return { ln: before.split("\n").length, col: before.length - before.lastIndexOf("\n") };
}
function renderGutter(activeLn) {
  const n = editor.value.split("\n").length;
  let html = "";
  const issues=lastDiagnostics.filter(d=>d.path===active);
  for(let i=1;i<=n;i++){
    const issue=issues.find(d=>d.line===i);
    html+=`<span class="gl${i===activeLn?" active":""}"${issue?` data-severity="${issue.sev}" data-issue-line="${i}" title="${escHtml(issue.msg).replace(/"/g,'&quot;')}">`:'>'}${i}</span>`;
  }
  gutter.innerHTML = html;
  gutter.scrollTop = editor.scrollTop;
}
function positionCurrentLine() {
  const cl = $("#currentLine");
  if (!isReal(active)) { cl.style.display = "none"; return; }
  const lh = editorFontSize() * 1.5;
  const { ln } = currentLnCol();
  cl.style.display = "";
  cl.style.height = lh + "px";
  cl.style.top = (6 + (ln - 1) * lh - editor.scrollTop) + "px";
}
let mmTimer = null;
function minimapSegments(line) {
  const lang = langOf(active || "").toLowerCase();
  const segs = [];
  let i = 0;
  const push = (text, color) => { if (text) segs.push({ text, color }); };
  while (i < line.length) {
    const rest = line.slice(i);
    if (rest.startsWith("//") || rest.startsWith("/*") || (lang === "python" && rest[0] === "#")) { push(rest, "#6a9955"); break; }
    const ch = rest[0];
    if (ch === '"' || ch === "'" || ch === "`") {
      let j = 1;
      while (j < rest.length) { if (rest[j] === "\\") { j += 2; continue; } if (rest[j] === ch) { j++; break; } j++; }
      push(rest.slice(0, j), "#ce9178"); i += j; continue;
    }
    if (/\s/.test(ch)) {
      let j = 0; while (j < rest.length && /\s/.test(rest[j])) j++;
      push(rest.slice(0, j), "transparent"); i += j; continue;
    }
    const num = rest.match(/^\d[\d_]*(\.\d+)?/);
    if (num) { push(num[0], "#b5cea8"); i += num[0].length; continue; }
    const id = rest.match(/^[A-Za-z_$][\w$]*/);
    if (id) {
      const w = id[0];
      const kw = lang === "python"
        ? (PY_KW.has(w) ? "#569cd6" : /^[A-Z]/.test(w) ? "#4ec9b0" : "#8a8f98")
        : (JS_KW.has(w) ? "#569cd6" : /^[A-Z]/.test(w) ? "#4ec9b0" : "#8a8f98");
      push(w, kw); i += w.length; continue;
    }
    push(ch, "#6e7681"); i++;
  }
  return segs;
}
function renderMinimap() {
  const mm = $("#minimap");
  if (settings.minimap === false || !isReal(active)) { mm.style.display = "none"; return; }
  mm.style.display = "";
  const lines = editor.value.split("\n");
  const layout=currentMinimapLayout();
  const step=Math.max(1,Math.ceil(lines.length/layout.sampleCount));
  const sampled=[];
  for(let i=0;i<lines.length;i+=step)sampled.push(lines[i]);
  let maxChars = 20;
  sampled.forEach((l) => { maxChars = Math.max(maxChars, l.replace(/\t/g, " ".repeat(settings.tab)).length); });
  maxChars=Math.min(160,maxChars);
  const pitch=layout.height/Math.max(1,sampled.length);
  const barH = Math.max(1, pitch * 0.62);
  const gap = Math.max(0, pitch - barH);
  let html = "";
  sampled.forEach((line) => {
    if (!line.trim()) { html += `<div class="mm-line" style="height:${barH}px;margin-bottom:${gap}px"></div>`; return; }
    const segs = minimapSegments(line.slice(0,160))
      .map((s) => `<span class="mm-seg" style="width:${(s.text.length / maxChars * 100).toFixed(2)}%;background:${s.color}"></span>`)
      .join("");
    html += `<div class="mm-line" style="height:${barH}px;margin-bottom:${gap}px">${segs}</div>`;
  });
  $("#minimapInner").innerHTML = html;
  $("#minimapInner").style.top=layout.top+"px";
  $("#minimapInner").style.height=layout.height+"px";
  renderMinimapIssues();
  positionMinimapView();
}
function currentMinimapLayout(){
  const lines=editor.value.split("\n").length;
  const maxScroll=Math.max(0,editor.scrollHeight-editor.clientHeight);
  return MiniCodeEditorUtils.minimapLayout(lines,$("#minimap").clientHeight||300,editor.clientHeight/(editorFontSize()*1.5),maxScroll?editor.scrollTop/maxScroll:0);
}
function positionMinimapView(){
  const mm=$("#minimap"),view=$("#minimapView");if(mm.style.display==="none")return;
  const layout=currentMinimapLayout();
  view.style.height=layout.thumbHeight+"px";view.style.top=layout.thumbTop+"px";
  mm.setAttribute("aria-valuemax",String(layout.lineCount));mm.setAttribute("aria-valuenow",String(currentLnCol().ln));
  mm.setAttribute("aria-valuetext",`Linha ${currentLnCol().ln} de ${layout.lineCount}`);
}
function renderMinimapIssues(){
  const layout=currentMinimapLayout(),summary=MiniCodeEditorUtils.diagnosticSummary(lastDiagnostics,active);
  $("#minimapIssues").innerHTML=summary.issues.map(d=>`<button type="button" class="mm-issue" data-line="${d.line}" data-col="${d.col}" data-severity="${d.sev}" style="top:${layout.top+(d.line-1)/layout.lineCount*layout.height}px" aria-label="${d.sev==='error'?'Erro':'Aviso'} na linha ${d.line}" title="${escHtml(d.msg).replace(/"/g,'&quot;')}"></button>`).join('');
}
function showCodeProblems(){
  $("#panel").classList.remove("hidden");switchPanelTab("problems");refreshDiagnostics();
}
function renderCodeHealth(){
  const {errors,warnings}=MiniCodeEditorUtils.diagnosticSummary(lastDiagnostics,active);
  const button=$("#codeHealth"),label=$("#codeHealthLabel");
  button.hidden=!isReal(active);button.dataset.severity=errors?'error':warnings?'warn':'ok';
  label.textContent=errors?`${errors} erro${errors===1?'':'s'}`:warnings?`${warnings} aviso${warnings===1?'':'s'}`:'Sem alertas';
  button.title='Verificação de sintaxe: abrir problemas';
  renderGutter(currentLnCol().ln);renderMinimapIssues();
}
$("#codeHealth").onclick=showCodeProblems;
$("#sbErrors").onclick=showCodeProblems;
$("#sbErrors").setAttribute('role','button');$("#sbErrors").tabIndex=0;
$("#sbErrors").addEventListener('keydown',event=>{if(['Enter',' '].includes(event.key)){event.preventDefault();showCodeProblems();}});
gutter.addEventListener('click',event=>{const item=event.target.closest('[data-issue-line]');if(item){showCodeProblems();gotoLine(Number(item.dataset.issueLine));}});
function scheduleMinimap() { clearTimeout(mmTimer); mmTimer = setTimeout(renderMinimap, 140); }
function syncHighlight() {
  if (!isReal(active)) return;
  hlCode.innerHTML = highlightCode(editor.value, active, bracketMatchAtCaret(editor.value));
  highlight.scrollTop = editor.scrollTop; highlight.scrollLeft = editor.scrollLeft;
  const { ln } = currentLnCol();
  renderGutter(ln); positionCurrentLine(); scheduleMinimap();
}
function dirtyCount() { syncActiveToFile(); return Object.values(files).filter((f) => f.dirty).length; }
function refreshDirtyUI() {
  const n = dirtyCount();
  const sbT = $("#sbBranchText"); if (sbT) sbT.textContent = n ? "main*" : "main";
  const badge = $("#scmBadge");
  badge.textContent = n; badge.classList.toggle("hidden", n === 0);
}
function updateStatus() {
  if (!isReal(active)) { $("#sbPos").textContent = "Ln 1, Col 1"; $("#sbLang").textContent = "Texto"; return; }
  const { ln, col } = currentLnCol();
  $("#sbPos").textContent = `Ln ${ln}, Col ${col}`;
  $("#sbLang").textContent = langOf(active);
  renderGutter(ln); positionCurrentLine();
}
function renderBreadcrumbs() {
  const bc = $("#breadcrumbs");
  if (!isReal(active)) { bc.innerHTML = ""; bc.classList.add("hidden"); return; }
  bc.classList.remove("hidden");
  const parts = active.split("/");
  bc.innerHTML = parts.map((p, idx) =>
    `<span class="crumb" data-part="${idx}">${idx === parts.length - 1 ? fileIconHTML(p) : ""}<span>${escHtml(p)}</span></span>` +
    (idx < parts.length - 1 ? '<span class="sep">›</span>' : "")).join("");
  bc.querySelectorAll(".crumb").forEach((c) => c.onclick = () => {
    const idx = Number(c.dataset.part);
    editor.scrollTop = 0; syncHighlight();
    if (idx === parts.length - 1) editor.focus();
  });
}

// ---------- árvore / abas / editores abertos / outline ----------
function renderTree() {
  const root = $("#fileTree"); root.innerHTML = "";
  const folders = new Map();
  const ciSort = (arr) => arr.sort((a, b) => String(a).toLowerCase().localeCompare(String(b).toLowerCase()));
  const ensureFolder = (parts) => {
    let cur = folders;
    parts.forEach((seg) => { if (!cur.has(seg)) cur.set(seg, new Map()); cur = cur.get(seg); });
    return cur;
  };
  ciSort(Object.keys(files)).forEach((path) => {
    const parts = path.split("/");
    const cur = ensureFolder(parts.slice(0, -1));
    if (!cur.has("__files__")) cur.set("__files__", []);
    cur.get("__files__").push(path);
  });
  [...emptyFolders].forEach((f) => { const cur = ensureFolder(f.split("/")); if (!cur.has("__files__")) cur.set("__files__", []); });
  const draw = (map, prefix, depth) => {
    [...map.entries()].filter(([k]) => k !== "__files__")
      .sort((a, b) => a[0].toLowerCase().localeCompare(b[0].toLowerCase()))
      .forEach(([dir, sub]) => {
        const full = prefix ? prefix + "/" + dir : dir;
        const el = document.createElement("div");
        el.className = "tree-item ctx-folder";
        el.tabIndex = 0;
        el.dataset.kind = "folder"; el.dataset.path = full; el.dataset.depth = depth;
        el.style.paddingLeft = (6 + depth * 13) + "px";
        el.innerHTML = `<span class="chev-s">⌄</span>${folderIconHTML(full)}<span>${escHtml(dir)}</span>`;
        el.onclick = () => {
          selectedTree = { path: full, kind: "folder" };
          const chev = el.querySelector(".chev-s");
          const collapsed = el.nextElementSibling && el.nextElementSibling.classList.contains("hidden");
          chev.textContent = collapsed ? "⌄" : "›";
          let n = el.nextElementSibling;
          while (n && Number(n.dataset.depth || 0) > depth) { n.classList.toggle("hidden", !collapsed); n = n.nextElementSibling; }
        };
        root.appendChild(el); draw(sub, full, depth + 1);
      });
    (map.get("__files__") || []).forEach((path) => {
      const el = document.createElement("div");
      el.className = "tree-item" + (path === active ? " selected" : "");
      el.tabIndex = 0;
      el.dataset.kind = "file"; el.dataset.path = path; el.dataset.depth = depth;
      el.style.paddingLeft = (6 + depth * 13 + 16) + "px";
      el.innerHTML = `${fileIconHTML(path)}<span>${escHtml(path.split("/").pop())}</span>` +
        (files[path].dirty ? '<span class="badge">●</span>' : "") +
        (files[path].handle ? '<span class="badge">disco</span>' : "");
      el.onclick = () => { selectedTree = { path, kind: "file" }; openFile(path); };
      root.appendChild(el);
    });
  };
  draw(folders, "", 0);
}
$("#fileTree").addEventListener("contextmenu", (e) => {
  const el = e.target.closest(".tree-item");
  if (!el) return;
  e.preventDefault();
  const path = el.dataset.path, isFolder = el.dataset.kind === "folder";
  selectedTree = { path, kind: el.dataset.kind };
  const items = [];
  if (!isFolder) items.push({ label: "Abrir", run: () => openFile(path) });
  else items.push({ label: "Novo Arquivo nesta pasta", run: () => showFileDialog({
    title: "Novo Arquivo", label: "Nome (pasta atual: " + path + "):", value: "", confirmLabel: "Criar",
    onSubmit: (v) => { const full = path + "/" + v; const err = validateNewPath(full, false); if (err) return err; createFileAt(full); return null; } }) });
  items.push({ label: "Renomear…", run: () => promptRename(path, isFolder) });
  items.push({ label: isFolder ? "Excluir Pasta" : "Excluir", danger: true, run: () => confirmDelete(path, isFolder) });
  showCtxMenu(e.clientX, e.clientY, items);
});
$("#fileTree").addEventListener("keydown", (e) => {
  const el = e.target.closest(".tree-item");
  if (!el) return;
  const items = [...document.querySelectorAll("#fileTree .tree-item")].filter((n) => !n.classList.contains("hidden"));
  const idx = items.indexOf(el);
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault(); e.stopPropagation();
    const nx = items[idx + (e.key === "ArrowDown" ? 1 : -1)];
    if (nx) { nx.focus(); selectedTree = { path: nx.dataset.path, kind: nx.dataset.kind }; }
  } else if (e.key === "Enter" || e.key === " ") {
    e.preventDefault(); e.stopPropagation();
    el.click(); el.focus();
  } else if (e.key === "F2") {
    e.preventDefault(); e.stopPropagation();
    promptRename(el.dataset.path, el.dataset.kind === "folder");
  } else if (e.key === "Delete" || e.key === "Backspace") {
    e.preventDefault(); e.stopPropagation();
    confirmDelete(el.dataset.path, el.dataset.kind === "folder");
  }
});
function renderOpenEditors() {
  const box = $("#openEditors"); box.innerHTML = "";
  openTabs.forEach((path) => {
    const isW = path === WELCOME;
    const name = isW ? "Bem-vindo" : path.split("/").pop();
    const dir = isW ? "" : path.includes("/") ? path.split("/").slice(0, -1).join("/") : "";
    const el = document.createElement("div");
    el.className = "open-ed-item" + (path === active ? " active" : "");
    el.innerHTML = `${isW ? `<span class="fic">${appIconHTML(14)}</span>` : fileIconHTML(path)}<span>${escHtml(name)}</span>` +
      (dir ? `<span class="oe-path">${escHtml(dir)}</span>` : "") +
      (!isW && files[path] && files[path].dirty ? '<span class="badge" style="margin-left:auto;color:#e8b93e;font-size:10px">●</span>' : "");
    el.onclick = () => { if (isW) openWelcome(); else openFile(path); };
    box.appendChild(el);
  });
}
function extractSymbols(text, path) {
  const lang = langOf(path || "").toLowerCase();
  const out = [];
  text.split("\n").forEach((line, i) => {
    let m;
    if (lang === "markdown" && (m = line.match(/^(#{1,6})\s+(.+)/))) out.push({ name: m[2].trim().slice(0, 48), kind: "h", ln: i + 1 });
    else if ((m = line.match(/^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/))) out.push({ name: m[1], kind: "f", ln: i + 1 });
    else if ((m = line.match(/^\s*class\s+([A-Za-z_$][\w$]*)/))) out.push({ name: m[1], kind: "c", ln: i + 1 });
    else if ((m = line.match(/^\s*def\s+([A-Za-z_$][\w$]*)/))) out.push({ name: m[1], kind: "f", ln: i + 1 });
    else if ((m = line.match(/^\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/))) out.push({ name: m[1], kind: "v", ln: i + 1 });
  });
  return out.slice(0, 60);
}
function renderOutline() {
  const box = $("#outlineList");
  if (!isReal(active)) { box.innerHTML = '<p class="hint">Nenhum arquivo ativo.</p>'; return; }
  syncActiveToFile();
  const syms = extractSymbols(files[active].content, active);
  if (!syms.length) { box.innerHTML = '<p class="hint">Nenhum símbolo encontrado.</p>'; return; }
  box.innerHTML = syms.map((s) =>
    `<div class="outline-item" data-ln="${s.ln}"><span class="sym sym-${s.kind}">${s.kind === "h" ? "#" : s.kind.toUpperCase()}</span><span>${escHtml(s.name)}</span><small>${s.ln}</small></div>`).join("");
  box.querySelectorAll(".outline-item").forEach((el) => el.onclick = () => gotoLine(Number(el.dataset.ln)));
}
function renderTimeline() {
  const box = $("#timelineList");
  if (!timeline.length) { box.innerHTML = '<p class="hint">Sem eventos ainda.</p>'; return; }
  box.innerHTML = timeline.slice(-8).reverse().map((t) =>
    `<div class="outline-item"><span class="sym sym-v">›</span><span>${escHtml(t)}</span></div>`).join("");
}
function renderTabs() {
  const bar = $("#tabs"); bar.innerHTML = "";
  openTabs.forEach((path) => {
    const isW = path === WELCOME;
    const t = document.createElement("button");
    t.className = "tab" + (path === active ? " active" : "") + (isW ? " welcome-tab" : "");
    t.setAttribute("role", "tab");
    t.innerHTML = `${isW ? `<span class="fic">${appIconHTML(14)}</span>` : fileIconHTML(path)}<span>${escHtml(isW ? "Bem-vindo" : path.split("/").pop())}</span>` +
      (!isW && files[path] && files[path].dirty ? '<span class="dirty-dot">●</span>' : "") +
      `<span class="tab-close" title="Fechar">✕</span>`;
    t.onclick = (e) => {
      if (e.target.classList.contains("tab-close")) {
        e.stopPropagation();
        syncActiveToFile();
        if (!isW) closedStack.push(path);
        openTabs = openTabs.filter((p) => p !== path);
        if (active === path) active = openTabs[openTabs.length - 1] || null;
        loadActive();
      } else if (isW) openWelcome(); else openFile(path);
    };
    bar.appendChild(t);
  });
  renderOpenEditors();
}
function updateNavButtons() {
  const b = $("#navBack"), f = $("#navFwd");
  if (b) b.disabled = !backStack.length;
  if (f) f.disabled = !fwdStack.length;
}
function pushNav(prev, next) {
  if (navigating || !prev || prev === next) return;
  backStack.push(prev); if (backStack.length > 80) backStack.shift();
  fwdStack = [];
}
function loadActive(focus = true) {
  const isW = active === WELCOME;
  $("#welcomePage").classList.toggle("hidden", !isW);
  $("#editorWrap").classList.toggle("hidden", !isReal(active));
  $("#emptyState").classList.toggle("hidden", !(active === null));
  editor.value = isReal(active) ? files[active].content : "";
  editor.disabled = !isReal(active);
  editor.scrollTop = 0; editor.scrollLeft = 0;
  renderTree(); renderTabs(); renderBreadcrumbs(); renderOutline(); renderTimeline(); renderSCM();
  if (isReal(active)) { syncHighlight(); updateStatus(); if (focus) editor.focus(); }
  else if (isW) { const b = document.querySelector("[data-welcome='newFile']"); if (b && focus) b.focus(); }
  refreshDirtyUI(); updateNavButtons(); scheduleDiagnostics(); schedulePersist();
}
function openWelcome() {
  if (active === WELCOME) { loadActive(); return; }
  syncActiveToFile(); pushNav(active, WELCOME);
  if (!openTabs.includes(WELCOME)) openTabs.unshift(WELCOME);
  active = WELCOME; loadActive();
}
function openFile(path) {
  if (!files[path]) return;
  if (active !== path) { syncActiveToFile(); pushNav(active, path); }
  if (!openTabs.includes(path)) openTabs.push(path);
  active = path;
  timeline.push("abriu " + path.split("/").pop());
  loadActive(!isMobileLayout());
  closeMobileSidebar();
}
function goNav(dir) {
  const from = dir < 0 ? backStack.pop() : fwdStack.pop();
  if (!from) { updateNavButtons(); return; }
  syncActiveToFile();
  if (active && active !== from) (dir < 0 ? fwdStack : backStack).push(active);
  navigating = true;
  if (from === WELCOME) { if (!openTabs.includes(WELCOME)) openTabs.unshift(WELCOME); active = WELCOME; }
  else if (files[from]) { if (!openTabs.includes(from)) openTabs.push(from); active = from; }
  else { navigating = false; updateNavButtons(); return; }
  loadActive();
  navigating = false; updateNavButtons();
}
$("#navBack").onclick = () => goNav(-1);
$("#navFwd").onclick = () => goNav(1);
function downloadText(name, text) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  a.download = name.split("/").pop(); a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
async function saveOne(path) {
  if (!files[path]) return;
  const f = files[path];
  if (f.handle && typeof f.handle.createWritable === "function") {
    const w = await f.handle.createWritable(); await w.write(f.content); await w.close();
    termLine("gravado no disco: " + path);
  } else if (serverMode && f.server) {
    await apiWriteServer(path, f.content);
    termLine("gravado no servidor: " + path);
  } else if (f.handle instanceof File) { downloadText(path, f.content); termLine("download do arquivo salvo: " + path); }
  else termLine("salvo no workspace: " + path);
  f.dirty = false;
}
async function saveActive() {
  if (!isReal(active)) { termLine("nada para salvar na página Bem-vindo."); showPanel(); return; }
  syncActiveToFile();
  await saveOne(active).catch((e) => termLine("erro ao salvar: " + e.message));
  persistWorkspace();
  renderTree(); renderTabs(); renderSCM(); refreshDirtyUI();
}
async function saveAll() {
  syncActiveToFile();
  for (const p of Object.keys(files)) if (files[p].dirty) await saveOne(p).catch(() => {});
  persistWorkspace();
  renderTree(); renderTabs(); renderSCM(); refreshDirtyUI();
  termLine("tudo salvo.");
}
function saveAsDownload() {
  if (!isReal(active)) { termLine("abra um arquivo para baixar."); showPanel(); return; }
  syncActiveToFile();
  downloadText(active, files[active].content);
  termLine("download: " + active); showPanel();
}
function newUntitled() { promptNewFile(); }
function gotoLine(n, col, focus = true) {
  if (!isReal(active) || !Number.isFinite(n)) return;
  const lines = editor.value.split("\n");
  n = Math.max(1, Math.min(lines.length, n));
  let pos = 0; for (let i = 0; i < n - 1; i++) pos += lines[i].length + 1;
  if (col) pos += Math.max(0, Math.min(lines[n - 1].length, col - 1));
  if (focus) editor.focus(); editor.setSelectionRange(pos, pos);
  editor.scrollTop = Math.max(0, (n - 1) * editorFontSize() * 1.5 - 80);
  syncHighlight(); updateStatus();
}
function promptGoToLine() {
  if (!isReal(active)) { termLine("abra um arquivo para ir à linha."); showPanel(); return; }
  const cur = currentLnCol().ln;
  showFileDialog({
    title: "Ir para a Linha/Coluna", label: "Linha (ou linha:coluna, ex.: 12:5):",
    value: String(cur), confirmLabel: "Ir",
    onSubmit: (v) => {
      const m = v.match(/^(\d+)(?::(\d+))?$/);
      if (!m) return "Formato inválido — use 12 ou 12:5.";
      gotoLine(Number(m[1]), m[2] ? Number(m[2]) : undefined);
      return null;
    },
  });
}
/* ---------- F2 (símbolo/arquivo), F12, referências, ciclo de editores ---------- */
function wordAtCaret() {
  const s = editor.selectionStart, en = editor.selectionEnd;
  const sel = editor.value.slice(s, en);
  if (sel && /^[\w$-]+$/.test(sel)) return { word: sel, start: s, end: en };
  const before = editor.value.slice(0, s).match(/[\w$-]+$/);
  const after = editor.value.slice(s).match(/^[\w$-]+/);
  const word = (before ? before[0] : "") + (after ? after[0] : "");
  if (!word) return null;
  const start = s - (before ? before[0].length : 0);
  return { word, start, end: start + word.length };
}
function escRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
function renameAtF2() {
  const inTree = document.activeElement && document.activeElement.closest && document.activeElement.closest("#fileTree");
  const treeEl = inTree && document.activeElement.closest(".tree-item");
  if (treeEl) { promptRename(treeEl.dataset.path, treeEl.dataset.kind === "folder"); return; }
  if (selectedTree && (!isReal(active) || document.activeElement !== editor)) {
    promptRename(selectedTree.path, selectedTree.kind === "folder"); return;
  }
  if (isReal(active)) {
    const w = wordAtCaret();
    if (w) {
      showFileDialog({
        title: "Renomear Símbolo", label: `Novo nome para "${w.word}" (todas as ocorrências neste arquivo):`,
        value: w.word, confirmLabel: "Renomear",
        onSubmit: (v) => {
          if (!/^[A-Za-z_$][\w$]*$/.test(v)) return "Nome inválido — use um identificador (ex.: meuNome).";
          if (v === w.word) return null;
          const re = new RegExp("\\b" + escRegExp(w.word) + "\\b", "g");
          const count = (editor.value.match(re) || []).length;
          editor.value = editor.value.replace(re, v);
          editor.dispatchEvent(new Event("input"));
          const first = editor.value.indexOf(v);
          if (first >= 0) setEditorRange(first, first + v.length);
          editor.focus();
          termLine(`símbolo renomeado: ${w.word} → ${v} (${count} ocorrência(s) em ${active})`);
          showPanel();
          return null;
        },
      });
      return;
    }
    promptRename(active, false);
    return;
  }
  if (selectedTree) promptRename(selectedTree.path, selectedTree.kind === "folder");
}
function findDefinition(word) {
  const patterns = [
    new RegExp("^\\s*(?:export\\s+)?(?:async\\s+)?function\\s+" + escRegExp(word) + "\\b"),
    new RegExp("^\\s*(?:export\\s+)?class\\s+" + escRegExp(word) + "\\b"),
    new RegExp("^\\s*(?:const|let|var)\\s+" + escRegExp(word) + "\\b"),
    new RegExp("^\\s*def\\s+" + escRegExp(word) + "\\b"),
    new RegExp("^\\s*" + escRegExp(word) + "\\s*=\\s*(?:async\\s*)?(?:function|\\()"),
  ];
  const order = [active, ...Object.keys(files).filter((p) => p !== active)];
  for (const p of order) {
    if (!files[p]) continue;
    const lines = files[p].content.split("\n");
    for (let i = 0; i < lines.length; i++) if (patterns.some((re) => re.test(lines[i]))) return { path: p, line: i + 1 };
  }
  return null;
}
function goToDefinition() {
  if (!isReal(active)) return;
  const w = wordAtCaret();
  if (!w) return;
  const def = findDefinition(w.word);
  if (!def) { termLine(`definição não encontrada para "${w.word}"`); showPanel(); return; }
  openFile(def.path); gotoLine(def.line);
  const lines = editor.value.split("\n");
  const idx = lines[def.line - 1].indexOf(w.word);
  if (idx >= 0) {
    let pos = 0; for (let i = 0; i < def.line - 1; i++) pos += lines[i].length + 1;
    setEditorRange(pos + idx, pos + idx + w.word.length);
  }
  updateStatus();
}
function findReferences() {
  if (!isReal(active)) return;
  const w = wordAtCaret();
  if (!w) return;
  syncActiveToFile();
  switchView("search");
  const inp = $("#searchInput");
  inp.value = w.word; inp.dispatchEvent(new Event("input"));
  const n = $("#searchResults").children.length;
  termLine(`referências a "${w.word}": ${n} ocorrência(s) no workspace`);
  showPanel();
}
function cycleTabs(dir) {
  if (openTabs.length < 2) return;
  const i = openTabs.indexOf(active);
  const next = openTabs[(i + dir + openTabs.length) % openTabs.length];
  if (next === WELCOME) openWelcome(); else openFile(next);
}
function closeActiveTab() {
  if (!active) return;
  const path = active;
  if (path !== WELCOME) closedStack.push(path);
  syncActiveToFile();
  openTabs = openTabs.filter((t) => t !== path);
  active = openTabs[openTabs.length - 1] || (settings.welcome !== false && !openTabs.includes(WELCOME) ? (() => { openTabs = [WELCOME]; return WELCOME; })() : null);
  loadActive(false);
}
function reopenClosedTab() {
  while (closedStack.length) {
    const p = closedStack.pop();
    if (files[p]) { openFile(p); termLine("reaberto: " + p); showPanel(); return; }
  }
  termLine("nenhum editor fechado para reabrir."); showPanel();
}
function promptGoToSymbol(workspaceWide) {
  if (!workspaceWide && !isReal(active)) { termLine("abra um arquivo para ir ao símbolo."); showPanel(); return; }
  const collect = (path, content) => extractSymbols(content, path).map((s) => ({ ...s, path }));
  let syms = [];
  if (workspaceWide) Object.entries(files).forEach(([p, f]) => syms.push(...collect(p, f.content)));
  else { syncActiveToFile(); syms = collect(active, files[active].content); }
  if (!syms.length) { termLine("nenhum símbolo encontrado."); showPanel(); return; }
  showFileDialog({
    title: workspaceWide ? "Ir para o Símbolo no Workspace" : "Ir para o Símbolo no Arquivo",
    label: "Digite parte do nome do símbolo:", value: "", confirmLabel: "Ir",
    onSubmit: (v) => {
      const q = v.toLowerCase();
      const hit = syms.find((s) => s.name.toLowerCase().includes(q));
      if (!hit) return "Símbolo não encontrado: " + v;
      openFile(hit.path); gotoLine(hit.line);
      return null;
    },
  });
}
/* ---------- operações de linha (Alt+↑↓, Shift+Alt+↑↓, Ctrl+Shift+K, Ctrl+Enter, Ctrl+/) ---------- */
function lineIndexAt(pos) { return editor.value.slice(0, pos).split("\n").length - 1; }
function charOffsetOf(lineIdx, col) {
  const lines = editor.value.split("\n"); let p = 0;
  for (let i = 0; i < lineIdx; i++) p += lines[i].length + 1;
  return p + Math.min(col || 0, lines[lineIdx] ? lines[lineIdx].length : 0);
}
function applyLines(newLines, caretLine, caretCol) {
  editor.value = newLines.join("\n");
  const pos = charOffsetOf(Math.max(0, Math.min(caretLine, newLines.length - 1)), caretCol || 0);
  setEditorRange(pos, pos);
  editor.dispatchEvent(new Event("input"));
}
function selectedLineRange() {
  const a = lineIndexAt(editor.selectionStart);
  const b = lineIndexAt(Math.max(editor.selectionStart, editor.selectionEnd - 1));
  return [a, b];
}
function moveLines(dir) {
  const lines = editor.value.split("\n");
  const [a, b] = selectedLineRange();
  if (dir < 0 && a === 0) return;
  if (dir > 0 && b === lines.length - 1) return;
  const block = lines.splice(a, b - a + 1);
  lines.splice(a + dir, 0, ...block);
  const col = editor.selectionStart - charOffsetOf(a, 0);
  applyLines(lines, a + dir, col);
}
function copyLines(dir) {
  const lines = editor.value.split("\n");
  const [a, b] = selectedLineRange();
  const block = lines.slice(a, b - a + 1);
  const at = dir < 0 ? a : b + 1;
  lines.splice(at, 0, ...block);
  const col = editor.selectionStart - charOffsetOf(a, 0);
  applyLines(lines, (dir < 0 ? a : b + 1), col + (dir > 0 ? 0 : 0));
  if (dir > 0) { const p = charOffsetOf(b + 1, col); setEditorRange(p, p); }
}
function deleteLines() {
  const lines = editor.value.split("\n");
  const [a, b] = selectedLineRange();
  lines.splice(a, b - a + 1, "");
  applyLines(lines, Math.min(a, lines.length - 1), 0);
}
function insertLine(above) {
  const lines = editor.value.split("\n");
  const ln = lineIndexAt(editor.selectionStart);
  const indent = (lines[ln].match(/^[ \t]*/) || [""])[0];
  lines.splice(above ? ln : ln + 1, 0, indent);
  applyLines(lines, above ? ln : ln + 1, indent.length);
}
function toggleLineComment() {
  if (!isReal(active)) return;
  const lang = langOf(active).toLowerCase();
  const lines = editor.value.split("\n");
  const [a, b] = selectedLineRange();
  const col = editor.selectionStart - charOffsetOf(a, 0);
  const pair = lang === "css" ? ["/*", "*/"] : lang === "html" ? ["<!--", "-->"] : null;
  const token = pair ? pair[0] : lang === "python" ? "#" : lang === "html" ? "<!--" : "//";
  const stripOf = (l) => {
    const m = l.match(/^([ \t]*)/); const ind = m[1]; const rest = l.slice(ind.length);
    if (pair) return rest.startsWith(pair[0]) && rest.trimEnd().endsWith(pair[1])
      ? ind + rest.slice(pair[0].length).replace(/\s*$/, "").replace(new RegExp("\\s*" + escRegExp(pair[1]) + "$"), "") : null;
    return rest.startsWith(token) ? ind + rest.slice(token.length).replace(/^ /, "") : null;
  };
  let all = true;
  for (let i = a; i <= b; i++) { if (lines[i].trim() && stripOf(lines[i]) === null) { all = false; break; } }
  for (let i = a; i <= b; i++) {
    if (!lines[i].trim()) continue;
    if (all) lines[i] = stripOf(lines[i]);
    else {
      const m = lines[i].match(/^([ \t]*)(.*)$/);
      lines[i] = pair ? `${m[1]}${pair[0]} ${m[2].trim()} ${pair[1]}` : `${m[1]}${token} ${m[2]}`;
    }
  }
  applyLines(lines, a, col);
}
/* ---------- sugestões (Ctrl+Espaço) ---------- */
let suggestItems = [], suggestIdx = 0, suggestPrefix = "", suggestStart = 0;
const SNIPPETS = ["console.log()", "function", "const", "let", "return", "if", "for", "import", "export", "class", "async", "await"];
function computeSuggestions() {
  const pos = editor.selectionStart;
  const before = editor.value.slice(0, pos);
  const m = before.match(/[\w$-]*$/);
  suggestPrefix = m ? m[0] : "";
  suggestStart = pos - suggestPrefix.length;
  const freq = new Map();
  const bump = (w) => { if (w.length >= 2) freq.set(w, (freq.get(w) || 0) + 1); };
  Object.values(files).forEach((f) => { (f.content.match(/[A-Za-z_$][\w$]*/g) || []).forEach(bump); });
  SNIPPETS.forEach((s) => bump(s.replace(/[^A-Za-z_$].*$/, "")));
  const p = suggestPrefix.toLowerCase();
  suggestItems = [...freq.entries()]
    .filter(([w]) => w.toLowerCase().startsWith(p) && w !== suggestPrefix)
    .sort((x, y) => y[1] - x[1] || x[0].length - y[0].length)
    .slice(0, 8).map(([w]) => w);
  suggestIdx = 0;
}
function renderSuggest() {
  const box = $("#suggestBox");
  if (!suggestItems.length) { box.classList.add("hidden"); return; }
  box.innerHTML = suggestItems.map((w, i) =>
    `<div class="sg-item${i === suggestIdx ? " sel" : ""}" data-i="${i}"><span>${escHtml(w)}</span><small>${i === suggestIdx ? "" : ""}</small></div>`).join("");
  const lh = editorFontSize() * 1.5;
  const { ln, col } = currentLnCol();
  const charW = editorFontSize() * 0.55;
  let x = 12 + (col - 1) * charW - editor.scrollLeft;
  let y = 6 + ln * lh - editor.scrollTop;
  const stack = $("#codeStack");
  x = Math.max(0, Math.min(x, stack.clientWidth - 230));
  y = Math.min(y, stack.clientHeight - 30);
  box.style.left = x + "px"; box.style.top = y + "px";
  box.classList.remove("hidden");
  box.querySelectorAll(".sg-item").forEach((el) => el.onmousedown = (e) => { e.preventDefault(); acceptSuggestion(Number(el.dataset.i)); });
}
function openSuggest() {
  if (!isReal(active)) return;
  computeSuggestions(); renderSuggest();
  if (!suggestItems.length) termLine("nenhuma sugestão para o prefixo atual."); 
}
function closeSuggest() { $("#suggestBox").classList.add("hidden"); suggestItems = []; }
function acceptSuggestion(i) {
  const w = suggestItems[i !== undefined ? i : suggestIdx];
  if (!w) return;
  const pos = editor.selectionStart;
  replaceEditorRange(suggestStart, pos, w, suggestStart + w.length);
  closeSuggest(); editor.focus();
}
function handleSuggestKey(e) {
  if ($("#suggestBox").classList.contains("hidden")) return false;
  if (e.key === "ArrowDown") { e.preventDefault(); suggestIdx = Math.min(suggestItems.length - 1, suggestIdx + 1); renderSuggest(); return true; }
  if (e.key === "ArrowUp") { e.preventDefault(); suggestIdx = Math.max(0, suggestIdx - 1); renderSuggest(); return true; }
  if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); acceptSuggestion(); return true; }
  if (e.key === "Escape") { e.preventDefault(); closeSuggest(); return true; }
  return false;
}

// ---------- sidebar: views, recolher seções, busca, SCM ----------
const VIEWS = ["explorer", "search", "scm", "rundebug", "extensions"];
document.querySelectorAll("#activity button[data-view]").forEach((b) => { b.onclick = () => switchView(b.dataset.view); });
function switchView(v) {
  document.querySelectorAll("#activity button[data-view]").forEach((b) => b.classList.toggle("active", b.dataset.view === v));
  VIEWS.forEach((x) => $("#view-" + x).classList.toggle("hidden", x !== v));
  $("#sidebar").classList.remove("hidden");
  if (isMobileLayout()) setMobileSidebar(true);
  if (v === "scm") renderSCM();
}
document.querySelectorAll("[data-collapse]").forEach((btn) => {
  btn.addEventListener("click", (e) => {
    if (e.target.closest(".head-actions")) return;
    const target = document.getElementById(btn.dataset.collapse);
    const chev = btn.querySelector(".chev");
    const nowHidden = target.classList.toggle("collapsed");
    if (chev) chev.textContent = nowHidden ? "›" : "⌄";
  });
});
$("#searchInput").addEventListener("input", () => {
  const q = $("#searchInput").value.trim().toLowerCase();
  const box = $("#searchResults"); box.innerHTML = "";
  if (!q) return;
  syncActiveToFile();
  Object.entries(files).forEach(([path, f]) => {
    f.content.split("\n").forEach((line, i) => {
      if (line.toLowerCase().includes(q)) {
        const d = document.createElement("div");
        d.innerHTML = `<span>${escHtml(path)}:${i + 1}</span><small>${escHtml(line.trim().slice(0, 90))}</small>`;
        d.onclick = () => { openFile(path); gotoLine(i + 1); };
        box.appendChild(d);
      }
    });
  });
  if (!box.children.length) box.innerHTML = '<p class="hint">Nenhum resultado.</p>';
});
$("#replaceAllBtn").onclick = () => {
  const q = $("#searchInput").value, r = $("#replaceSearchInput").value;
  if (!q) { termLine("substituição: digite o texto no campo Pesquisar."); showPanel(); return; }
  syncActiveToFile();
  let total = 0;
  Object.values(files).forEach((f) => {
    const hay = f.content.toLowerCase(), needle = q.toLowerCase();
    let out = "", last = 0, i = hay.indexOf(needle), n = 0;
    while (i >= 0) { out += f.content.slice(last, i) + r; last = i + q.length; n++; i = hay.indexOf(needle, last); }
    if (n) { out += f.content.slice(last); f.content = out; f.dirty = true; total += n; }
  });
  if (isReal(active)) editor.value = files[active].content;
  termLine(`Substituir Tudo: ${total} ocorrência(s) em todo o workspace.`);
  showPanel(); renderTree(); renderTabs(); renderSCM(); schedulePersist(); scheduleDiagnostics();
  if (isReal(active)) { syncHighlight(); updateStatus(); }
  $("#searchInput").dispatchEvent(new Event("input"));
};
function renderSCM() {
  const box = $("#scmList"); if (!box) return;
  syncActiveToFile();
  const dirty = Object.keys(files).filter((p) => files[p].dirty);
  box.innerHTML = dirty.length
    ? dirty.map((p) => `<div class="scm-item" data-path="${escHtml(p)}">${fileIconHTML(p)}<span>${escHtml(p)}</span><span class="st">M</span></div>`).join("")
    : '<p class="hint">Nenhuma alteração.</p>';
  box.querySelectorAll(".scm-item").forEach((el) => el.onclick = () => openFile(el.dataset.path));
  refreshDirtyUI(); renderCommits();
}
$("#commitBtn").onclick = () => doCommit();
$("#commitMsg").addEventListener("keydown", (e) => { if (e.ctrlKey && e.key === "Enter") doCommit(); });
function renderCommits() {
  const box = $("#commitList"); if (!box) return;
  box.innerHTML = commits.length
    ? commits.slice().reverse().slice(0, 12).map((c) =>
        `<div class="commit-item">${escHtml(c.msg)}<small>${escHtml(c.hash)} · ${escHtml(c.time)} · ${c.files} arquivo(s)</small></div>`).join("")
    : '<p class="hint">Nenhum commit ainda.</p>';
}
function doCommit() {
  syncActiveToFile();
  const dirty = Object.keys(files).filter((p) => files[p].dirty);
  const msg = $("#commitMsg").value.trim() || "atualização";
  if (!dirty.length) { termLine("nada para confirmar (commit)."); showPanel(); return; }
  dirty.forEach((p) => { files[p].dirty = false; });
  $("#commitMsg").value = "";
  const hash = Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, "0");
  const now = new Date();
  const time = now.toLocaleDateString("pt-BR") + " " + now.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  commits.push({ hash, msg, time, files: dirty.length });
  timeline.push("commit " + hash + ": " + msg);
  termLine(`[main ${hash}] ${msg} — ${dirty.length} arquivo(s) (commit local simulado)`);
  showPanel(); renderTree(); renderTabs(); renderSCM(); renderCommits(); renderTimeline(); persistWorkspace();
}

// ---------- extensões (demonstração) ----------
const demoExts = [
  ["Git", "vscode", "Controle do código-fonte built-in", "git", false],
  ["Python", "vscode", "Gramáticas e linguagem", "py", false],
  ["CSS Language Features", "vscode", "Suporte de linguagem para CSS/HTML/JSON", "css", true],
  ["Prettier", "prettier", "Formatador de código", "prettier", false],
];
function renderExts() {
  const q = ($("#extSearch").value || "").toLowerCase();
  $("#extList").innerHTML = demoExts
    .map((e, idx) => ({ e, idx }))
    .filter(({ e }) => !q || (e[0] + e[2]).toLowerCase().includes(q))
    .map(({ e, idx }) => `<div class="ext-card"><span class="ext-ic">${extIconHTML(e[3])}</span>
      <span class="ext-body"><b>${escHtml(e[0])}</b><span class="ext-meta">${escHtml(e[1])} · ${escHtml(e[2])}</span></span>
      <button data-ext="${idx}" class="${e[4] ? "installed" : ""}">${e[4] ? "Instalado" : "Instalar"}</button></div>`).join("");
  document.querySelectorAll("#extList [data-ext]").forEach((b) => b.onclick = () => {
    const e = demoExts[Number(b.dataset.ext)]; e[4] = !e[4]; renderExts();
    settings.installedExts = settings.installedExts || {};
    settings.installedExts[e[0]] = e[4]; persistSettings();
    termLine(`${e[0]}: ${e[4] ? "instalada (demonstração)" : "desinstalada (demonstração)"}`); showPanel();
  });
}
$("#extSearch").addEventListener("input", renderExts);

// ---------- abrir pasta / arquivos do disco ----------
async function openFolderPicker() {
  if (!window.showDirectoryPicker) { termLine("este navegador não expõe showDirectoryPicker — use o menu ☰ → Abrir Arquivo… ou o workspace-demo."); showPanel(); return; }
  try {
    const dir = await window.showDirectoryPicker();
    const loaded = {}; let count = 0;
    const walk = async (handle, prefix) => {
      for await (const entry of handle.values()) {
        if (count > 300) return;
        const path = prefix ? prefix + "/" + entry.name : entry.name;
        if (entry.kind === "file" && /\.(txt|md|js|ts|py|html|css|json|java|c|cpp|cc|go|rs|sh|yml|yaml|toml)$/i.test(entry.name)) {
          loaded[path] = { content: await (await entry.getFile()).text(), handle: entry, dirty: false }; count++;
        } else if (entry.kind === "directory" && !entry.name.startsWith(".") && entry.name !== "node_modules") await walk(entry, path);
      }
    };
    await walk(dir, "");
    if (Object.keys(loaded).length) {
      files = loaded; openTabs = [WELCOME, Object.keys(files)[0]]; active = WELCOME;
      emptyFolders = new Set(); commits = []; cwd = ""; backStack = []; fwdStack = [];
      $("#wsName").textContent = dir.name.toUpperCase();
      timeline = ["abriu a pasta " + dir.name];
      updatePrompt();
      loadActive(false); termLine(`pasta aberta: ${dir.name} (${count} arquivo(s) de texto)`);
    } else termLine("nenhum arquivo de texto reconhecido nessa pasta.");
  } catch (e) { if (e.name !== "AbortError") termLine("erro ao abrir pasta: " + e.message); }
  showPanel();
}
document.querySelector("#openFolderBtn").addEventListener("click", (e) => { e.stopPropagation(); openFolderPicker(); });
document.querySelector("#newFileBtn").addEventListener("click", (e) => { e.stopPropagation(); newUntitled(); });
document.querySelector("#newFolderBtn").addEventListener("click", (e) => { e.stopPropagation(); promptNewFolder(); });
$("#fileInput").addEventListener("change", async (e) => {
  let first = null;
  for (const f of e.target.files) {
    let name = f.name; let k = 2;
    while (files[name]) name = f.name.replace(/(\.[^.]+)$/, ` (${k++})$1`);
    files[name] = { content: await f.text(), handle: f, dirty: false };
    if (!first) first = name;
  }
  e.target.value = "";
  if (first) { openFile(first); termLine("arquivo(s) carregado(s) do disco: " + first); }
  showPanel();
});

// ---------- editor: eventos ----------
let outlineTimer = null;
let autoSaveTimer = null;
editor.addEventListener("input", () => {
  if (!isReal(active)) return;
  files[active].content = editor.value; files[active].dirty = true;
  syncHighlight(); updateStatus(); renderTabs(); refreshDirtyUI();
  schedulePersist(); scheduleDiagnostics();
  if (settings.autoSave) {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = setTimeout(() => {
      if (isReal(active)) { files[active].dirty = false; persistWorkspace(); renderTabs(); renderSCM(); refreshDirtyUI(); }
    }, 600);
  }
  clearTimeout(outlineTimer); outlineTimer = setTimeout(() => { renderOutline(); renderSCM(); }, 250);
});
editor.addEventListener("scroll", () => {
  highlight.scrollTop = editor.scrollTop; highlight.scrollLeft = editor.scrollLeft;
  gutter.scrollTop = editor.scrollTop; positionCurrentLine(); positionMinimapView();
});
editor.addEventListener("click", updateStatus);
editor.addEventListener("keyup", updateStatus);
const PAIRS = { "(": ")", "[": "]", "{": "}", '"': '"', "'": "'", "`": "`" };
const CLOSE_FOR = { ")": "(", "]": "[", "}": "{" };
function setEditorRange(start, end) { editor.selectionStart = start; editor.selectionEnd = end; }
function replaceEditorRange(start, end, text, caretAfter) {
  editor.value = editor.value.slice(0, start) + text + editor.value.slice(end);
  setEditorRange(caretAfter !== undefined ? caretAfter : start + text.length, caretAfter !== undefined ? caretAfter : start + text.length);
  editor.dispatchEvent(new Event("input"));
}
editor.addEventListener("keydown", (e) => {
  const s = editor.selectionStart, en = editor.selectionEnd;
  const tabStr = " ".repeat(settings.tab);
  if (handleSuggestKey(e)) return;
  closeSuggest();
  if ((e.ctrlKey || e.metaKey) && e.key === " ") { e.preventDefault(); openSuggest(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key === "Tab") return; // ciclo de editores (handler global)
  if (e.ctrlKey && e.key === "Home") { e.preventDefault(); gotoLine(1); setEditorRange(0, 0); return; }
  if (e.ctrlKey && e.key === "End") { e.preventDefault(); const ls = editor.value.split("\n"); gotoLine(ls.length); setEditorRange(editor.value.length, editor.value.length); return; }
  if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "k") { e.preventDefault(); deleteLines(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "l") {
    e.preventDefault();
    const ln = lineIndexAt(s); const lines = editor.value.split("\n");
    const start = charOffsetOf(ln, 0), end = start + lines[ln].length;
    if (s === start && en === end && end < editor.value.length) setEditorRange(start, end + 1);
    else setEditorRange(start, end);
    updateStatus(); return;
  }
  if ((e.ctrlKey || e.metaKey) && (e.key === "/" || e.code === "Slash")) { e.preventDefault(); toggleLineComment(); return; }
  if (e.ctrlKey && e.key === "Enter") { e.preventDefault(); insertLine(e.shiftKey); return; }
  if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
    e.preventDefault();
    const dir = e.key === "ArrowDown" ? 1 : -1;
    if (e.shiftKey) copyLines(dir); else moveLines(dir);
    return;
  }
  // Ctrl+D: selecionar a próxima ocorrência da palavra/seleção
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") {
    e.preventDefault();
    let word = editor.value.slice(s, en);
    if (!word) {
      const m = editor.value.slice(0, s).match(/[\w$-]+$/), m2 = editor.value.slice(s).match(/^[\w$-]+/);
      word = ((m ? m[0] : "") + (m2 ? m2[0] : ""));
      if (!word) return;
      const start0 = s - (m ? m[0].length : 0);
      setEditorRange(start0, start0 + word.length);
    }
    const from = editor.selectionEnd;
    let idx = editor.value.indexOf(word, from);
    if (idx < 0) idx = editor.value.indexOf(word, 0);
    if (idx >= 0 && idx !== editor.selectionStart) setEditorRange(idx, idx + word.length);
    updateStatus(); return;
  }
  if (e.key === "Tab") {
    e.preventDefault();
    if (s !== en && editor.value.slice(s, en).includes("\n")) {
      // indenta/dedenta as linhas da seleção
      const lineStart = editor.value.lastIndexOf("\n", s - 1) + 1;
      const upto = editor.value.slice(lineStart, en);
      const lines = upto.split("\n");
      let delta = 0;
      const out = lines.map((l, i) => {
        if (i === lines.length - 1 && l === "") return l;
        if (e.shiftKey) { const cut = Math.min(settings.tab, (l.match(/^ */) || [""])[0].length); delta -= cut; return l.slice(cut); }
        delta += tabStr.length; return tabStr + l;
      }).join("\n");
      editor.value = editor.value.slice(0, lineStart) + out + editor.value.slice(en);
      setEditorRange(s + (e.shiftKey ? Math.min(delta, 0) : delta), en + delta);
      editor.dispatchEvent(new Event("input"));
    } else if (e.shiftKey) {
      const lineStart = editor.value.lastIndexOf("\n", s - 1) + 1;
      const line = editor.value.slice(lineStart);
      const cut = Math.min(settings.tab, (line.match(/^ */) || [""])[0].length);
      if (cut) replaceEditorRange(lineStart, lineStart + cut, "", Math.max(lineStart, s - cut));
    } else {
      replaceEditorRange(s, en, tabStr, s + tabStr.length);
    }
    return;
  }
  if (e.key === "Enter") {
    if (s !== en) return; // deixa o padrão com seleção
    e.preventDefault();
    const lineStart = editor.value.lastIndexOf("\n", s - 1) + 1;
    const line = editor.value.slice(lineStart, s);
    const indent = (line.match(/^[ \t]*/) || [""])[0];
    const before = line.trimEnd(), afterCh = editor.value[s] || "";
    const opens = /[{[(]$/.test(before), closes = /^[)\]}]/.test(afterCh);
    if (opens && closes) {
      const text = "\n" + indent + tabStr + "\n" + indent;
      replaceEditorRange(s, en, text, s + 1 + indent.length + tabStr.length);
    } else {
      const extra = opens ? tabStr : "";
      replaceEditorRange(s, en, "\n" + indent + extra, s + 1 + indent.length + extra.length);
    }
    return;
  }
  if (e.key === "Backspace" && s === en) {
    const prev = editor.value[s - 1] || "", next = editor.value[s] || "";
    if (PAIRS[prev] && PAIRS[prev] === next) {
      e.preventDefault();
      replaceEditorRange(s - 1, s + 1, "", s - 1);
      return;
    }
  }
  // digitar fecha-parêntese/aspas por cima do par auto-inserido
  if (s === en && e.key.length === 1 && (CLOSE_FOR[e.key] || '"\'`'.includes(e.key))) {
    if (editor.value[s] === e.key) { e.preventDefault(); setEditorRange(s + 1, s + 1); updateStatus(); return; }
  }
  // auto-fechar abertura (e envolver a seleção)
  if (e.key.length === 1 && PAIRS[e.key]) {
    e.preventDefault();
    const closeCh = PAIRS[e.key];
    const selected = editor.value.slice(s, en);
    const text = e.key + selected + closeCh;
    replaceEditorRange(s, en, text, selected ? en + 1 : s + 1);
    if (selected) setEditorRange(s + 1, en + 1);
    return;
  }
});
/* ---------- Localizar/Substituir no editor (Ctrl+F / Ctrl+H) ---------- */
let findMatches = [], findIdx = -1, findCaseSensitive = false;
function computeFindMatches() {
  findMatches = []; findIdx = -1;
  const q = $("#findInput").value;
  if (!q || !isReal(active)) { $("#findCount").textContent = ""; return; }
  const hay = findCaseSensitive ? editor.value : editor.value.toLowerCase();
  const needle = findCaseSensitive ? q : q.toLowerCase();
  let i = hay.indexOf(needle);
  while (i >= 0) { findMatches.push(i); i = hay.indexOf(needle, i + Math.max(1, needle.length)); }
}
function selectFindMatch(idx) {
  if (!findMatches.length) { $("#findCount").textContent = "Sem resultados"; return; }
  findIdx = ((idx % findMatches.length) + findMatches.length) % findMatches.length;
  const q = $("#findInput").value;
  const start = findMatches[findIdx];
  editor.focus(); setEditorRange(start, start + q.length);
  const line = editor.value.slice(0, start).split("\n").length;
  const lh = editorFontSize() * 1.5;
  const topLine = editor.scrollTop / lh, botLine = (editor.scrollTop + editor.clientHeight) / lh;
  if (line < topLine || line > botLine) editor.scrollTop = Math.max(0, (line - 1) * lh - 60);
  $("#findCount").textContent = `${findIdx + 1} de ${findMatches.length}`;
  syncHighlight(); updateStatus();
}
function openFind(focusReplace) {
  if (!isReal(active)) return;
  const sel = editor.value.slice(editor.selectionStart, editor.selectionEnd);
  if (sel && !sel.includes("\n")) $("#findInput").value = sel;
  $("#findWidget").classList.remove("hidden");
  computeFindMatches();
  const cur = findMatches.findIndex((s) => s >= editor.selectionStart);
  selectFindMatch(cur >= 0 ? cur : 0);
  const target = focusReplace ? $("#replaceInput") : $("#findInput");
  target.focus(); if (!focusReplace) target.select();
}
function closeFind() { $("#findWidget").classList.add("hidden"); editor.focus(); syncHighlight(); }
$("#findClose").onclick = closeFind;
$("#findNext").onclick = () => selectFindMatch(findIdx + 1);
$("#findPrev").onclick = () => selectFindMatch(findIdx - 1);
$("#findCase").onclick = (e) => {
  findCaseSensitive = !findCaseSensitive;
  e.currentTarget.classList.toggle("toggle-on", findCaseSensitive);
  computeFindMatches(); selectFindMatch(Math.max(0, findIdx));
};
$("#findInput").addEventListener("input", () => { computeFindMatches(); selectFindMatch(0); });
$("#findInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); selectFindMatch(findIdx + (e.shiftKey ? -1 : 1)); }
  if (e.key === "Escape") closeFind();
});
$("#replaceInput").addEventListener("keydown", (e) => { if (e.key === "Escape") closeFind(); });
function doEditorReplace(replaceAll) {
  const q = $("#findInput").value, r = $("#replaceInput").value;
  if (!q || !isReal(active)) return;
  computeFindMatches();
  if (!findMatches.length) return;
  if (replaceAll) {
    let out = "", last = 0, count = 0;
    const hay = findCaseSensitive ? editor.value : editor.value.toLowerCase();
    const needle = findCaseSensitive ? q : q.toLowerCase();
    let i = hay.indexOf(needle);
    while (i >= 0) { out += editor.value.slice(last, i) + r; last = i + q.length; count++; i = hay.indexOf(needle, last); }
    out += editor.value.slice(last);
    editor.value = out;
    editor.dispatchEvent(new Event("input"));
    computeFindMatches();
    $("#findCount").textContent = count + " substituído(s)";
  } else {
    const cur = findMatches.find((s) => s === editor.selectionStart);
    const target = cur !== undefined ? cur : findMatches[0];
    if (target === undefined) return;
    replaceEditorRange(target, target + q.length, r, target + r.length);
    computeFindMatches();
    const next = findMatches.find((s) => s >= target + r.length);
    selectFindMatch(next !== undefined ? findMatches.indexOf(next) : 0);
  }
}
$("#editorReplaceBtn").onclick = () => doEditorReplace(false);
$("#editorReplaceAllBtn").onclick = () => doEditorReplace(true);
const minimap=$("#minimap");let minimapDragging=false;
function navigateMinimap(event){
  const line=MiniCodeEditorUtils.minimapLineAt(event.clientY-minimap.getBoundingClientRect().top,currentMinimapLayout());
  gotoLine(line,1,false);
}
minimap.addEventListener('pointerdown',event=>{
  if(event.target.closest('.mm-issue'))return;
  event.preventDefault();minimapDragging=true;minimap.setPointerCapture(event.pointerId);navigateMinimap(event);
});
minimap.addEventListener('pointermove',event=>{
  const line=MiniCodeEditorUtils.minimapLineAt(event.clientY-minimap.getBoundingClientRect().top,currentMinimapLayout());
  const hint=$("#minimapHint");hint.textContent='Linha '+line;hint.style.top=Math.min(minimap.clientHeight-26,Math.max(0,event.clientY-minimap.getBoundingClientRect().top))+"px";
  if(minimapDragging)navigateMinimap(event);
});
for(const type of ['pointerup','pointercancel','lostpointercapture'])minimap.addEventListener(type,()=>{minimapDragging=false;});
minimap.addEventListener('wheel',event=>{event.preventDefault();editor.scrollTop+=event.deltaY*(event.deltaMode===1?editorFontSize()*1.5:1);},{passive:false});
minimap.addEventListener('keydown',event=>{
  const keys={ArrowDown:5,ArrowUp:-5,PageDown:Math.floor(editor.clientHeight/(editorFontSize()*1.5)),PageUp:-Math.floor(editor.clientHeight/(editorFontSize()*1.5))};
  let line=event.key==='Home'?1:event.key==='End'?editor.value.split('\n').length:currentLnCol().ln+(keys[event.key]||0);
  if(event.key in keys||['Home','End'].includes(event.key)){event.preventDefault();gotoLine(line,1,false);}
});
minimap.addEventListener('click',event=>{const marker=event.target.closest('.mm-issue');if(marker){showCodeProblems();gotoLine(Number(marker.dataset.line),Number(marker.dataset.col));}});
new ResizeObserver(()=>{if(isReal(active))scheduleMinimap();}).observe(minimap);

// ---------- painel: abas + terminal sandbox ----------
function switchPanelTab(name) {
  document.querySelectorAll(".panel-tabs button").forEach((b) => b.classList.toggle("active", b.dataset.panel === name));
  $("#panelProblems").classList.toggle("hidden", name !== "problems");
  $("#panelOutput").classList.toggle("hidden", name !== "output");
  $("#terminalWrap").classList.toggle("hidden", name !== "terminal");
}
document.querySelectorAll(".panel-tabs button").forEach((b) => b.onclick = () => switchPanelTab(b.dataset.panel));
function showPanel() { $("#panel").classList.remove("hidden"); switchPanelTab("terminal"); $("#termInput").focus(); }
function togglePanel(force) {
  const p = $("#panel");
  const show = force !== undefined ? force : p.classList.contains("hidden");
  p.classList.toggle("hidden", !show);
  if (show) { switchPanelTab("terminal"); $("#termInput").focus(); }
}
function termLine(text) {
  const out = $("#terminalOut");
  const d = document.createElement("div"); d.textContent = text; out.appendChild(d);
  out.scrollTop = out.scrollHeight;
  if (out.children.length > 400) out.firstChild.remove();
}
function outLine(text) {
  const out = $("#panelOutput");
  const d = document.createElement("div"); d.textContent = text; out.appendChild(d);
  out.scrollTop = out.scrollHeight;
}
$("#terminalToggle").onclick = () => togglePanel();
function setMobileSidebar(open) {
  $("#sidebar").classList.toggle("force", open);
  $("#sidebar").classList.remove("hidden");
  document.body.classList.toggle("mobile-sidebar-open",open);
  $("#mobileFiles")?.setAttribute("aria-expanded",String(open));
  $("#layoutSidebar").setAttribute("aria-expanded",String(open));
}
function closeMobileSidebar() { if (isMobileLayout()) setMobileSidebar(false); }
function toggleSidebar() {
  if (isMobileLayout()) setMobileSidebar(!$("#sidebar").classList.contains("force"));
  else $("#sidebar").classList.toggle("hidden");
}
$("#layoutSidebar").onclick = toggleSidebar;
$("#layoutAux").onclick = () => { termLine("barra lateral secundária: decorativa nesta recriação."); showPanel(); };
$("#panelClose").onclick = () => $("#panel").classList.add("hidden");
$("#panelMax").onclick = (e) => { const p = $("#panel"); p.classList.toggle("max"); e.target.textContent = p.classList.contains("max") ? "⌄" : "⌃"; };
function splitArgs(str) {
  const out = []; const re = /"([^"]*)"|'([^']*)'|(\S+)/g; let m;
  while ((m = re.exec(str))) out.push(m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]);
  return out;
}
function childrenOf(dir) {
  const pref = dir ? dir + "/" : "";
  const names = new Set();
  const addPath = (p) => {
    if (dir && !p.startsWith(pref)) return;
    const rest = p.slice(pref.length);
    if (!rest) return;
    const seg = rest.split("/")[0];
    names.add(rest.includes("/") ? seg + "/" : seg);
  };
  Object.keys(files).forEach(addPath);
  emptyFolders.forEach(addPath);
  return [...names].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}
let termHistory = [], termHistoryIdx = -1, termDraft = "";
async function execServerCommand(fullCmd) {
  // sincroniza o arquivo ativo antes de executar (o comando lê o disco)
  if (isReal(active) && files[active].server && files[active].dirty) {
    syncActiveToFile();
    try { await apiWriteServer(active, files[active].content); files[active].dirty = false; }
    catch (e) { termLine("erro ao sincronizar antes de executar: " + e.message); }
  }
  termLine("executando no servidor local…");
  try {
    const r = await serverFetch("/api/exec", { method: "POST", body: JSON.stringify({ cmd: fullCmd, cwd, timeout: 60 }) });
    if (r.stdout && r.stdout.trim()) termLine(r.stdout.replace(/\n$/, ""));
    if (r.stderr && r.stderr.trim()) termLine(r.stderr.replace(/\n$/, "").split("\n").map((l) => "erro: " + l).join("\n"));
    if (r.code !== 0) termLine(`processo terminou com código ${r.code}`);
  } catch (e) {
    termLine("erro de conexão com o servidor do terminal: " + e.message);
    serverMode = false; setTermModeUI();
    termLine("modo virtual restaurado — rode terminal_server.py para o terminal real.");
  }
  await refreshServerWorkspacePreserve();
  renderTabs(); renderSCM();
}
$("#termInput").addEventListener("keydown", async (e) => {
  const inp = e.target;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "l") { e.preventDefault(); $("#terminalOut").innerHTML = ""; return; }
  if (e.key === "ArrowUp" || e.key === "ArrowDown") {
    if (!termHistory.length) return;
    e.preventDefault();
    if (termHistoryIdx === -1) termDraft = inp.value;
    termHistoryIdx = e.key === "ArrowUp"
      ? (termHistoryIdx === -1 ? termHistory.length - 1 : Math.max(0, termHistoryIdx - 1))
      : Math.min(termHistory.length, termHistoryIdx + 1);
    inp.value = termHistoryIdx >= termHistory.length ? termDraft : termHistory[termHistoryIdx];
    return;
  }
  if (e.key === "Tab") {
    e.preventDefault();
    const val = inp.value;
    const lastSpace = val.lastIndexOf(" ");
    const token = lastSpace >= 0 ? val.slice(lastSpace + 1) : val;
    if (!token) return;
    const slash = token.lastIndexOf("/");
    const dirPart = slash >= 0 ? resolveWsPath(token.slice(0, slash + 1)) : cwd;
    const base = slash >= 0 ? token.slice(slash + 1) : token;
    const cands = childrenOf(dirPart).filter((n) => n.replace(/\/$/, "").toLowerCase().startsWith(base.toLowerCase()));
    if (cands.length === 1) {
      const completed = (slash >= 0 ? token.slice(0, slash + 1) : "") + cands[0];
      inp.value = val.slice(0, lastSpace + 1) + completed;
    } else if (cands.length > 1) {
      termLine($("#termPrompt").textContent + " " + val);
      termLine(cands.join("  "));
    }
    return;
  }
  if (e.key !== "Enter") return;
  const cmd = inp.value.trim(); inp.value = "";
  if (cmd && termHistory[termHistory.length - 1] !== cmd) termHistory.push(cmd);
  termHistoryIdx = -1; termDraft = "";
  termLine($("#termPrompt").textContent + " " + cmd);
  syncActiveToFile();
  const args = splitArgs(cmd);
  const c = args[0] || "";
  const arg = args.slice(1).join(" ");
  if (serverMode && cmd && !["clear", "help", "cd", "pwd"].includes(c)) {
    await execServerCommand(cmd);
    return;
  }
  const afterFs = () => { renderTree(); renderTabs(); renderSCM(); schedulePersist(); scheduleDiagnostics(); if (isReal(active) && files[active]) { editor.value = files[active].content; syncHighlight(); updateStatus(); } };
  if (c === "help") termLine(serverMode
    ? "terminal REAL (PowerShell/sh no servidor): qualquer comando do sistema — dir/ls, python, node, git… cd/pwd ficam nesta sessão; clear e help são locais. ↑↓ histórico, Tab completa, Ctrl+L limpa."
    : "comandos: help, ls [pasta], cd <pasta>, pwd, cat <arquivo>, echo <texto> [>|>> <arquivo>], touch, mkdir, rm, mv, cp, python <arquivo.py>, node <arquivo.js>, clear, date, whoami");
  else if (c === "pwd") termLine("/" + cwd);
  else if (c === "ls") {
    const dir = args[1] ? resolveWsPath(args[1]) : cwd;
    if (files[dir]) termLine(baseOf(dir));
    else if (!dirExists(dir)) termLine("ls: pasta não encontrada: " + (args[1] || dir));
    else termLine(childrenOf(dir).join("  ") || "(vazio)");
  } else if (c === "cd") {
    const dir = args[1] ? resolveWsPath(args[1]) : "";
    if (!args[1] || dirExists(dir)) { cwd = dir; updatePrompt(); }
    else termLine("cd: pasta não encontrada: " + args[1]);
  } else if (c === "cat") {
    const p = resolveWsPath(arg);
    if (!arg) termLine("cat: informe um arquivo");
    else if (files[p]) termLine(files[p].content);
    else termLine("cat: arquivo não encontrado: " + arg);
  } else if (c === "echo") {
    const redir = arg.match(/^([\s\S]*?)\s*(>>?)\s*(\S+)\s*$/);
    if (redir && args.length >= 2) {
      const p = resolveWsPath(redir[3]);
      const old = files[p] ? files[p].content : "";
      files[p] = { content: redir[2] === ">>" ? old + redir[1] + "\n" : redir[1] + "\n", handle: null, dirty: true };
      termLine("gravado: " + p); afterFs();
    } else termLine(arg);
  } else if (c === "touch") {
    if (!args[1]) termLine("touch: informe o arquivo");
    else { const p = resolveWsPath(args[1]); if (!files[p]) { files[p] = { content: "", handle: null, dirty: true }; termLine("criado: " + p); afterFs(); } else termLine("já existe: " + p); }
  } else if (c === "mkdir") {
    if (!args[1]) termLine("mkdir: informe a pasta");
    else { createFolderAt(resolveWsPath(args[1])); afterFs(); }
  } else if (c === "rm") {
    if (!args[1]) termLine("rm: informe o caminho");
    else { const p = resolveWsPath(args[1]); if (files[p] || dirExists(p)) { deletePath(p); termLine("removido: " + p); afterFs(); } else termLine("rm: não encontrado: " + args[1]); }
  } else if (c === "mv") {
    if (args.length < 3) termLine("mv: uso mv <origem> <destino>");
    else { const err = movePath(resolveWsPath(args[1]), resolveWsPath(args[2])); termLine(err ? "mv: " + err : "movido"); if (!err) afterFs(); }
  } else if (c === "cp") {
    const src = resolveWsPath(args[1] || ""), dst = resolveWsPath(args[2] || "");
    if (!files[src]) termLine("cp: arquivo não encontrado: " + (args[1] || ""));
    else if (files[dst]) termLine("cp: destino já existe: " + dst);
    else { files[dst] = { content: files[src].content, handle: null, dirty: true }; termLine("copiado: " + src + " → " + dst); afterFs(); }
  } else if ((c === "python" || c === "python3") && !serverMode) {
    const p = resolveWsPath(args[1] || active || "");
    if (!args[1] && !active) termLine("uso: python <arquivo.py>");
    else if (files[p]) {
      if (p === active) syncActiveToFile();
      runPython(files[p].content, p);
    } else termLine("python: arquivo não encontrado: " + (args[1] || p));
  } else if (c === "node" && !serverMode) {
    const p = resolveWsPath(args[1] || active || "");
    if (!args[1] && !active) termLine("uso: node <arquivo.js>");
    else if (files[p]) {
      if (p === active) syncActiveToFile();
      runJS(files[p].content, p);
    } else termLine("node: arquivo não encontrado: " + (args[1] || p));
  } else if (c === "clear") $("#terminalOut").innerHTML = "";
  else if (c === "date") termLine(new Date().toString());
  else if (c === "whoami") termLine("visitante-do-portfolio");
  else if (cmd) termLine(`comando não reconhecido: ${c} (digite help)`);
});

// ---------- diagnósticos reais (painel Problemas) ----------
let lastDiagnostics = [];
let diagTimer = null;
function scheduleDiagnostics() { clearTimeout(diagTimer); diagTimer = setTimeout(refreshDiagnostics, 250); }
function scanDelimiters(text, isPy) {
  const stack = [], pairs = { "(": ")", "[": "]", "{": "}" }, rev = { ")": "(", "]": "[", "}": "{" };
  let line = 1, inStr = null, inLine = false, inBlock = false, prevSig = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i], nx = text[i + 1] || "";
    if (c === "\n") { line++; inLine = false; if (inStr && inStr !== "`" && inStr.length===1) inStr = null; continue; }
    if (inLine) continue;
    if (inBlock) { if (c === "*" && nx === "/") { inBlock = false; i++; } continue; }
    if(inStr && inStr.length===3){if(text.slice(i,i+3)===inStr){inStr=null;i+=2;}continue;}
    if(isPy && (c===String.fromCharCode(34)||c===String.fromCharCode(39)) && text.slice(i,i+3)===c.repeat(3)){inStr=c.repeat(3);i+=2;continue;}
    if (inStr) { if (c === "\\") i++; else if (c === inStr) { inStr = null; prevSig = '"'; } continue; }
    if (c === "/" && nx === "/") { inLine = true; continue; }
    if (c === "/" && nx === "*") { inBlock = true; continue; }
    if (isPy && c === "#") { inLine = true; continue; }
    if (c === '"' || c === "'" || c === "`") { inStr = c; continue; }
    // literal regex /.../ (só onde um valor pode começar) — consome além das chaves dentro dela
    if (!isPy && c === "/" && "(,=:[!&|?;{}+-*%<>^~".includes(prevSig)) {
      let inClass = false;
      i++;
      for (; i < text.length; i++) {
        const rc = text[i];
        if (rc === "\\") { i++; continue; }
        if (rc === "\n") { line++; break; }
        if (rc === "[") inClass = true;
        else if (rc === "]") inClass = false;
        else if (rc === "/" && !inClass) break;
      }
      while (/[a-z]/i.test(text[i + 1] || "")) i++; // flags
      prevSig = "r";
      continue;
    }
    if (pairs[c]) stack.push({ ch: c, line });
    else if (rev[c]) {
      const top = stack[stack.length - 1];
      if (!top || top.ch !== rev[c]) return [{ line, msg: `Fechamento "${c}" sem abertura correspondente` }];
      stack.pop();
    }
    if (!/\s/.test(c)) prevSig = c;
  }
  if (stack.length) return [{ line: stack[0].line, msg: `Delimitador "${stack[0].ch}" aberto nesta linha não foi fechado` }];
  return [];
}
function diagnosticsFor(path, content) {
  const lang = langOf(path).toLowerCase();
  const out = [];
  content.split("\n").forEach((l, i) => {
    // só TODO/FIXME em comentário (evita falso-positivo em string/regex, ex.: este próprio código)
    if (/(?:^|\s)(?:\/\/|#|\/\*|\*|<!--)\s*(TODO|FIXME)\b/.test(l)) out.push({ path, sev: "warn", line: i + 1, col: 1, msg: l.trim() });
  });
  if (lang === "json") {
    try { JSON.parse(content); }
    catch (e) {
      const m = /position (\d+)/.exec(e.message);
      let line = 1, col = 1;
      if (m) { const up = content.slice(0, Number(m[1])); line = up.split("\n").length; col = up.length - up.lastIndexOf("\n"); }
      out.push({ path, sev: "error", line, col, msg: "JSON inválido: " + e.message });
    }
    return out;
  }
  if (lang === "javascript") {
    try {
      if (typeof acorn !== 'undefined') acorn.parse(content,{ecmaVersion:'latest',sourceType:/^\s*(import|export)\b/m.test(content)?'module':'script',allowAwaitOutsideFunction:true,allowReturnOutsideFunction:true,locations:true});
      else new Function(content);
    } catch(error) {
      out.push({path,sev:'error',line:error.loc?.line||1,col:(error.loc?.column??0)+1,msg:'Sintaxe JavaScript: '+error.message.replace(/\s*\(\d+:\d+\)$/,'')});
    }
  } else if (lang === "typescript") {
    scanDelimiters(content,false).forEach(d=>out.push({path,sev:'error',line:d.line,col:1,msg:d.msg}));
  } else if (lang === "css") {
    scanDelimiters(content, false).forEach((d) => out.push({ path, sev: "error", line: d.line, col: 1, msg: d.msg }));
  } else if (lang === "python") {
    scanDelimiters(content, true).forEach((d) => out.push({ path, sev: "error", line: d.line, col: 1, msg: d.msg }));
  } else if (lang === "html") {
    // Raw-text contents are not HTML tags; still check embedded code syntax.
    const markup=content.replace(/<(script|style|textarea|title)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi,(whole,tag,attrs,body,offset)=>{
      if(tag.toLowerCase()==='script'||tag.toLowerCase()==='style'){
        const extension=tag.toLowerCase()==='style'?'css':/type\s*=\s*["'](?:application\/ld\+json|application\/json)["']/i.test(attrs)?'json':'js';
        const lineOffset=content.slice(0,offset+whole.indexOf('>')+1).split('\n').length-1;
        for(const diagnostic of diagnosticsFor('embedded.'+extension,body))
          out.push({...diagnostic,path,line:diagnostic.line+lineOffset});
      }
      return '<'+tag+attrs+'>'+body.replace(/[^\n]/g,' ')+'</'+tag+'>';
    });
    const voidTags = new Set("area base br col embed hr img input link meta param source track wbr".split(" "));
    const stack = []; const re = /<!--[\s\S]*?-->|<!doctype[^>]*>|<\/?([a-zA-Z][\w-]*)[^>]*?(\/?)>/gi;
    let m;
    while ((m = re.exec(markup))) {
      if (!m[1]) continue;
      const tag = m[1].toLowerCase(), line = content.slice(0, m.index).split("\n").length;
      const isClose = m[0].startsWith("</"), selfClose = m[2] === "/" || voidTags.has(tag);
      if (isClose) {
        const top = stack[stack.length - 1];
        if (!top || top.tag !== tag) { out.push({ path, sev: "error", line, col: 1, msg: `Tag </${tag}> sem abertura correspondente` }); break; }
        stack.pop();
      } else if (!selfClose) stack.push({ tag, line });
    }
    if (stack.length && !out.length) out.push({ path, sev: "error", line: stack[0].line, col: 1, msg: `Tag <${stack[0].tag}> aberta nesta linha não foi fechada` });
  }
  return out;
}
function refreshDiagnostics() {
  syncActiveToFile();
  lastDiagnostics = [];
  Object.entries(files).forEach(([p, f]) => { lastDiagnostics.push(...diagnosticsFor(p, f.content)); });
  const errs = lastDiagnostics.filter((d) => d.sev === "error").length;
  const warns = lastDiagnostics.length - errs;
  const eN = $("#sbErrN"), wN = $("#sbWarnN");
  if (eN) eN.textContent = errs; if (wN) wN.textContent = warns;
  document.querySelectorAll(".p-count").forEach((el) => { el.textContent = lastDiagnostics.length; });
  renderCodeHealth();
  const box = $("#panelProblems");
  if (!box) return;
  if (!lastDiagnostics.length) { box.innerHTML = '<p class="hint" style="padding:10px 12px">Nenhum problema detectado no workspace.</p>'; return; }
  const icon = (sev) => sev === "error"
    ? '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="#f48771" stroke-width="1.8"><circle cx="12" cy="12" r="8.5"/><path d="M9 9l6 6M15 9l-6 6" stroke-linecap="round"/></svg>'
    : '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="#e8b93e" stroke-width="1.8" stroke-linejoin="round"><path d="M12 3.5 22 20.5H2z"/><path d="M12 10v4.5" stroke-linecap="round"/></svg>';
  box.innerHTML = lastDiagnostics.map((d, i) =>
    `<button type="button" class="problem-item" data-i="${i}"><span class="p-ic">${icon(d.sev)}</span><span>${escHtml(d.msg)}<small>${escHtml(d.path)} [${d.line}, ${d.col}]</small></span></button>`).join("");
  box.querySelectorAll(".problem-item").forEach((el) => el.onclick = () => {
    const d = lastDiagnostics[Number(el.dataset.i)];
    openFile(d.path); gotoLine(d.line,d.col);
  });
}

/* ---------- preview HTML/Markdown/CSS ---------- */
function inlineWorkspaceRefs(html, fromFile) {
  const resolve = (ref) => {
    if (/^(https?:|data:|#|\/\/)/i.test(ref)) return null;
    const base = parentOf(fromFile);
    const p = normWsPath((base ? base + "/" : "") + decodeURIComponent(ref));
    return files[p] ? p : null;
  };
  html = html.replace(/<link\b[^>]*href=["']([^"']+)["'][^>]*>/gi, (m0, ref) => {
    const p = resolve(ref);
    return p ? `<style>\n${files[p].content}\n</style>` : m0;
  });
  html = html.replace(/<script\b([^>]*)src=["']([^"']+)["']([^>]*)>\s*<\/script>/gi, (m0, pre, ref, post) => {
    const p = resolve(ref);
    return p ? `<script${pre}${post}>\n${files[p].content.replace(/<\/script/gi, "<\\/script")}\n</script>` : m0;
  });
  html = html.replace(/<img\b[^>]*src=["']([^"']+)["'][^>]*>/gi, (m0, ref) => {
    const p = resolve(ref);
    if (p && /\.svg$/i.test(p)) return m0.replace(ref, "data:image/svg+xml;charset=utf-8," + encodeURIComponent(files[p].content));
    return m0;
  });
  return html;
}
function mdInline(raw) {
  let s = escHtml(raw);
  const stash = [];
  s = s.replace(/`([^`]+)`/g, (m0, c) => { stash.push(`<code>${c}</code>`); return "\uE000" + (stash.length - 1) + "\uE001"; });
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  s = s.replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/(^|[^\w*])\*([^*\n]+)\*/g, "$1<i>$2</i>");
  return s.replace(/\uE000(\d+)\uE001/g, (m0, i) => stash[Number(i)] || m0);
}
function mdToHtml(md) {
  const lines = md.split("\n"); const out = []; let i = 0, para = [];
  const flushPara = () => { if (para.length) { out.push(`<p>${para.map(mdInline).join("<br>")}</p>`); para = []; } };
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      flushPara(); const buf = []; i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++; out.push(`<pre><code>${escHtml(buf.join("\n"))}</code></pre>`); continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) { flushPara(); out.push(`<h${h[1].length}>${mdInline(h[2])}</h${h[1].length}>`); i++; continue; }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { flushPara(); out.push("<hr>"); i++; continue; }
    if (/^\s*[-*+]\s+/.test(line)) {
      flushPara(); const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*+]\s+/, ""));
      out.push("<ul>" + items.map((t) => `<li>${mdInline(t)}</li>`).join("") + "</ul>"); continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      flushPara(); const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*\d+\.\s+/, ""));
      out.push("<ol>" + items.map((t) => `<li>${mdInline(t)}</li>`).join("") + "</ol>"); continue;
    }
    if (/^>\s?/.test(line)) { flushPara(); out.push(`<blockquote>${mdInline(line.replace(/^>\s?/, ""))}</blockquote>`); i++; continue; }
    if (!line.trim()) { flushPara(); i++; continue; }
    para.push(line); i++;
  }
  flushPara();
  return out.join("\n");
}
let lastPreviewHtml = "", lastPreviewMarkdown = "";
function openPreview() {
  if (!isReal(active)) { termLine("abra um arquivo HTML, Markdown ou CSS para pré-visualizar."); showPanel(); return; }
  syncActiveToFile();
  const lang = langOf(active).toLowerCase();
  const pane = $("#previewPane"), frame = $("#previewFrame"), doc = $("#previewDoc");
  if (lang === "html") {
    lastPreviewHtml = inlineWorkspaceRefs(files[active].content, active);
    lastPreviewMarkdown = "";
    frame.srcdoc = lastPreviewHtml;
    frame.classList.remove("hidden"); doc.classList.add("hidden");
  } else if (lang === "markdown") {
    lastPreviewMarkdown = mdToHtml(files[active].content);
    lastPreviewHtml = "";
    doc.innerHTML = lastPreviewMarkdown;
    doc.classList.remove("hidden"); frame.classList.add("hidden"); frame.srcdoc = "";
  } else if (lang === "css") {
    lastPreviewHtml = `<!doctype html><style>${files[active].content.replace(/<\/style/gi, "<\\/style")}</style><h1>Título de exemplo</h1><p>Parágrafo de exemplo para o CSS ativo.</p><button class="card">Botão .card</button><div class="card" style="margin-top:12px;border:1px solid #888;padding:10px">Caixa .card</div>`;
    lastPreviewMarkdown = "";
    frame.srcdoc = lastPreviewHtml;
    frame.classList.remove("hidden"); doc.classList.add("hidden");
  } else {
    termLine(`pré-visualização disponível para HTML, Markdown e CSS (atual: ${langOf(active)}).`); showPanel(); return;
  }
  $("#previewTitle").textContent = "Pré-visualização: " + active;
  $("#previewUrl").textContent = "preview.local/" + active;
  document.getElementById("app").classList.add("preview-open");
  pane.classList.remove("hidden");
  termLine("preview aberta: " + active);
}
function closePreview() {
  $("#previewPane").classList.add("hidden");
  $("#previewFrame").srcdoc = "";
  document.getElementById("app").classList.remove("preview-open");
}
$("#previewBtn").onclick = openPreview;
$("#splitBtn").onclick = openPreview;
$("#previewClose").onclick = closePreview;
$("#previewReload").onclick = () => {
  if (lastPreviewHtml) {
    const frame = $("#previewFrame");
    frame.srcdoc = lastPreviewHtml + `\n<!-- reload ${Date.now()} -->`;
  } else if (lastPreviewMarkdown) {
    $("#previewDoc").innerHTML = lastPreviewMarkdown;
  }
};
$("#previewDevice").onclick = (e) => {
  const vp = $("#previewViewport");
  const mobile = vp.classList.toggle("mobile");
  e.currentTarget.classList.toggle("toggle-on", mobile);
  e.currentTarget.title = mobile ? "Largura mobile ativa (390px) — clique para desktop" : "Alternar largura: desktop / mobile (390px)";
};
$("#previewExternal").onclick = () => {
  const html = lastPreviewHtml || (lastPreviewMarkdown
    ? `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Pré-visualização</title><style>body{font-family:system-ui,sans-serif;max-width:760px;margin:40px auto;padding:0 24px;line-height:1.65;color:#24292f}pre{background:#f6f8fa;padding:12px;overflow:auto}code{background:#f0f0f0;padding:1px 5px;border-radius:4px}</style></head><body>${lastPreviewMarkdown}</body></html>`
    : "");
  if (!html) return;
  const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
  window.open(url, "_blank", "noopener");
  setTimeout(() => URL.revokeObjectURL(url), 60000);
};

/* ---------- executar por linguagem ---------- */
function runJS(code, label) {
  const what = label || active;
  if (code.length > 20000) { termLine("arquivo grande demais para o sandbox (>20000 caracteres)."); return; }
  termLine(`> executando ${what} (sandbox)`);
  const fake = { log: (...a) => termLine(a.map(String).join(" ")), info: (...a) => termLine(a.map(String).join(" ")),
                 warn: (...a) => termLine("aviso: " + a.map(String).join(" ")), error: (...a) => termLine("erro: " + a.map(String).join(" ")) };
  const t0 = Date.now();
  try { new Function("console", code)(fake); termLine(`processo concluído com código de saída 0 em ${Date.now() - t0} ms`); }
  catch (err) { termLine("exceção não capturada: " + err.message); }
  outLine(`[mini-code] executou ${what}`);
}
let pyodidePromise = null;
async function runPython(code, label) {
  const what = label || active;
  try {
    if (!window.__pyodide) {
      termLine("carregando Pyodide (Python no navegador; a primeira vez baixa o runtime)…");
      if (!pyodidePromise) {
        pyodidePromise = new Promise((resolve, reject) => {
          const sc = document.createElement("script");
          sc.src = "https://cdn.jsdelivr.net/pyodide/v0.26.4/full/pyodide.js";
          sc.onload = () => window.loadPyodide({ indexURL: "https://cdn.jsdelivr.net/pyodide/v0.26.4/full/" }).then(resolve, reject);
          sc.onerror = () => reject(new Error("falha ao baixar o Pyodide (sem rede?)"));
          document.head.appendChild(sc);
        });
      }
      window.__pyodide = await pyodidePromise;
    }
    const py = window.__pyodide;
    py.setStdout({ batched: (s) => termLine(s) });
    py.setStderr({ batched: (s) => termLine("erro: " + s) });
    termLine(`> executando ${what} (Pyodide)`);
    await py.runPythonAsync(code);
    termLine("processo concluído (Python)");
  } catch (e) {
    termLine("exceção Python: " + String(e.message || e).split("\n").slice(-3).join(" "));
  }
  outLine(`[mini-code] executou ${what}`);
}
async function runActive() {
  if (!isReal(active)) { showPanel(); termLine("abra um arquivo para executar."); return; }
  syncActiveToFile();
  const lang = langOf(active).toLowerCase();
  if (lang === "html" || lang === "markdown" || lang === "css") { openPreview(); if (!isMobileLayout()) showPanel(); return; }
  showPanel(); switchPanelTab("terminal");
  const code = files[active].content;
  if (serverMode && (lang === "python" || lang === "javascript")) {
    // No servidor: roda de verdade no container (sessão), sem depender de CDN.
    const isWin = /win/i.test(navigator.platform || navigator.userAgent || "");
    const quoted = '"' + active.replace(/"/g, "") + '"';
    const cmd = lang === "python" ? `${isWin ? "python" : "python3"} ${quoted}` : `node ${quoted}`;
    await execServerCommand(cmd);
    outLine(`[mini-code] executou ${active}`);
    return;
  }
  if (lang === "javascript") runJS(code);
  else if (lang === "python") await runPython(code);
  else if (lang === "json") {
    refreshDiagnostics();
    const bad = lastDiagnostics.filter((d) => d.path === active && d.sev === "error");
    if (bad.length) { switchPanelTab("problems"); termLine(`JSON inválido: ${bad[0].msg} (linha ${bad[0].line})`); }
    else termLine("JSON válido: " + active);
  }
  else if (lang === "typescript") termLine("TypeScript: este demo não transpila .ts — salve como .js para executar aqui, ou use um build externo.");
  else termLine(`execução não configurada para ${langOf(active)}. Use JavaScript, Python, HTML, Markdown ou JSON.`);
  outLine(`[mini-code] executou ${active}`);
}
$("#runBtn").onclick = runActive;
$("#runFileBtn").onclick = runActive;

// ---------- paleta de comandos ----------
const commands = [
  { label: "Salvar arquivo", hint: "Ctrl+S", run: saveActive },
  { label: "Salvar tudo", hint: "", run: saveAll },
  { label: "Novo arquivo", hint: "", run: newUntitled },
  { label: "Nova pasta", hint: "", run: promptNewFolder },
  { label: "Abrir pasta…", hint: "", run: openFolderPicker },
  { label: "Página inicial: Bem-vindo", hint: "", run: openWelcome },
  { label: "Localizar no editor", hint: "Ctrl+F", run: () => openFind(false) },
  { label: "Substituir no editor", hint: "Ctrl+H", run: () => openFind(true) },
  { label: "Pré-visualizar HTML/Markdown", hint: "Ctrl+Shift+V", run: openPreview },
  { label: "Executar arquivo ativo", hint: "F5", run: runActive },
  { label: "Alternar tema claro/escuro", hint: "config", run: () => { settings.theme = settings.theme === "light" ? "dark" : "light"; persistSettings(); } },
  { label: "Alternar painel", hint: "Ctrl+J", run: () => togglePanel() },
  { label: "Alternar barra lateral", hint: "Ctrl+B", run: () => $("#sidebar").classList.toggle("hidden") },
  { label: "Alternar minimapa", hint: "", run: () => { settings.minimap = !(settings.minimap !== false); persistSettings(); } },
  { label: "Ir para a linha…", hint: "Ctrl+G", run: promptGoToLine },
  { label: "Atalhos de teclado", hint: "Ctrl+K Ctrl+S", run: () => openShortcuts() },
  { label: "Abrir configurações", hint: "Ctrl+,", run: () => $("#settings").classList.remove("hidden") },
];
function paletteItems() {
  const q = $("#paletteInput").value.trim().toLowerCase();
  const fileItems = Object.keys(files).map((p) => ({ label: "Abrir " + p, hint: langOf(p), run: () => openFile(p) }));
  return [...commands, ...fileItems].filter((i) => !q || i.label.toLowerCase().includes(q));
}
let palSel = 0;
function renderPalette() {
  const list = paletteItems();
  palSel = Math.max(0, Math.min(palSel, list.length - 1));
  $("#paletteList").innerHTML = list.map((i, idx) =>
    `<div data-i="${idx}" class="${idx === palSel ? "sel" : ""}"><span>${escHtml(i.label)}</span><small>${escHtml(i.hint || "")}</small></div>`).join("") ||
    '<div class="hint">Nenhum comando corresponde.</div>';
  document.querySelectorAll("#paletteList div[data-i]").forEach((d) =>
    d.onclick = () => { const item = list[Number(d.dataset.i)]; closePalette(); item && item.run(); });
}
function openPalette() { $("#palette").classList.remove("hidden"); $("#paletteInput").value = ""; palSel = 0; renderPalette(); setTimeout(() => $("#paletteInput").focus(), 0); }
function closePalette() { $("#palette").classList.add("hidden"); }
$("#paletteBtn").onclick = openPalette;
$("#paletteInput").addEventListener("input", () => { palSel = 0; renderPalette(); });
$("#paletteInput").addEventListener("keydown", (e) => {
  const list = paletteItems();
  if (e.key === "ArrowDown") { e.preventDefault(); palSel = Math.min(list.length - 1, palSel + 1); renderPalette(); }
  else if (e.key === "ArrowUp") { e.preventDefault(); palSel = Math.max(0, palSel - 1); renderPalette(); }
  else if (e.key === "Enter" && list[palSel]) { const item = list[palSel]; closePalette(); item.run(); }
  else if (e.key === "Escape") closePalette();
});

// ---------- menu hambúrguer, banner, welcome, dialogs ----------
const menuActions = {
  newFile: newUntitled,
  newFolder: promptNewFolder,
  openFilePicker: () => $("#fileInput").click(),
  openFolder: openFolderPicker,
  save: saveActive, saveAll, saveAs: saveAsDownload,
  find: () => openFind(false),
  replace: () => openFind(true),
  preview: openPreview,
  resetWs: resetWorkspace,
  toggleSidebar: () => $("#sidebar").classList.toggle("hidden"),
  togglePanel: () => togglePanel(),
  toggleMinimap: () => { settings.minimap = !(settings.minimap !== false); persistSettings(); },
  toggleTheme: () => { settings.theme = settings.theme === "light" ? "dark" : "light"; persistSettings(); },
  gotoLine: promptGoToLine,
  shortcuts: () => openShortcuts(),
  runActive,
  openSettings: () => $("#settings").classList.remove("hidden"),
  about: () => $("#about").classList.remove("hidden"),
};
$("#hambBtn").onclick = (e) => { e.stopPropagation(); $("#mainMenu").classList.toggle("hidden"); };
document.addEventListener("click", (e) => { if (!e.target.closest(".menu-wrap")) $("#mainMenu").classList.add("hidden"); });
document.querySelectorAll("#mainMenu [data-action]").forEach((b) => b.onclick = () => {
  $("#mainMenu").classList.add("hidden");
  const fn = menuActions[b.dataset.action]; if (fn) fn();
});
$("#bannerClose").onclick = () => $("#banner").classList.add("hidden");
$("#wakeCancel").onclick = () => { wakeCancelled = true; const ov = $("#wakeOverlay"); if (ov) ov.classList.add("hidden"); };
document.querySelectorAll("[data-welcome]").forEach((b) => b.onclick = () => {
  const a = b.dataset.welcome;
  if (a === "newFile") newUntitled();
  else if (a === "openFilePicker") $("#fileInput").click();
  else if (a === "openFolder") openFolderPicker();
  else if (a === "openRepo") { termLine("repositório remoto: demonstração — use Abrir Pasta… ou arraste arquivos com Abrir o Arquivo…."); showPanel(); }
  else if (a === "tunnel") { termLine("túnel: decorativo nesta recriação (sem conexão SSH)."); showPanel(); }
  else if (a === "walk1" || a === "walk3") openFile("README.md");
  else if (a === "walk2") openFile("src/main.js");
});
$("#settingsBtn").onclick = () => $("#settings").classList.remove("hidden");
$("#accountBtn").onclick = () => { termLine("contas: visitante-portfolio (demonstração, sem login)."); showPanel(); };
/* splitBtn abre a pré-visualização à direita (ligado na seção de preview). */
$("#moreBtn").onclick = () => { termLine("mais ações: decorativo — use a paleta (Ctrl+Shift+P)."); showPanel(); };
$("#moreExpl").onclick = () => { termLine("mais ações do Explorador: decorativo."); showPanel(); };
$("#aboutClose").onclick = () => $("#about").classList.add("hidden");
$("#settingsClose").onclick = () => $("#settings").classList.add("hidden");
$("#themeBtn").onclick = () => { settings.theme = settings.theme === "light" ? "dark" : "light"; persistSettings(); };
const layouts = ["Layout: Portuguese (Brazilian ABNT)", "Layout: English (US)"];
let layoutIdx = 0;
$("#sbLayout").onclick = () => { layoutIdx = (layoutIdx + 1) % layouts.length; $("#sbLayout").textContent = layouts[layoutIdx]; };
$("#optFont").addEventListener("change", (e) => { settings.font = Math.min(28, Math.max(10, Number(e.target.value) || 14)); persistSettings(); syncHighlight(); });
$("#optTab").addEventListener("change", (e) => { settings.tab = Math.min(8, Math.max(1, Number(e.target.value) || 2)); persistSettings(); });
$("#optMinimap").addEventListener("change", (e) => { settings.minimap = e.target.checked; persistSettings(); });
$("#optWelcome").addEventListener("change", (e) => { settings.welcome = e.target.checked; persistSettings(); });
$("#optWelcome2").addEventListener("change", (e) => { settings.welcome = e.target.checked; persistSettings(); });
$("#optAutoSave").addEventListener("change", (e) => { settings.autoSave = e.target.checked; persistSettings(); });
$("#optServerUrl").addEventListener("change", (e) => {
  settings.serverUrl = e.target.value.trim().replace(/\/$/, "");
  try { if (settings.serverUrl) localStorage.setItem("mini-code-server-url", settings.serverUrl); else localStorage.removeItem("mini-code-server-url"); } catch (err) {}
  persistSettings();
  termLine(settings.serverUrl ? "servidor do terminal: " + settings.serverUrl + " (recarregue a página para reconectar)" : "servidor do terminal: mesmo domínio");
});
$("#resetWsBtn").addEventListener("click", () => showConfirm("Redefinir Workspace", "Apagar o workspace salvo neste navegador e voltar ao demo? As edições locais serão perdidas.", resetWorkspace));
function openShortcuts() {
  $("#shortcutsDialog").classList.remove("hidden");
  const inp = $("#shortcutsSearch"); inp.value = "";
  document.querySelectorAll("#shortcutsList .sc-row").forEach((r) => r.classList.remove("hidden"));
  setTimeout(() => inp.focus(), 0);
}
$("#shortcutsClose").onclick = () => $("#shortcutsDialog").classList.add("hidden");
$("#shortcutsSearch").addEventListener("input", (e) => {
  const q = e.target.value.trim().toLowerCase();
  document.querySelectorAll("#shortcutsList .sc-row").forEach((r) => {
    r.classList.toggle("hidden", !!q && !r.textContent.toLowerCase().includes(q));
  });
});

// ---------- atalhos globais ----------
let ctrlKArmedAt = 0;
document.addEventListener("keydown", (e) => {
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  // sequência Ctrl+K depois S → atalhos de teclado
  if (ctrlKArmedAt && Date.now() - ctrlKArmedAt < 2000 && !mod && !e.altKey) {
    ctrlKArmedAt = 0;
    if (k === "s") { e.preventDefault(); openShortcuts(); return; }
  }
  if (mod && k === "k" && !e.shiftKey) { ctrlKArmedAt = Date.now(); return; }
  if (e.key === "F2") { e.preventDefault(); renameAtF2(); }
  else if (e.key === "F12" && e.shiftKey) { e.preventDefault(); findReferences(); }
  else if (e.key === "F12") { e.preventDefault(); goToDefinition(); }
  else if (e.key === "F1") { e.preventDefault(); openPalette(); }
  else if (e.key === "F11") {
    e.preventDefault();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else document.documentElement.requestFullscreen().catch(() => termLine("tela cheia não disponível neste navegador."));
  }
  else if (mod && k === "n" && !e.shiftKey) { e.preventDefault(); promptNewFile(); }
  else if (mod && k === "o" && !e.shiftKey) { e.preventDefault(); $("#fileInput").click(); }
  else if (mod && e.shiftKey && k === "s") { e.preventDefault(); saveAll(); }
  else if (mod && e.key === "Tab") { e.preventDefault(); cycleTabs(e.shiftKey ? -1 : 1); }
  else if (mod && e.key === "F4") { e.preventDefault(); closeActiveTab(); }
  else if (mod && e.shiftKey && k === "t") { e.preventDefault(); reopenClosedTab(); }
  else if (mod && e.shiftKey && k === "o") { e.preventDefault(); promptGoToSymbol(false); }
  else if (mod && !e.shiftKey && k === "t") { e.preventDefault(); promptGoToSymbol(true); }
  else if (mod && e.shiftKey && k === "m") { e.preventDefault(); $("#panel").classList.remove("hidden"); switchPanelTab("problems"); refreshDiagnostics(); }
  else if (!mod && e.altKey && e.key === "ArrowLeft") { e.preventDefault(); goNav(-1); }
  else if (!mod && e.altKey && e.key === "ArrowRight") { e.preventDefault(); goNav(1); }
  else if (e.key === "F5") { e.preventDefault(); runActive(); }
  else if (mod && k === "s") { e.preventDefault(); saveActive(); }
  else if (mod && k === "p") { e.preventDefault(); openPalette(); }
  else if (mod && e.shiftKey && k === "p") { e.preventDefault(); openPalette(); }
  else if (mod && (k === "`" || e.code === "Backquote")) { e.preventDefault(); togglePanel(); }
  else if (mod && k === "j") { e.preventDefault(); togglePanel(); }
  else if (mod && k === "b") { e.preventDefault(); toggleSidebar(); }
  else if (mod && k === "g") { e.preventDefault(); promptGoToLine(); }
  else if (mod && e.key === ",") { e.preventDefault(); $("#settings").classList.remove("hidden"); }
  else if (mod && !e.shiftKey && k === "f") { e.preventDefault(); openFind(false); }
  else if (mod && !e.shiftKey && k === "h") { e.preventDefault(); openFind(true); }
  else if (mod && e.shiftKey && k === "v") { e.preventDefault(); openPreview(); }
  else if (mod && e.shiftKey && k === "e") { e.preventDefault(); switchView("explorer"); }
  else if (mod && e.shiftKey && k === "f") { e.preventDefault(); switchView("search"); setTimeout(() => $("#searchInput").focus(), 0); }
  else if (mod && e.shiftKey && k === "g") { e.preventDefault(); switchView("scm"); }
  else if (mod && e.shiftKey && k === "d") { e.preventDefault(); switchView("rundebug"); }
  else if (mod && e.shiftKey && k === "x") { e.preventDefault(); switchView("extensions"); }
  else if (e.key === "Escape") { closePalette(); $("#settings").classList.add("hidden"); $("#about").classList.add("hidden"); $("#mainMenu").classList.add("hidden"); hideCtxMenu(); closeFileDialog(); $("#shortcutsDialog").classList.add("hidden"); if (!$("#findWidget").classList.contains("hidden")) closeFind(); }
});

// ---------- boot ----------
async function boot() {
  applySettings();
  let restoredWorkspace = loadStoredWorkspace();
  if (settings.installedExts) demoExts.forEach((e) => { if (e[0] in settings.installedExts) e[4] = !!settings.installedExts[e[0]]; });
  renderExts();
  const hasServer = await detectServer();
  if (hasServer) {
    try {
      await loadServerWorkspace();
      restoredWorkspace = true;
    } catch (e) {
      termLine("aviso: servidor respondeu, mas o workspace não carregou (" + e.message + ")");
    }
  }
  if (!restoredWorkspace) {
    if (settings.welcome !== false) { openTabs = [WELCOME]; active = WELCOME; }
    else { openTabs = ["README.md"]; active = "README.md"; }
  }
  updatePrompt();
  loadActive(false);
  timeline.push("sessão iniciada");
  renderTimeline(); renderCommits();
  outLine(serverMode ? "mini-code boot — workspace do servidor local" : restoredWorkspace ? "mini-code boot — workspace restaurado do navegador" : "mini-code boot — workspace-demo carregado");
  termLine(serverMode
    ? `terminal conectado ao servidor local — comandos reais na pasta "${serverRootName}" deste PC. Digite help.`
    : "mini-code — terminal virtual (workspace local). Digite help; para terminal real rode terminal_server.py.");
}
boot();
