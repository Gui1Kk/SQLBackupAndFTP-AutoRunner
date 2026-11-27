#!/usr/bin/env python3
"""Build reproducible x64 native launchers without a Visual Studio CRT dependency."""
from __future__ import annotations

import argparse
import re
import shutil
import struct
import subprocess
import tempfile
from pathlib import Path


def run(args: list[str], cwd: Path) -> None:
    subprocess.run(args, cwd=cwd, check=True)


def align4(data: bytes) -> bytes:
    return data + b"\0" * ((-len(data)) % 4)


def res_entry(type_id: int, name_id: int, payload: bytes, lang: int = 0x409, memory: int = 0x1030) -> bytes:
    header = struct.pack("<HHHH", 0xFFFF, type_id, 0xFFFF, name_id)
    header = align4(header) + struct.pack("<IHHII", 0, memory, lang, 0, 0)
    return struct.pack("<II", len(payload), 8 + len(header)) + header + align4(payload)


def read_version_info(root: Path) -> tuple[str, str]:
    version = (root / "VERSION").read_text(encoding="utf-8-sig").strip()
    parts = version.split(".")
    if len(parts) != 3 or any(not part.isdigit() for part in parts):
        raise ValueError(f"VERSION inválida: {version!r}")
    channel_path = root / "RELEASE_CHANNEL"
    channel_raw = channel_path.read_text(encoding="utf-8-sig").strip() if channel_path.is_file() else "Stable"
    canonical = {"stable": "Stable", "rc": "RC", "beta": "Beta", "alpha": "Alpha"}
    if not re.fullmatch(r"(?:Stable|RC|Beta|Alpha)", channel_raw, re.I):
        raise ValueError(f"RELEASE_CHANNEL inválido: {channel_raw!r}")
    return version, canonical[channel_raw.casefold()]


def ver_node(
    key: str,
    value: bytes,
    w_type: int,
    children: list[bytes] | tuple[bytes, ...] = (),
    value_len: int | None = None,
) -> bytes:
    key_bytes = key.encode("utf-16-le") + b"\x00\x00"
    w_value_len = len(value) if value_len is None else value_len
    head = bytearray(struct.pack("<HHH", 0, w_value_len, w_type) + key_bytes)
    while len(head) % 4:
        head.append(0)
    body = bytearray(head)
    if value:
        body.extend(value)
    if children:
        for child in children:
            while len(body) % 4:
                body.append(0)
            body.extend(child)
    struct.pack_into("<H", body, 0, len(body))
    return bytes(body)


