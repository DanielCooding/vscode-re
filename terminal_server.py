#!/usr/bin/env python3
"""Servidor local do mini-code: serve app/ e dá terminal de verdade.

    python terminal_server.py                 # http://127.0.0.1:8000 (raiz = esta pasta)
    python terminal_server.py --port 8080 --root C:\\meu\\projeto --open
    MINI_CODE_TOKEN=segredo python terminal_server.py --host 0.0.0.0 --token segredo

Segurança: padrão bind 127.0.0.1 (só este PC). Em host não-local, defina
--token/MINI_CODE_TOKEN; sem token ele sobe em modo demo público (com aviso
no log) — qualquer pessoa com a URL executa comandos neste container.
Comandos executam com os direitos do usuário que rodou o servidor, dentro
da pasta --root. Só biblioteca padrão.
"""
import argparse
import json
import mimetypes
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

SKIP_DIRS = {".git", "node_modules", "__pycache__", ".venv", "venv", "dist", "build", ".idea"}
TEXT_EXTS = {
    ".txt", ".md", ".js", ".mjs", ".ts", ".tsx", ".jsx", ".py", ".html", ".htm",
    ".css", ".scss", ".json", ".java", ".c", ".cc", ".cpp", ".h", ".hpp", ".go",
    ".rs", ".sh", ".ps1", ".bat", ".yml", ".yaml", ".toml", ".ini", ".xml", ".svg", ".csv",
}
MAX_FILES = 400
MAX_FILE_BYTES = 1_000_000
MAX_OUTPUT = 100_000

ROOT = Path.cwd().resolve()
APP_DIR = ROOT / "app"
TOKEN = ""
CORS_ORIGIN = os.environ.get("MINI_CODE_CORS_ORIGIN", "*")
SESSIONS_DIR = Path(tempfile.gettempdir()) / "mini-code-sessions"
SESSION_LOCK = threading.Lock()
SESSION_TTL_SECONDS = 15 * 60
SESSION_MAX_BYTES = 100 * 1024 * 1024
# Modo demo público: sessão nasce só com um index.html "Olá, mundo!" (sem o repo inteiro).
# Liga com MINI_CODE_STARTER=hello (ou automaticamente quando RENDER está presente, como no Render).
_starter_env = os.environ.get("MINI_CODE_STARTER", "").lower()
STARTER_MODE = _starter_env not in ("off", "0") and (_starter_env in ("hello", "demo", "1") or bool(os.environ.get("RENDER")))
STARTER_INDEX_HTML = """<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<title>Olá, mundo!</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #1e1e1e; color: #d4d4d4; font-family: system-ui, sans-serif; }
  main { text-align: center; }
  h1 { font-size: 42px; margin: 0 0 8px; }
  p { color: #9cdcfe; margin: 0; }
</style>
</head>
<body>
<main>
  <h1>Olá, mundo!</h1>
  <p>Edite este arquivo e aperte F5 para ver a pré-visualização.</p>
</main>
<script>
  console.log("Olá a partir do seu navegador!");
</script>
</body>
</html>
"""


def valid_sid(sid):
    return bool(re.fullmatch(r"[a-f0-9]{32}", sid or ""))


def sweep_sessions():
    try:
        SESSIONS_DIR.mkdir(parents=True, exist_ok=True)
        now = time.time()
        for d in SESSIONS_DIR.iterdir():
            try:
                if d.is_dir() and now - d.stat().st_mtime > SESSION_TTL_SECONDS:
                    shutil.rmtree(d, ignore_errors=True)
            except OSError:
                pass
    except OSError:
        pass


