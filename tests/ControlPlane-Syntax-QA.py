#!/usr/bin/env python3
from __future__ import annotations
import json, subprocess, sys
from pathlib import Path
import yaml
ROOT=Path(__file__).resolve().parents[1]
RESULTS=[]
def add(n,p,d):
    RESULTS.append({'name':n,'passed':bool(p),'detail':d}); print(f"[{'PASS' if p else 'FAIL'}] {n}: {d}")

def run(cmd):
    cp=subprocess.run(cmd,cwd=ROOT,text=True,capture_output=True)
    return cp.returncode, (cp.stdout+cp.stderr).strip()
files=sorted([*ROOT.glob('services/**/*.ts'),*ROOT.glob('deploy/scripts/*.ts'),*ROOT.glob('api/*.ts')])
fail=[]
for f in files:
    rc,out=run(['node','--experimental-strip-types','--check',str(f.relative_to(ROOT))])
    if rc: fail.append(f'{f.relative_to(ROOT)}: {out}')
add('Sintaxe TypeScript executável pelo Node',not fail,f'{len(files)} arquivo(s)' if not fail else '; '.join(fail[:4]))
rc_js_fail=[]
js_files=sorted(ROOT.glob('apps/central-web/*.js'))
required_js={'apps/central-web/app.js','apps/central-web/scalar-init.js','apps/central-web/docs-theme.js'}
found_js={f.relative_to(ROOT).as_posix() for f in js_files}
missing_js=sorted(required_js-found_js)
if missing_js:
    rc_js_fail.append('ausentes: '+', '.join(missing_js))
for f in js_files:
    rc,out=run(['node','--check',str(f.relative_to(ROOT))])
    if rc: rc_js_fail.append(f'{f.relative_to(ROOT)}: {out}')
add('Sintaxe JavaScript do aplicativo central',not rc_js_fail,f'{len(js_files)} arquivo(s)' if not rc_js_fail else '; '.join(rc_js_fail))
for rel in ['deploy/docker/docker-compose.yml','contracts/openapi.yaml']:
    try:
        data=yaml.safe_load((ROOT/rel).read_text(encoding='utf-8-sig'))
        add(f'YAML válido: {rel}',isinstance(data,dict),f'{len(data) if isinstance(data,dict) else 0} chave(s)')
    except Exception as e: add(f'YAML válido: {rel}',False,str(e))

try:
    tsconfig=json.loads((ROOT/'tsconfig.json').read_text(encoding='utf-8-sig'))
    pkg=json.loads((ROOT/'package.json').read_text(encoding='utf-8-sig'))
    vercel=json.loads((ROOT/'vercel.json').read_text(encoding='utf-8-sig'))
    rewrites=vercel.get('rewrites',[])
    required_vercel={'/','/api/v1/:path*','/graphql','/ws/agent','/ws/ui'}
    sources={x.get('source') for x in rewrites}
    functions=vercel.get('functions',{})
    valid=isinstance(tsconfig,dict) and isinstance(pkg,dict) and vercel.get('framework') is None and required_vercel.issubset(sources) and all(x in functions for x in ('api/rest.ts','api/query.ts','api/realtime.ts','api/panel.ts'))
    add('Vercel config válido',valid,'painel + REST + GraphQL + WSS declarados')
except Exception as e: add('Vercel config válido',False,str(e))

# SQL lexical sanity across all init migrations: catches damaged or truncated SQL packaging.
sql_files=sorted((ROOT/'deploy/postgres/init').glob('*.sql'))
sql_issues=[]
if len(sql_files)<2:
    sql_issues.append(f'esperado >=2 arquivos SQL, encontrado {len(sql_files)}')
for sql_file in sql_files:
    txt=sql_file.read_text(encoding='utf-8-sig')
    rel=sql_file.relative_to(ROOT).as_posix()
    if '\x00' in txt or not txt.strip():
        sql_issues.append(f'{rel}: vazio ou NUL')
    elif 'BEGIN;' not in txt or 'COMMIT;' not in txt or 'ar_schema_migrations' not in txt:
        sql_issues.append(f'{rel}: transação ou registro de migração ausente')
sql=(ROOT/'deploy/postgres/init/001_control_plane.sql').read_text(encoding='utf-8-sig')
core_sql='CREATE TABLE IF NOT EXISTS ar_commands' in sql and 'CREATE TABLE IF NOT EXISTS ar_outbox' in sql and 'CREATE UNIQUE INDEX IF NOT EXISTS uq_ar_agents_active_install_id' in sql
if not core_sql:
    sql_issues.append('001_control_plane.sql: tabelas ou índices centrais ausentes')
add('Schema PostgreSQL presente', not sql_issues, f'{len(sql_files)} arquivo(s) SQL validados' if not sql_issues else '; '.join(sql_issues))
report={'tool':'ControlPlane-Syntax-QA.py','passed':sum(r['passed'] for r in RESULTS),'failed':sum(not r['passed'] for r in RESULTS),'results':RESULTS,'limitations':['Sem npm install neste ambiente, portanto não resolve imports externos.','Sem PostgreSQL/Docker local, portanto o DDL é validado estruturalmente, não executado.']}
(ROOT/'test-results').mkdir(exist_ok=True)
(ROOT/'test-results/control-plane-syntax.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
sys.exit(1 if report['failed'] else 0)
