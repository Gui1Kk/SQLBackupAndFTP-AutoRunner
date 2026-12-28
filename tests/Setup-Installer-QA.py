#!/usr/bin/env python3
"""Validação estática do Setup.exe (Inno Setup), do MSI (WiX) e dos scripts que os geram.

O comportamento (instalar, atualizar, reparar e remover) é validado por
tests/Setup-Lifecycle-QA.ps1 numa máquina Windows descartável.
"""
from __future__ import annotations

import json
import re
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RESULTS: list[dict[str, object]] = []


def add(name: str, ok: bool, detail: str) -> None:
    RESULTS.append({"name": name, "passed": bool(ok), "detail": detail})
    print(f"[{'PASS' if ok else 'FAIL'}] {name}: {detail}")


def main() -> int:
    if len(sys.argv) != 2:
        print("Uso: Setup-Installer-QA.py <setup.exe>", file=sys.stderr)
        return 2
    path = Path(sys.argv[1]).resolve()
    if not path.is_file():
        print(f"Instalador não encontrado: {path}", file=sys.stderr)
        return 2
    version = (ROOT / "VERSION").read_text(encoding="utf-8-sig").strip()
    iss = (ROOT / "installer" / "AutoRunner.iss").read_text(encoding="utf-8-sig")
    wxs = (ROOT / "installer" / "AutoRunner.wxs").read_text(encoding="utf-8-sig")

    data = path.read_bytes()
    pe = struct.unpack_from("<I", data, 0x3C)[0] if data[:2] == b"MZ" else 0
    add("Setup é um executável PE", bool(pe) and data[pe : pe + 4] == b"PE\0\0", f"{len(data)} bytes")
    add("Setup gerado pelo Inno Setup", b"Inno Setup Setup Data" in data or b"Inno Setup" in data, "cabeçalho do Inno")
    add("Setup exige elevação", "PrivilegesRequired=admin" in iss and "PrivilegesRequiredOverridesAllowed" not in iss, "PrivilegesRequired=admin")
    add("Versão do arquivo", version.encode("utf-16-le") in data, version)
    add("Nome do asset exigido pelo updater", path.name == f"SQLBackupAndFTP-AutoRunner-Setup-v{version}.exe", path.name)

    msi = path.with_name(f"SQLBackupAndFTP-AutoRunner-v{version}-x64.msi")
    add("MSI presente", msi.is_file() and msi.read_bytes()[:8] == bytes.fromhex("D0CF11E0A1B11AE1"), msi.name)
    sums = path.with_name("SHA256SUMS.txt").read_text(encoding="utf-8-sig").splitlines()
    for asset in (path.name, msi.name):
        add(f"Uma linha em SHA256SUMS: {asset}", sum(line.endswith(" *" + asset) for line in sums) == 1, "exatamente uma")

    # Identidade: mudar qualquer um destes valores quebra atualizações ou desliga agentes matriculados.
    add("AppId do Inno fixo", '#define AppGuid "6B0D2B3E-5A0C-4C1B-9B55-0C9A6F0E7D31"' in iss, "identidade de atualização")
    core = (ROOT / "modules" / "AutoRunner.Core.psm1").read_text(encoding="utf-8-sig")
    add("Validação usa a mesma entrada", "{6B0D2B3E-5A0C-4C1B-9B55-0C9A6F0E7D31}_is1" in core, "Aplicativos instalados")
    add("UpgradeCode do MSI fixo", 'UpgradeCode="{2F689305-39C8-4D21-9AA0-E0BE43D3FA4B}"' in wxs, "identidade do MSI")
    add("Pasta e Registro legados preservados", r"Alpha Software\{#AppName}" in iss and r"Software\Alpha Software\SQLBackupAndFTP AutoRunner" in iss, "sem nova matrícula")

    code = iss[iss.index("[Code]") :]
    launches = re.findall(r"\bExec\([^;]*", code)
    add("Instalador não inicia PowerShell", bool(launches) and not any("powershell" in call.casefold() for call in launches), f"{len(launches)} execuções conferidas")
    add("MSI não inicia PowerShell", "powershell.exe" not in wxs.casefold(), "ações personalizadas nativas")
    add("Atualização silenciosa sem caixas de mensagem", code.count("MsgBox(") == 3 and "if WizardSilent then Log(" in code and "not WizardSilent and (MsgBox(" in code and "not UninstallSilent and" in code, "updaters 3.x usam só /silent")
    add("Parâmetros do contrato", all(f"'{item}'" in code for item in ("/update", "/nolaunch", "/repair", "/uninstall", "/purgedata")), "compatível com o updater")
    install = code[code.index("procedure CurStepChanged") : code.index("procedure DeinitializeSetup")]
    add("Instalação não apaga a matrícula", "AgentKey" not in install and "DelTree" not in install, "RemoteAgent só sai na desinstalação")
    add("Entradas antigas removidas", "RemoveLegacyEntries;" in install, "uma única entrada")
    add("Core copiado por último", iss.rindex(r'Source: "{#Stage}\modules\AutoRunner.Core.psm1"') > iss.index(r'Source: "{#Stage}\*"'), "cópia parcial é refeita pelo AutoUpdate")

    failed = sum(not item["passed"] for item in RESULTS)
    output = path.with_suffix(path.suffix + ".qa.json")
    output.write_text(json.dumps({"suite": "setup-installer-qa", "failed": failed, "results": RESULTS}, ensure_ascii=False, indent=2), encoding="utf-8")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