def session_root(sid, create=False):
    """Raiz efêmera por sessão (cópia da raiz-base). Sem sid válido, usa a raiz-base."""
    if not valid_sid(sid):
        return ROOT
    dest = SESSIONS_DIR / sid
    with SESSION_LOCK:
        sweep_sessions()
        if not dest.exists():
            if not create:
                return ROOT
            if STARTER_MODE:
                dest.mkdir(parents=True, exist_ok=True)
                (dest / "index.html").write_text(STARTER_INDEX_HTML, encoding="utf-8")
                return dest
            total = 0
            too_big = False
            for dirpath, dirnames, filenames in os.walk(ROOT):
                dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS and not d.startswith(".")]
                for name in filenames:
                    try:
                        total += (Path(dirpath) / name).stat().st_size
                    except OSError:
                        pass
                    if total > SESSION_MAX_BYTES:
                        too_big = True
                        break
                if too_big:
                    break
            if too_big:
                print("AVISO: raiz grande demais para sessão efêmera; usando a raiz-base compartilhada.", file=sys.stderr)
                return ROOT
            shutil.copytree(ROOT, dest, ignore=shutil.ignore_patterns(".git", "node_modules", "__pycache__", ".vercel", "dist"))
        try:
            os.utime(dest, None)
        except OSError:
            pass
        return dest


def delete_session(sid):
    if not valid_sid(sid):
        return False
    dest = SESSIONS_DIR / sid
    with SESSION_LOCK:
        shutil.rmtree(dest, ignore_errors=True)
    return True
EXEC_HITS = {}
EXEC_LOCK = threading.Lock()
DANGEROUS = re.compile(r"\brm\s+-[a-z]*r[a-z]*f?\s+/($|\s)|:\s*\(\s*\)\s*\{|\bmkfs\b|\bdd\s+if=|\b(shutdown|reboot|poweroff)\b|\bchmod\s+-R\s+777\s+/", re.I)


def exec_rate_ok(ip):
    """Máx. 30 comandos/min por IP (proteção do modo demo público)."""
    now = time.time()
    with EXEC_LOCK:
        dq = EXEC_HITS.setdefault(ip, deque())
        while dq and now - dq[0] > 60:
            dq.popleft()
        if len(dq) >= 30:
            return False
        dq.append(now)
        return True


def inside_root(rel, root=None):
    """Resolve rel dentro da raiz (sessão ou base); None se escapar."""
    root = root or ROOT
    target = (root / rel).resolve()
    try:
        target.relative_to(root.resolve())
        return target
    except ValueError:
        return None


def rel_posix(p, root=None):
    return p.resolve().relative_to((root or ROOT).resolve()).as_posix()


def collect_workspace(root=None):
    root = root or ROOT
    files = {}
    dirs = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS and not d.startswith(".")]
        current = Path(dirpath)
        if current != root:
            dirs.append(rel_posix(current, root))
        if len(files) >= MAX_FILES:
            continue
        for name in filenames:
            fp = current / name
            if fp.suffix.lower() not in TEXT_EXTS:
                continue
            try:
                if fp.stat().st_size > MAX_FILE_BYTES:
                    continue
                raw = fp.read_bytes()
                try:
                    text = raw.decode("utf-8-sig")
                except UnicodeDecodeError:
                    # PowerShell grava echo > arquivo em UTF-16LE; aceita p/ o arquivo aparecer no editor
                    try:
                        text = raw.decode("utf-16")
                    except UnicodeDecodeError:
                        text = raw.decode("utf-8", "replace")
                files[rel_posix(fp, root)] = text
            except OSError:
                continue
            if len(files) >= MAX_FILES:
                break
    return {"files": files, "dirs": sorted(dirs), "rootName": root.name}


def run_command(cmd, cwd_rel, timeout, root=None):
    cwd = inside_root(cwd_rel or "", root)
    if cwd is None:
        raise ValueError("cwd fora da raiz")
    timeout = max(1, min(int(timeout or 30), 120))
    if sys.platform.startswith("win"):
        full = "$OutputEncoding=[Console]::OutputEncoding=[Text.Encoding]::UTF8; " + cmd
        argv = ["powershell", "-NoProfile", "-NonInteractive", "-Command", full]
    else:
        argv = ["/bin/sh", "-c", cmd]
    env = dict(os.environ, PYTHONUNBUFFERED="1")
    try:
        p = subprocess.run(argv, cwd=str(cwd), capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=timeout, env=env)
        return p.returncode, p.stdout[-MAX_OUTPUT:], p.stderr[-MAX_OUTPUT:]
    except subprocess.TimeoutExpired as e:
        out = (e.stdout.decode("utf-8", "replace") if isinstance(e.stdout, bytes) else (e.stdout or ""))[-MAX_OUTPUT:]
        return -1, out, f"comando excedeu o timeout de {timeout}s"


