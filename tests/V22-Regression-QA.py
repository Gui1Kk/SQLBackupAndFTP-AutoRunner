#!/usr/bin/env python3
"""Historical 2.2 architecture checks carried forward to the current release."""
from __future__ import annotations
import json, re, struct, sys
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
RESULTS=[]
def read(rel): return (ROOT/rel).read_text(encoding='utf-8-sig')
def add(name,ok,detail):
    RESULTS.append({'name':name,'passed':bool(ok),'detail':detail})
    print(f"[{'PASS' if ok else 'FAIL'}] {name}: {detail}")

module=read('modules/AutoRunner.Core.psm1')
manager=read('scripts/Manager.ps1')
installer=read('scripts/Install-SQLBackupAndFTP-Auto.ps1')
uninstaller=read('scripts/Uninstall-SQLBackupAndFTP-Auto.ps1')
launcher_c=(ROOT/'native/launcher.c').read_text(encoding='utf-8-sig')

version=read('VERSION').strip()
major_version=int(version.split('.',1)[0])
add('Versão canônica', ("$script:AutoRunnerVersion = '"+version+"'") in module and 'Get-AutoRunnerVersion' in manager, 'módulo e interface usam VERSION')
add('Correção DisplayName com StrictMode', "$item.DisplayName" not in module and "Get-AutoRunnerPropertyValue -InputObject $item -Name 'DisplayName'" in module, 'propriedades opcionais do registro acessadas com segurança')
for prop in ('InstallLocation','DisplayIcon','UninstallString','Publisher'):
    add(f'Registro seguro: {prop}', f"Get-AutoRunnerPropertyValue -InputObject $item -Name '{prop}'" in module, 'acessor tolerante a propriedade ausente')
add('Validação ARP tolera propriedades ausentes', '$entry.InstallLocation' not in module and '$entry.UninstallString' not in module and "Get-AutoRunnerPropertyValue -InputObject $entry -Name 'InstallLocation'" in module and "Get-AutoRunnerPropertyValue -InputObject $entry -Name 'UninstallString'" in module, 'validação da instalação também usa acesso seguro sob StrictMode')
add('Detecção multicamada', all(token in module for token in ('Preferência salva','Registro:','Serviço:','Processo:','App Paths','Atalho:','Pasta padrão','Busca limitada no volume')), 'fontes previstas presentes, incluindo busca limitada em volumes locais')
add('Busca profunda limitada', 'Find-SqlBakCliLimited' in module and ('MaxDirectories=12000' in module or 'MaxDirectories=8000' in module) and 'Get-ChildItem -LiteralPath $current.Path -Directory' in module, 'BFS com profundidade e teto de diretórios')
add('Seleção manual disponível', 'FolderBrowserDialog' in manager and 'Localizar SQLBackupAndFTP' in manager and 'Set-AutoRunnerUserSettings -PreferredSqlBackupPath' in manager, 'usuário pode escolher e persistir pasta validada')
add('Validação exige CLI', "SqlBak.Job.Cli.exe" in module and 'if (-not $cli) { return $null }' in module, 'diretório sem CLI é rejeitado')
add('Sem console no launcher', 'CREATE_NO_WINDOW' in launcher_c and 'SW_HIDE' in launcher_c and '-WindowStyle Hidden' not in launcher_c, 'bootstrapper GUI inicia PowerShell oculto')
if major_version >= 3:
    add('Pasta da aplicação usa ACL 3.x FullControl', 'ApplyAccessPolicy' in read('installer/AutoRunner.iss') and all(t in module for t in ('S-1-5-18','S-1-5-32-544','S-1-5-32-545','S-1-5-11','S-1-1-0','S-1-15-2-1','S-1-15-2-2','S-1-3-0','S-1-3-4','FullControl')), 'política de produto 3.x explícita e versionada')
add('Manutenção EXE/MSI separada', 'ValueName: "InstallTechnology"; ValueData: "EXE"' in read('installer/AutoRunner.iss') and 'InstallTechnology" Value="MSI' in read('installer/AutoRunner.wxs') and 'Start-AutoRunnerApplicationMaintenance' in manager, 'reparo e remoção usam a tecnologia instalada')
add('Tutorial inicial', all(t in manager for t in ('Show-AutoRunnerTutorial','Não mostrar novamente','Pular','TutorialDoNotShowAgain','TutorialVersion')), 'assistente e preferência por usuário')
add('Ajuda permanente', "$btnHelp=New-ModernButton 'Ajuda e tutorial'" in manager and 'Show-AutoRunnerTutorial' in manager, 'tutorial reabrível')
add('Elevação sob demanda', 'Start-ElevatedManager' in manager and 'Start-ElevatedManager' not in '\n'.join(manager.splitlines()[25:45]) and '-Elevated' in manager, 'interface não exige UAC para abrir')
add('Aplicativo e automação distinguidos', all(t in manager for t in ('Reparar automação','Remover automação','Reparar aplicativo','Desinstalar aplicativo')), 'ações não são ambíguas')
add('Automação não apaga SQLBackupAndFTP', 'Os jobs e as configurações do SQLBackupAndFTP não foram alterados' in uninstaller, 'escopo explícito')

# Native safety hardening added after the first RC audit.
for rel, text in (('launcher', launcher_c),):
    add(f'Buffers nativos limitados: {rel}', 'g_cmd[32768]' in text and 'wcopy_s' in text and 'wappend_s' in text, 'construção de caminhos/comandos respeita o limite do CreateProcessW')
    add(f'Sem cópia nativa ilimitada: {rel}', 'static void wcopy(' not in text and 'static void wappend(' not in text, 'helpers antigos sem capacidade foram removidos')
add('Temporários PowerShell privados', all(t in module for t in ('function New-AutoRunnerPrivilegedScratchDirectory','DirectorySecurity','SetAccessRuleProtection($true, $false)','S-1-5-18','S-1-5-32-544','Get-AutoRunnerUnsafeAclEntries')), 'Setup delega ao helper canônico SYSTEM/Admin exclusivo')

# Validate PE headers and GUI subsystem directly.
def pe_info(path: Path):
    b=path.read_bytes()
    if b[:2]!=b'MZ': return None
    pe=struct.unpack_from('<I',b,0x3c)[0]
    if b[pe:pe+4]!=b'PE\0\0': return None
    opt=pe+24
    magic=struct.unpack_from('<H',b,opt)[0]
    subsystem=struct.unpack_from('<H',b,opt+(68 if magic==0x20B else 68))[0]
    return {'magic':magic,'subsystem':subsystem,'size':len(b)}
for rel in ('SQLBackupAndFTP-AutoRunner.exe',):
    info=pe_info(ROOT/rel)
    add(f'PE GUI válido: {rel}', bool(info and info['magic']==0x20B and info['subsystem']==2), str(info))

out=ROOT/'test-results';out.mkdir(exist_ok=True)
report={'suite':'v22-regression-qa','passed':sum(r['passed'] for r in RESULTS),'failed':sum(not r['passed'] for r in RESULTS),'results':RESULTS}
(out/'v22-regression-qa.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
sys.exit(1 if report['failed'] else 0)
