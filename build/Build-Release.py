#!/usr/bin/env python3
"""Build Setup (Inno Setup), MSI (WiX), Portable and Source artifacts from one tree.

The release version is read from VERSION. Runtime packages contain only the
allow-listed production payload. The source ZIP contains the auditable project
sources and build/test tooling, never historical downloads or generated output.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import tempfile
import uuid
import zipfile
from pathlib import Path, PurePosixPath

FIXED_DT = (2026, 1, 1, 0, 0, 0)
RUNTIME_ROOT_FILES = (
    "SQLBackupAndFTP-AutoRunner.exe",
    "README.md",
    "CHANGELOG.md",
    "VERSION",
    "RELEASE_CHANNEL",
    "LICENSE",
    "SECURITY.md",
    "SUPPORT.md",
)
RUNTIME_FILES = (
    "assets/AutoRunner.ico",
    "assets/AutoRunner.png",
    "modules/AutoRunner.Core.psm1",
    "scripts/Install-SQLBackupAndFTP-Auto.ps1",
    "scripts/Uninstall-SQLBackupAndFTP-Auto.ps1",
    "scripts/Manager.ps1",
    "scripts/Run-SQLBackupAndFTPJob.ps1",
    "scripts/Export-Diagnostics.ps1",
    "scripts/Update-AutoRunner.ps1",
    "scripts/Check-Updates.ps1",
    "agent/remote-control/AutoRunner.RemoteAgent.ps1",
    "agent/remote-control/AutoRunner.RemoteAgent.psm1",
    "agent/remote-control/README.md",
)
SOURCE_ROOT_FILES = (
    ".gitattributes",
    ".gitignore",
    ".dockerignore",
    "BUILDING.md",
    "CHANGELOG.md",
    "LICENSE",
    "README.md",
    "SECURITY.md",
    "SUPPORT.md",
    "VERSION",
    "RELEASE_CHANNEL",
    "package.json",
    "package-lock.json",
    ".npmrc",
    "vercel.json",
    "tsconfig.json",
)
SOURCE_DIRS = (".github", "api", "agent", "apps", "assets", "build", "contracts", "deploy", "docs", "installer", "modules", "native", "scripts", "services", "tests")
CONTROL_PLANE_ROOT_FILES = {
    ".dockerignore", ".npmrc", "LICENSE", "README.md", "RELEASE_CHANNEL", "VERSION",
    "package.json", "package-lock.json", "tsconfig.json", "vercel.json",
}
CONTROL_PLANE_DIRS = ("api/", "apps/", "assets/", "contracts/", "deploy/", "docs/", "services/")
SOURCE_EXCLUDED_NAMES = {
    "SQLBackupAndFTP-AutoRunner.exe",
}
SOURCE_EXCLUDED_DIRS = {
    "__pycache__",
    "test-results",
    "qa-output",
    "dist",
    "backups",
    "node_modules",
    ".next",
    ".vercel",
    ".turbo",
    "coverage",
}
SOURCE_EXCLUDED_SUFFIXES = {
    ".lib",
    ".obj",
    ".pdb",
    ".pyc",
    ".log",
    ".tmp",
    ".bak",
    ".dump",
    ".pfx",
    ".p12",
    ".pem",
    ".key",
    ".jks",
    ".keystore",
}


def read_version(root: Path) -> str:
    value = (root / "VERSION").read_text(encoding="utf-8-sig").strip()
    parts = value.split(".")
    if len(parts) != 3 or any(not part.isdigit() for part in parts):
        raise ValueError(f"VERSION inválida: {value!r}")
    return value


def read_release_channel(root: Path) -> str:
    path = root / "RELEASE_CHANNEL"
    value = path.read_text(encoding="utf-8-sig").strip() if path.exists() else "Stable"
    if not re.fullmatch(r"(?:Stable|RC|Beta|Alpha)", value, re.I):
        raise ValueError(f"RELEASE_CHANNEL inválido: {value!r}")
    canonical = {"stable":"Stable","rc":"RC","beta":"Beta","alpha":"Alpha"}
    return canonical[value.casefold()]


def release_label(version: str, channel: str) -> str:
    return version if channel == "Stable" else f"{version}-{channel}"


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest().upper()


WINDOWS_RESERVED = re.compile(r"^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$", re.I)
WINDOWS_INVALID = set('<>:"|?*')

def validate_relative(name: str) -> str:
    normalized = name.replace("\\", "/")
    path = PurePosixPath(normalized)
    if path.is_absolute() or not path.parts or re.match(r"^[A-Za-z]:", normalized) or ".." in path.parts:
        raise ValueError(f"Caminho relativo inseguro: {name!r}")
    if any(part in ("", ".") for part in path.parts):
        raise ValueError(f"Caminho relativo inválido: {name!r}")
    for part in path.parts:
        if part.endswith((".", " ")) or any(ch in WINDOWS_INVALID for ch in part):
            raise ValueError(f"Nome incompatível com Windows: {name!r}")
        if WINDOWS_RESERVED.fullmatch(part.split(".", 1)[0]):
            raise ValueError(f"Nome de dispositivo Windows recusado: {name!r}")
    return path.as_posix()


def is_reparse_point(path: Path) -> bool:
    try:
        st = os.lstat(path)
    except FileNotFoundError:
        return False
    if stat.S_ISLNK(st.st_mode):
        return True
    reparse_flag = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)
    return bool(getattr(st, "st_file_attributes", 0) & reparse_flag)


def assert_no_reparse_point(path: Path, stop_at: Path) -> None:
    current = Path(os.path.abspath(path))
    stop = Path(os.path.abspath(stop_at))
    while True:
        if is_reparse_point(current):
            raise ValueError(f"Reparse point ou link simbólico recusado: {current}")
        if current == stop or current.parent == current:
            break
        current = current.parent


def is_excluded_env_file(name: str) -> bool:
    lower = name.casefold()
    return lower == ".env" or (lower.startswith(".env.") and lower != ".env.example")


def ensure_unique(entries: list[tuple[str, Path]], root: Path) -> list[tuple[str, Path]]:
    seen: set[str] = set()
    result: list[tuple[str, Path]] = []
    for rel, source in sorted(entries, key=lambda item: item[0].casefold()):
        rel = validate_relative(rel)
        key = rel.casefold()
        if key in seen:
            raise ValueError(f"Caminho duplicado por caixa: {rel}")
        seen.add(key)
        assert_no_reparse_point(source, root)
        if not source.is_file():
            raise FileNotFoundError(source)
        result.append((rel, source))
    return result


def collect_runtime(root: Path) -> list[tuple[str, Path]]:
    assert_no_reparse_point(root, root)
    entries: list[tuple[str, Path]] = []
    for rel in (*RUNTIME_ROOT_FILES, *RUNTIME_FILES):
        entries.append((rel, root / rel))
    docs_dir = root / "docs"
    assert_no_reparse_point(docs_dir, root)
    for source in sorted(docs_dir.glob("*.md"), key=lambda path: path.name.casefold()):
        if is_reparse_point(source):
            raise ValueError(f"Link simbólico ou reparse point recusado: {source}")
        if source.is_file():
            entries.append((source.relative_to(root).as_posix(), source))
    return ensure_unique(entries, root)


def collect_source(root: Path) -> list[tuple[str, Path]]:
    assert_no_reparse_point(root, root)
    entries: list[tuple[str, Path]] = []
    for rel in SOURCE_ROOT_FILES:
        path = root / rel
        if is_reparse_point(path):
            raise ValueError(f"Link simbólico ou reparse point recusado: {path}")
        if path.is_file():
            entries.append((rel, path))
    for directory in SOURCE_DIRS:
        base = root / directory
        if not base.is_dir():
            raise FileNotFoundError(f"Diretório-fonte obrigatório ausente: {base}")
        assert_no_reparse_point(base, root)
        for dirpath, dirnames, filenames in os.walk(base, topdown=True, followlinks=False):
            dirpath_p = Path(dirpath)
            if is_reparse_point(dirpath_p):
                raise ValueError(f"Reparse point ou link simbólico recusado: {dirpath_p}")
            kept_dirs: list[str] = []
            for dname in sorted(dirnames, key=str.casefold):
                dpath = dirpath_p / dname
                if is_reparse_point(dpath):
                    raise ValueError(f"Reparse point ou link simbólico recusado: {dpath}")
                if dname.casefold() in SOURCE_EXCLUDED_DIRS:
                    continue
                kept_dirs.append(dname)
            dirnames[:] = kept_dirs
            for fname in sorted(filenames, key=str.casefold):
                source = dirpath_p / fname
                rel_path = source.relative_to(root)
                rel_parts = rel_path.parts
                rel = rel_path.as_posix()
                if source.name in SOURCE_EXCLUDED_NAMES or source.suffix.casefold() in SOURCE_EXCLUDED_SUFFIXES:
                    continue
                if is_excluded_env_file(source.name):
                    continue
                if any(part.casefold() in SOURCE_EXCLUDED_DIRS for part in rel_parts):
                    continue
                if rel.casefold().startswith("deploy/backups/"):
                    continue
                if is_reparse_point(source):
                    raise ValueError(f"Reparse point ou link simbólico recusado: {source}")
                if not source.is_file():
                    continue
                entries.append((rel, source))
    return ensure_unique(entries, root)


def write_checksum_inventory(stage: Path, file_name: str) -> dict[str, str]:
    inventory: dict[str, str] = {}
    for source in sorted((p for p in stage.rglob("*") if p.is_file()), key=lambda p: p.relative_to(stage).as_posix().casefold()):
        rel = source.relative_to(stage).as_posix()
        if rel.casefold() == file_name.casefold():
            continue
        inventory[rel] = sha256(source)
    lines = [f"{inventory[rel]} *{rel}" for rel in sorted(inventory, key=str.casefold)]
    (stage / file_name).write_text("\r\n".join(lines) + "\r\n", encoding="utf-8", newline="")
    return inventory


def stage_entries(entries: list[tuple[str, Path]], stage: Path, checksum_name: str) -> dict[str, str]:
    for rel, source in entries:
        target = stage / Path(rel)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
    return write_checksum_inventory(stage, checksum_name)


def make_zip(source: Path, output: Path, prefix: str = "") -> None:
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = output.with_suffix(output.suffix + ".tmp")
    temporary.unlink(missing_ok=True)
    files = sorted((path for path in source.rglob("*") if path.is_file()), key=lambda path: path.relative_to(source).as_posix().casefold())
    with zipfile.ZipFile(temporary, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9, strict_timestamps=True) as archive:
        for path in files:
            rel = path.relative_to(source).as_posix()
            member = validate_relative(f"{prefix}/{rel}" if prefix else rel)
            info = zipfile.ZipInfo(member, FIXED_DT)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 0
            info.external_attr = 0o100644 << 16
            info.flag_bits |= 0x800
            archive.writestr(info, path.read_bytes(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    os.replace(temporary, output)


def verify_inventory_zip(zip_path: Path, checksum_name: str, prefix: str = "") -> dict[str, object]:
    issues: list[str] = []
    seen: set[str] = set()
    with zipfile.ZipFile(zip_path) as archive:
        infos = archive.infolist()
        files = {info.filename: archive.read(info) for info in infos if not info.is_dir()}
        for info in infos:
            try:
                rel = validate_relative(info.filename)
            except ValueError as exc:
                issues.append(str(exc))
                continue
            key = rel.casefold()
            if key in seen:
                issues.append(f"Caminho ZIP duplicado: {rel}")
            seen.add(key)
        root = prefix.strip("/")
        inventory_member = f"{root}/{checksum_name}" if root else checksum_name
        if inventory_member not in files:
            issues.append(f"Inventário ausente: {inventory_member}")
            return {"valid": False, "issues": issues, "entries": len(infos)}
        declared: dict[str, str] = {}
        for raw in files[inventory_member].decode("utf-8-sig").splitlines():
            if not raw.strip():
                continue
            try:
                expected, rel = raw.split(maxsplit=1)
                rel = validate_relative(rel.lstrip("*"))
                if len(expected) != 64 or any(ch not in "0123456789ABCDEFabcdef" for ch in expected):
                    raise ValueError
            except Exception:
                issues.append(f"Linha inválida no inventário: {raw}")
                continue
            key = rel.casefold()
            if key in declared:
                issues.append(f"Declaração duplicada: {rel}")
            declared[key] = expected.upper()
            member = f"{root}/{rel}" if root else rel
            if member not in files:
                issues.append(f"Arquivo declarado ausente: {member}")
            elif hashlib.sha256(files[member]).hexdigest().upper() != expected.upper():
                issues.append(f"Hash divergente: {member}")
        actual: set[str] = set()
        for member in files:
            if member.casefold() == inventory_member.casefold():
                continue
            if root:
                if not member.startswith(root + "/"):
                    issues.append(f"Arquivo fora da raiz: {member}")
                    continue
                rel = member[len(root) + 1 :]
            else:
                rel = member
            actual.add(rel.casefold())
        injected = sorted(actual - set(declared))
        if injected:
            issues.extend(f"Arquivo não declarado: {name}" for name in injected)
    return {"valid": not issues, "issues": issues, "entries": len(infos), "declared": len(declared)}


def add_external_hash(artifact: Path) -> tuple[str, Path]:
    digest = sha256(artifact)
    hash_path = artifact.with_suffix(artifact.suffix + ".sha256.txt")
    hash_path.write_text(f"{digest} *{artifact.name}\r\n", encoding="utf-8", newline="")
    return digest, hash_path


def find_iscc() -> str:
    candidates = [os.environ.get("ISCC", ""), shutil.which("ISCC.exe") or ""]
    for variable in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"):
        base = os.environ.get(variable)
        if base:
            candidates.append(str(Path(base) / ("Programs" if variable == "LOCALAPPDATA" else "") / "Inno Setup 6" / "ISCC.exe"))
    for candidate in candidates:
        if candidate and Path(candidate).is_file():
            return candidate
    raise SystemExit("ISCC.exe (Inno Setup 6.7 ou mais novo) não encontrado. Instale o Inno Setup ou defina a variável ISCC.")


def msi_product_code(label: str) -> str:
    # The seed keeps the legacy 'Alpha Software' text so rebuilt versions keep their ProductCode.
    raw = bytearray(hashlib.sha256(f"Alpha Software|SQLBackupAndFTP AutoRunner|{label}".encode()).digest()[:16])
    raw[6] = (raw[6] & 0x0F) | 0x50
    raw[8] = (raw[8] & 0x3F) | 0x80
    return "{" + str(uuid.UUID(bytes_le=bytes(raw))).upper() + "}"


def write_installed_manifest(stage: Path, version: str) -> None:
    files = [
        {"Path": path.relative_to(stage).as_posix(), "Sha256": sha256(path), "Length": path.stat().st_size}
        for path in sorted((p for p in stage.rglob("*") if p.is_file()), key=lambda p: p.relative_to(stage).as_posix().casefold())
    ]
    document = {"Product": "SQLBackupAndFTP AutoRunner", "Version": version, "Files": files}
    (stage / "manifest.json").write_text(json.dumps(document, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


def build(root: Path, output: Path) -> dict[str, object]:
    root = root.resolve()
    output = output.resolve()
    version = read_version(root)
    channel = read_release_channel(root)
    label = release_label(version, channel)
    launcher = root / "SQLBackupAndFTP-AutoRunner.exe"
    assert_no_reparse_point(launcher, root)
    if not launcher.is_file() or launcher.read_bytes()[:2] != b"MZ":
        raise FileNotFoundError(f"Binário nativo ausente ou inválido: {launcher}")
    iscc = find_iscc()
    wix = shutil.which("wix")
    if not wix:
        raise SystemExit("WiX 5 não encontrado. Instale com: dotnet tool install --global wix --version 5.0.2")
    output.mkdir(parents=True, exist_ok=True)
    manifest: dict[str, object] = {
        "product": "SQLBackupAndFTP AutoRunner",
        "version": version,
        "releaseChannel": channel,
        "displayVersion": version if channel == "Stable" else f"{version} {channel}",
        "tag": f"v{label}",
        "sourceCommit": os.environ.get("GITHUB_SHA", "local-uncommitted"),
        "files": {},
    }
    with tempfile.TemporaryDirectory(prefix="AlphaAutoRunnerBuild-") as temporary_name:
        temporary = Path(temporary_name)
        runtime_stage = temporary / "runtime"
        runtime_stage.mkdir()
        runtime_inventory = stage_entries(collect_runtime(root), runtime_stage, "SHA256SUMS.txt")

        # The installed tree is validated by manifest.json: the installer adds its own
        # files to that folder, so the strict package inventory cannot be used there.
        setup_stage = temporary / "setup"
        shutil.copytree(runtime_stage, setup_stage)
        (setup_stage / "SHA256SUMS.txt").unlink()
        write_installed_manifest(setup_stage, version)
        setup = output / f"SQLBackupAndFTP-AutoRunner-Setup-v{label}.exe"
        subprocess.run(
            [
                iscc,
                "/Qp",
                f"/DAppVersion={version}",
                f"/DStage={setup_stage}",
                f"/DOutputDir={output}",
                f"/DOutputName={setup.stem}",
                str(root / "installer" / "AutoRunner.iss"),
            ],
            check=True,
        )

        msi = output / f"SQLBackupAndFTP-AutoRunner-v{label}-x64.msi"
        subprocess.run(
            [
                wix,
                "build",
                "-arch",
                "x64",
                "-pdbtype",
                "none",
                "-d",
                f"AppVersion={version}",
                "-d",
                f"ProductCode={msi_product_code(label)}",
                "-d",
                f"Stage={setup_stage}",
                str(root / "installer" / "AutoRunner.wxs"),
                "-o",
                str(msi),
            ],
            check=True,
        )

        portable_root_name = f"SQLBackupAndFTP-AutoRunner-v{label}"
        portable_root = temporary / portable_root_name
        shutil.copytree(runtime_stage, portable_root)
        portable = output / f"SQLBackupAndFTP-AutoRunner-v{label}-Portable.zip"
        make_zip(portable_root, portable, portable_root_name)
        portable_check = verify_inventory_zip(portable, "SHA256SUMS.txt", portable_root_name)
        if not portable_check["valid"]:
            raise RuntimeError(f"Portable inválido: {portable_check['issues']}")

        source_root_name = f"SQLBackupAndFTP-AutoRunner-v{label}-Source"
        source_root = temporary / source_root_name
        source_root.mkdir()
        source_inventory = stage_entries(collect_source(root), source_root, "SOURCE-SHA256SUMS.txt")
        source = output / f"SQLBackupAndFTP-AutoRunner-v{label}-Source.zip"
        make_zip(source_root, source, source_root_name)
        source_check = verify_inventory_zip(source, "SOURCE-SHA256SUMS.txt", source_root_name)
        if not source_check["valid"]:
            raise RuntimeError(f"Source inválido: {source_check['issues']}")

        control_plane_root = temporary / "control-plane"
        control_plane_root.mkdir()
        for rel, path in collect_source(root):
            if rel in CONTROL_PLANE_ROOT_FILES or rel.startswith(CONTROL_PLANE_DIRS):
                target = control_plane_root / rel
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(path, target)
        control_plane = output / f"SQLBackupAndFTP-AutoRunner-v{label}-ControlPlane.zip"
        make_zip(control_plane_root, control_plane)

        for artifact, kind in ((setup, "setup"), (msi, "msi"), (portable, "portable"), (source, "source"), (control_plane, "control-plane")):
            digest, hash_file = add_external_hash(artifact)
            manifest["files"][artifact.name] = {
                "kind": kind,
                "sha256": digest,
                "size": artifact.stat().st_size,
                "hashFile": hash_file.name,
            }
        manifest["payload"] = {
            "files": len(runtime_inventory),
            "launcherSha256": sha256(launcher),
        }
        manifest["source"] = {"files": len(source_inventory)}

    manifest_path = output / "RELEASE-MANIFEST.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    inventory_lines = [f"{entry['sha256']} *{name}" for name, entry in sorted(manifest["files"].items(), key=lambda item: item[0].casefold())]
    (output / "SHA256SUMS.txt").write_text("\r\n".join(inventory_lines) + "\r\n", encoding="utf-8", newline="")
    return manifest


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--output", type=Path, default=Path("dist"))
    args = parser.parse_args()
    root = args.root.resolve()
    output = args.output if args.output.is_absolute() else root / args.output
    manifest = build(root, output)
    print(json.dumps(manifest, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