class Handler(BaseHTTPRequestHandler):
    server_version = "MiniCode/1.0"

    def log_message(self, fmt, *args):
        pass  # silencioso; o banner inicial basta

    def cors_headers(self):
        self.send_header("Access-Control-Allow-Origin", CORS_ORIGIN)
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Mini-Code-Token, X-Mini-Code-Session")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Access-Control-Max-Age", "86400")

    def do_OPTIONS(self):
        self.send_response(204)
        self.cors_headers()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def send_json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.cors_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def authed(self):
        if not TOKEN:
            return True
        got = self.headers.get("X-Mini-Code-Token", "")
        return secrets.compare_digest(got, TOKEN)

    def request_sid(self, body=None):
        sid = self.headers.get("X-Mini-Code-Session", "")
        if not sid:
            sid = parse_qs(urlparse(self.path).query).get("sid", [""])[0]
        if not sid and isinstance(body, dict):
            sid = str(body.get("sid") or "")
        return sid

    def request_root(self, body=None, create=False):
        return session_root(self.request_sid(body), create=create)

    def read_json(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 2_000_000:
            raise ValueError("payload grande demais")
        raw = self.rfile.read(n) if n else b"{}"
        return json.loads(raw.decode("utf-8") or "{}")

    def do_GET(self):
        path = urlparse(self.path).path
        if path.startswith("/api/"):
            if not self.authed():
                return self.send_json(401, {"error": "token inválido ou ausente"})
            if path == "/api/ping":
                return self.send_json(200, {"ok": True, "mode": "server", "rootName": "mini-code" if STARTER_MODE else ROOT.name})
            if path == "/api/workspace":
                return self.send_json(200, collect_workspace(self.request_root(create=True)))
            return self.send_json(404, {"error": "rota não encontrada"})
        # estático: serve APP_DIR
        rel = unquote(path).lstrip("/")
        if rel in ("", "/"):
            rel = "index.html"
        target = (APP_DIR / rel).resolve()
        try:
            target.relative_to(APP_DIR.resolve())
        except ValueError:
            return self.send_json(403, {"error": "fora do app"})
        if target.is_dir():
            target = target / "index.html"
        if not target.exists() or not target.is_file():
            return self.send_json(404, {"error": "não encontrado"})
        data = target.read_bytes()
        ctype = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        if ctype.startswith("text") or ctype in ("application/javascript", "application/json"):
            ctype += "; charset=utf-8"
        self.send_response(200)
        self.cors_headers()
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        path = urlparse(self.path).path
        if path == "/api/session/delete":
            try:
                body = self.read_json()
            except Exception:
                body = {}
            token_ok = (not TOKEN) or secrets.compare_digest(self.headers.get("X-Mini-Code-Token", ""), TOKEN) or \
                secrets.compare_digest(str(body.get("token") or ""), TOKEN)
            if not token_ok:
                return self.send_json(401, {"error": "token inválido ou ausente"})
            return self.send_json(200, {"ok": True, "deleted": delete_session(self.request_sid(body))})
        if not self.authed():
            return self.send_json(401, {"error": "token inválido ou ausente"})
        try:
            body = self.read_json()
        except Exception as e:
            return self.send_json(400, {"error": f"JSON inválido: {e}"})
        root = self.request_root(body, create=True)
        try:
            if path == "/api/exec":
                cmd = str(body.get("cmd") or "").strip()
                if not cmd or len(cmd) > 4000:
                    return self.send_json(400, {"error": "comando vazio ou longo demais"})
                if DANGEROUS.search(cmd):
                    return self.send_json(403, {"error": "comando destrutivo bloqueado no demo público"})
                if not exec_rate_ok(self.client_address[0]):
                    return self.send_json(429, {"error": "muitos comandos por minuto — espera um pouco"})
                code, out, err = run_command(cmd, str(body.get("cwd") or ""), body.get("timeout", 30), root)
                return self.send_json(200, {"code": code, "stdout": out, "stderr": err})
            if path == "/api/write":
                rel = str(body.get("path") or "")
                content = body.get("content")
                if not rel or not isinstance(content, str):
                    return self.send_json(400, {"error": "path/content obrigatórios"})
                target = inside_root(rel, root)
                if target is None or rel.strip("/") == "":
                    return self.send_json(403, {"error": "path fora da raiz"})
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(content, encoding="utf-8")
                return self.send_json(200, {"ok": True, "path": rel_posix(target, root), "size": target.stat().st_size})
            if path == "/api/mkdir":
                target = inside_root(str(body.get("path") or ""), root)
                if target is None or not str(body.get("path") or "").strip("/"):
                    return self.send_json(403, {"error": "path fora da raiz"})
                target.mkdir(parents=True, exist_ok=True)
                return self.send_json(200, {"ok": True})
            if path == "/api/delete":
                rel = str(body.get("path") or "")
                target = inside_root(rel, root)
                if target is None or not rel.strip("/") or target == root.resolve():
                    return self.send_json(403, {"error": "path fora da raiz"})
                if target.is_dir():
                    shutil.rmtree(target)
                elif target.exists():
                    target.unlink()
                else:
                    return self.send_json(404, {"error": "não encontrado"})
                return self.send_json(200, {"ok": True})
            if path == "/api/move":
                src = inside_root(str(body.get("from") or ""), root)
                dst = inside_root(str(body.get("to") or ""), root)
                if src is None or dst is None or src == root.resolve() or dst.exists():
                    return self.send_json(400, {"error": "origem/destino inválidos (destino já existe?)"})
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(src), str(dst))
                return self.send_json(200, {"ok": True})
            return self.send_json(404, {"error": "rota não encontrada"})
        except ValueError as e:
            return self.send_json(400, {"error": str(e)})
        except Exception as e:
            return self.send_json(500, {"error": f"{type(e).__name__}: {e}"})


