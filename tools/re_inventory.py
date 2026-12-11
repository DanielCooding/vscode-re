#!/usr/bin/env python3
"""Inventário de engenharia reversa do VS Code instalado — só stdlib.

Uso:
    python tools/re_inventory.py                 # detecta a instalação e imprime o resumo
    python tools/re_inventory.py --json          # JSON completo na saída
    python tools/re_inventory.py --out evidence/inventory.json
    python tools/re_inventory.py --root "C:\\caminho\\Microsoft VS Code" --hash-exe

O que ele lê (sem executar o binário): cabeçalho PE do Code.exe, product.json,
package.json, o cabeçalho do ASAR, a árvore de out/ e os package.json das
extensões built-in. Exit codes: 0=ok, 2=instalação não encontrada, 3=parcial.
"""
import argparse
import hashlib
import json
import os
import struct
import sys
from pathlib import Path


def find_root(explicit=None):
    candidates = []
    if explicit:
        candidates.append(Path(explicit))
    local = os.environ.get("LOCALAPPDATA", "")
    prog = os.environ.get("ProgramFiles", r"C:\Program Files")
    prog86 = os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")
    mac = Path.home() / "Applications" / "Visual Studio Code.app"
    candidates += [
        Path(local) / "Programs" / "Microsoft VS Code",
        Path(prog) / "Microsoft VS Code",
        Path(prog86) / "Microsoft VS Code",
        Path("/usr/share/code"),
        mac,
    ]
    for c in candidates:
        if (c / "resources" / "app" / "product.json").exists() or \
           (c / "Resources" / "app" / "product.json").exists() or \
           list(c.glob("*/resources/app/product.json")):
            return c
    return None


def app_dir(root):
    direct = root / "resources" / "app"
    if direct.exists():
        return direct.parent.parent, direct  # (install_dir, app)
    # Windows: Code.exe ao lado de <commit>/resources/app
    for pj in sorted(root.glob("*/resources/app/product.json")):
        return pj.parents[3], pj.parent
    mac_app = root / "Contents" / "Resources" / "app"
    if mac_app.exists():
        return root, mac_app
    return root, direct


def parse_pe(path):
    with open(path, "rb") as f:
        data = f.read(4096)
        f.seek(0, 2)
        size = f.tell()
    if len(data) < 0x40 or data[:2] != b"MZ":
        return {"error": "MZ não encontrado"}
    pe_off = struct.unpack_from("<I", data, 0x3C)[0]
    if data[pe_off:pe_off + 4] != b"PE\x00\x00":
        return {"error": "PE\\0\\0 não encontrado"}
    machine, nsec, ts, _sym, _nsym, optsz, chars = struct.unpack_from("<HHIIIHH", data, pe_off + 4)
    magic = struct.unpack_from("<H", data, pe_off + 24)[0]
    sections = []
    sec_off = pe_off + 24 + optsz
    blob = data[sec_off:sec_off + 40 * nsec]
    for i in range(nsec):
        s = blob[i * 40:(i + 1) * 40]
        if len(s) < 40:
            break
        name = s[:8].split(b"\x00")[0].decode("ascii", "replace")
        vs, va, rawsz, rawptr = struct.unpack_from("<IIII", s, 8)
        sections.append({"name": name, "virtual_size": vs,
                         "virtual_address": hex(va), "raw_size": rawsz})
    return {
        "file_size": size,
        "machine": hex(machine),
        "arch": "x64" if machine == 0x8664 else "x86" if machine == 0x14C else "outra",
        "optional_header_magic": hex(magic),
        "format": "PE32+" if magic == 0x20B else "PE32" if magic == 0x10B else "desconhecido",
        "sections_count": nsec,
        "characteristics": hex(chars),
        "linker_timestamp_raw": ts,
        "sections": sections,
    }


def sha256_stream(path, chunk=1024 * 1024):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(chunk), b""):
            h.update(block)
    return h.hexdigest().upper()


def asar_header(path):
    with open(path, "rb") as f:
        head = f.read(16)
    if len(head) < 16:
        return {"error": "arquivo menor que o cabeçalho ASAR"}
    a, b, c, d = struct.unpack("<IIII", head)
    return {"size_pickle": a, "header_pickle_size": b,
            "header_string_length": c, "header_payload_length": d,
            "file_size": path.stat().st_size}