def build_vs_version_info(version: str, channel: str, description: str, filename: str) -> bytes:
    major, minor, patch = (int(part) for part in version.split("."))
    file_version_str = f"{major}.{minor}.{patch}.0"
    product_version_str = version if channel == "Stable" else f"{version}-{channel}"
    file_flags = 0x02 if channel != "Stable" else 0x00
    fixed = struct.pack(
        "<13I",
        0xFEEF04BD,
        0x00010000,
        (major << 16) | minor,
        (patch << 16) | 0,
        (major << 16) | minor,
        (patch << 16) | 0,
        0x3F,
        file_flags,
        0x00040004,
        0x00000001,
        0,
        0,
        0,
    )
    strings = [
        ("CompanyName", "Guilherme Gonçalves Dalanhol"),
        ("FileDescription", description),
        ("FileVersion", file_version_str),
        ("InternalName", filename),
        ("LegalCopyright", "Copyright (C) 2026 Guilherme Gonçalves Dalanhol"),
        ("OriginalFilename", filename),
        ("ProductName", "SQLBackupAndFTP AutoRunner"),
        ("ProductVersion", product_version_str),
    ]
    string_nodes = []
    for k, v in strings:
        encoded = v.encode("utf-16-le") + b"\x00\x00"
        string_nodes.append(ver_node(k, encoded, 1, value_len=len(encoded) // 2))
    string_table = ver_node("040904B0", b"", 1, string_nodes, value_len=0)
    string_file_info = ver_node("StringFileInfo", b"", 1, [string_table], value_len=0)
    var_node = ver_node("Translation", struct.pack("<HH", 0x0409, 0x04B0), 0, value_len=4)
    var_file_info = ver_node("VarFileInfo", b"", 1, [var_node], value_len=0)
    return ver_node("VS_VERSION_INFO", fixed, 0, [string_file_info, var_file_info], value_len=len(fixed))


def make_version_res(version: str, channel: str, description: str, filename: str, output: Path) -> None:
    payload = build_vs_version_info(version, channel, description, filename)
    result = bytearray(res_entry(0, 0, b"", lang=0, memory=0))
    result += res_entry(16, 1, payload, lang=0x0409, memory=0x0030)
    output.write_bytes(result)


def make_icon_res(ico: Path, output: Path) -> None:
    data = ico.read_bytes()
    if len(data) < 6:
        raise ValueError("ICO header truncated")
    reserved, kind, count = struct.unpack_from("<HHH", data, 0)
    if reserved != 0 or kind != 1 or not 1 <= count <= 256:
        raise ValueError("Invalid ICO file")
    if 6 + count * 16 > len(data):
        raise ValueError("ICO directory truncated")
    images = []
    for index in range(count):
        off = 6 + index * 16
        width, height, colors, reserved_byte, planes, bpp, size, image_offset = struct.unpack_from("<BBBBHHII", data, off)
        if size < 1 or image_offset > len(data) or size > len(data) - image_offset:
            raise ValueError("Truncated ICO image")
        images.append((width, height, colors, reserved_byte, planes, bpp, size, data[image_offset : image_offset + size]))
    result = bytearray(res_entry(0, 0, b"", lang=0, memory=0))
    for resource_id, image in enumerate(images, 1):
        result += res_entry(3, resource_id, image[-1])
    group = struct.pack("<HHH", 0, 1, len(images))
    for resource_id, image in enumerate(images, 1):
        width, height, colors, reserved_byte, planes, bpp, size, _ = image
        group += struct.pack("<BBBBHHIH", width, height, colors, reserved_byte, planes, bpp, size, resource_id)
    result += res_entry(14, 1, group)
    output.write_bytes(result)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    args = parser.parse_args()
    root = args.root.resolve()
    native = root / "native"
    version, channel = read_version_info(root)
    clang = shutil.which("clang-cl")
    link = shutil.which("lld-link")
    if not clang or not link:
        raise SystemExit("clang-cl and lld-link are required")
    with tempfile.TemporaryDirectory(prefix="AutoRunnerNative-") as td:
        work = Path(td)
        icon_res = work / "AutoRunnerIcon.res"
        make_icon_res(root / "assets" / "AutoRunner.ico", icon_res)
        import_libs: dict[str, str] = {}
        for library in ("kernel32", "user32", "advapi32"):
            lib_out = work / f"{library}.lib"
            run([link, "/lib", "/Brepro", f"/def:{native / (library + '.def')}", "/machine:x64", f"/out:{lib_out}"], work)
            import_libs[library] = str(lib_out)
        targets = (
            (
                "launcher.c",
                root / "SQLBackupAndFTP-AutoRunner.exe",
                "launcher.manifest",
                [import_libs["kernel32"], import_libs["user32"]],
                "SQLBackupAndFTP AutoRunner",
            ),
            (
                "setup.c",
                native / "setup-base.exe",
                "setup.manifest",
                [import_libs["kernel32"], import_libs["user32"], import_libs["advapi32"]],
                "SQLBackupAndFTP AutoRunner Setup",
            ),
            (
                "msi-bridge.c",
                native / "SQLBackupAndFTP-AutoRunner-MsiBridge.exe",
                "launcher.manifest",
                [import_libs["kernel32"]],
                "SQLBackupAndFTP AutoRunner MSI Bridge",
            ),
        )
        for source, output, manifest, libraries, description in targets:
            stem = Path(source).stem
            obj = work / f"{stem}.obj"
            ver_res = work / f"{stem}-version.res"
            make_version_res(version, channel, description, output.name, ver_res)
            # /GS- is intentional for this CRT-free bootstrap. All large buffers are static,
            # every append is capacity checked, and the sources are statically analyzed in CI.
            run([clang, "--target=x86_64-pc-windows-msvc", "/c", "/O1", "/Oi-", "/GS-", "/Zl", "/W4", "/WX", source, "/Fo:" + str(obj)], native)
            run(
                [
                    link,
                    "/entry:mainCRTStartup",
                    "/subsystem:windows",
                    "/machine:x64",
                    "/nodefaultlib",
                    "/dynamicbase",
                    "/nxcompat",
                    "/highentropyva",
                    "/dependentloadflag:0x800",
                    "/CETCOMPAT",
                    "/timestamp:0",
                    "/Brepro",
                    "/out:" + str(output),
                    str(obj),
                    *libraries,
                    str(icon_res),
                    str(ver_res),
                    "/manifest:embed",
                    "/manifestuac:no",
                    "/manifestinput:" + manifest,
                ],
                native,
            )
    print(root / "SQLBackupAndFTP-AutoRunner.exe")
    print(native / "setup-base.exe")
    print(native / "SQLBackupAndFTP-AutoRunner-MsiBridge.exe")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