def main():
    global ROOT, APP_DIR, TOKEN
    ap = argparse.ArgumentParser(description="mini-code: editor web + terminal local")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8000")),
                    help="padrão: $PORT (Railway/Render/Fly) ou 8000")
    ap.add_argument("--root", default=str(Path(__file__).resolve().parent),
                    help="pasta do projeto (workspace + cwd do terminal)")
    ap.add_argument("--app", default=None, help="pasta do app/ a servir (padrão: <raiz>/app)")
    ap.add_argument("--token", default=os.environ.get("MINI_CODE_TOKEN", ""))
    ap.add_argument("--open", action="store_true", help="abrir o navegador")
    args = ap.parse_args()

    ROOT = Path(args.root).resolve()
    APP_DIR = Path(args.app).resolve() if args.app else ROOT / "app"
    TOKEN = args.token or ""
    loopback = args.host in ("127.0.0.1", "localhost", "::1")
    if not loopback and not TOKEN:
        # Modo demo público intencional (ex.: terminal liberado no Render):
        # sobe sem token, mas avisa alto no log. Para proteger, defina MINI_CODE_TOKEN.
        print("AVISO DE SEGURANCA: sem token em host publico — qualquer pessoa com esta URL pode executar comandos neste container.", file=sys.stderr)
    if not (APP_DIR / "index.html").exists():
        ap.error(f"app não encontrado em {APP_DIR} (esperado <raiz>/app/index.html)")

    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    url = f"http://{args.host}:{args.port}/"
    print(f"mini-code em {url}")
    print(f"  workspace/terminal: {ROOT}")
    print(f"  app: {APP_DIR}")
    print(f"  token: {'ligado' if TOKEN else 'desligado (só localhost)'}")
    print("  Ctrl+C para parar.")
    if args.open:
        import webbrowser
        webbrowser.open(url)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nencerrado")
        srv.shutdown()


if __name__ == "__main__":
    main()