def main():
    ap = argparse.ArgumentParser(description="Inventário RE do VS Code instalado (stdlib, read-only)")
    ap.add_argument("--root", help="raiz da instalação (pasta 'Microsoft VS Code'); padrão: detectar")
    ap.add_argument("--out", help="gravar o JSON neste caminho")
    ap.add_argument("--json", action="store_true", help="imprimir JSON em vez do resumo")
    ap.add_argument("--hash-exe", action="store_true", help="incluir SHA-256 do Code.exe (lento em disco grande)")
    ap.add_argument("-v", "--verbose", action="store_true")
    args = ap.parse_args()

    root = find_root(args.root)
    if root is None:
        print("ERRO: instalação do VS Code não encontrada. Use --root <pasta>.", file=sys.stderr)
        return 2
    install_dir, app = app_dir(root)
    partial = False

    def load_json(p):
        nonlocal partial
        if p.exists():
            return json.loads(p.read_text(encoding="utf-8"))
        partial = True
        return {}

    product = load_json(app / "product.json")
    package = load_json(app / "package.json")
    exe = install_dir / "Code.exe"
    if not exe.exists():  # macOS/Linux variam; mantém parcial honesto
        exe = next(install_dir.rglob("Code"), install_dir / "Code") \
            if install_dir.exists() else exe
        partial = partial or not exe.exists()

    version_file = install_dir / "version"
    if not version_file.exists():
        for cand in (app.parent.parent / "version", install_dir.glob("*/version")):
            if isinstance(cand, Path) and cand.exists():
                version_file = cand
                break

    extensions = []
    ext_dir = app / "extensions"
    if ext_dir.exists():
        for pj in sorted(ext_dir.glob("*/package.json")):
            try:
                j = json.loads(pj.read_text(encoding="utf-8"))
            except Exception as e:
                extensions.append({"folder": pj.parent.name, "error": str(e)})
                continue
            extensions.append({
                "folder": pj.parent.name,
                "name": j.get("name"), "publisher": j.get("publisher"),
                "version": j.get("version"), "main": j.get("main"),
                "engines": j.get("engines"),
                "activation_events": j.get("activationEvents"),
                "contributes": sorted((j.get("contributes") or {}).keys()),
            })
    else:
        partial = True

    out_sizes = {}
    out_dir = app / "out"
    if out_dir.exists():
        for name in ("main.js", "mainImpl.js", "bootstrap-fork.js", "cli.js",
                     "vs/workbench/workbench.desktop.main.js",
                     "vs/workbench/workbench.desktop.main.css",
                     "vs/sessions/sessions.desktop.main.js"):
            f = out_dir / name
            if f.exists():
                out_sizes[name] = f.stat().st_size
    else:
        partial = True

    result = {
        "install_dir": str(install_dir),
        "app_dir": str(app),
        "product": {k: product.get(k) for k in
                    ("nameLong", "applicationName", "version", "commit", "date",
                     "quality", "licenseName", "urlProtocol", "dataFolderName",
                     "win32x64AppId") if k in product},
        "product_keys_count": len(product),
        "built_in_extensions_product_json_count": len(product.get("builtInExtensions") or []),
        "package_main": package.get("main"),
        "electron_file_version_reading": version_file.read_text(encoding="utf-8", errors="replace").strip()
            if isinstance(version_file, Path) and version_file.exists() else None,
        "exe": str(exe),
        "pe": parse_pe(exe) if exe.exists() and exe.suffix.lower() == ".exe" else {"note": "binário não-PE ou ausente nesta plataforma"},
        "node_modules_asar": asar_header(app / "node_modules.asar") if (app / "node_modules.asar").exists() else {"error": "ausente"},
        "out_entry_sizes": out_sizes,
        "extensions_built_in": extensions,
        "extensions_count": len(extensions),
    }
    if args.hash_exe and exe.exists():
        result["exe_sha256"] = sha256_stream(exe)
        exe_size = exe.stat().st_size
        result["exe_size"] = exe_size

    if args.out:
        outp = Path(args.out)
        outp.parent.mkdir(parents=True, exist_ok=True)
        outp.write_text(json.dumps(result, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"gravado: {outp}", file=sys.stderr)

    if args.json:
        print(json.dumps(result, indent=2, ensure_ascii=False))
    else:
        p = result["product"]
        print(f"VS Code {p.get('version')} ({p.get('nameLong')}) commit={p.get('commit')}")
        print(f"data={p.get('date')} quality={p.get('quality')} license={p.get('licenseName')}")
        print(f"install={install_dir}")
        pe = result["pe"]
        if "machine" in pe:
            print(f"PE: {pe['format']} {pe['arch']} machine={pe['machine']} sections={pe['sections_count']} "
                  f"tamanho={pe['file_size']} bytes")
        print(f"ASAR: {result['node_modules_asar']}")
        print(f"extensões built-in em disco: {len(extensions)} "
              f"(product.json declara {result['built_in_extensions_product_json_count']})")
        if args.verbose:
            for e in extensions:
                print(f"  {e.get('folder')}: {e.get('publisher')}.{e.get('name')} main={e.get('main')}")
        for k, v in out_sizes.items():
            print(f"  out/{k}: {v} bytes")
        if "exe_sha256" in result:
            print(f"SHA-256 Code.exe: {result['exe_sha256']}")
        if partial:
            print("AVISO: inventário parcial (algo ausente nesta instalação).", file=sys.stderr)
    return 3 if partial else 0


if __name__ == "__main__":
    sys.exit(main())
