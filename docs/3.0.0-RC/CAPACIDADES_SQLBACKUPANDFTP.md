# Matriz de capacidades do SQLBackupAndFTP

## Objetivo

Separar o que o AutoRunner **já consegue comprovar**, o que é tecnicamente inferível e o que depende da CLI oficial e dos bancos locais de runtime em modo estritamente read-only.

## Evidência disponível

A documentação e a inspeção da CLI oficial (`SqlBak.Job.Cli.exe`) confirmam os seguintes comandos suportados localmente:

- `--list-jobs` (`-lj` / `-listJobs`): listagem de jobs configurados.
- `--run-job -jobName <JobName> -backupType <Full|FullCopy|Diff|TranLog|TranLogCopy>` (`-rj`): execução remota de job existente.
- `--export-job --job-id=<id> --file=<path> --code-page=utf-8` (`-ej`): exportação estruturada da definição do job (JSON `version: 1`, incluindo `connection`, `destinations`, `backup`, `schedule`, `compression`, `folderBackup`, `scripts`).
- `--import-job --file=<path> --code-page=utf-8` (`-ij` / `-saveJob`): criação ou atualização de job a partir do JSON oficial.
- `--delete-job --job-id=<id>` (`-dj`): exclusão de job existente.

Além disso, o banco de histórico `routines.db` expõe em modo **somente leitura (cópia snapshot em diretório temporário com ACL privada)** as tabelas `Backup`, `BackupLog`, `BackupLogParam`, `BackupObject` e `BackupObjectResult`, permitindo exibir execuções nativas separadas por job e logs detalhados passo a passo na Central.

## Regra arquitetural ADR-002 (imutável)

- **Nenhuma escrita direta no `context.db` ou `routines.db` do SQLBackupAndFTP.** Toda criação, alteração ou exclusão de job utiliza exclusivamente `SqlBak.Job.Cli.exe` (`--export-job`, `--import-job`, `--delete-job`) via `[System.Diagnostics.Process]` com validação `Test-AutoRunnerExecutionPathSecurity` e arquivos temporários transitórios removidos no bloco `finally`.
- **Redação e preservação de segredos:** ao retornar configurações ao Control Plane (`getJobConfig`), todas as senhas/segredos (`password`, `sshPassword`, `sshPrivateKey`, `archivePassword`, `accessKey`, `secretKey`, `accountKey`, `applicationKey`, `token`) são removidos e substituídos por flags booleanas (`hasPassword`, `hasAccessKey`, etc.). Em edições (`updateJob`), campos deixados em branco preservam localmente a credencial existente obtida via `--export-job` no próprio agente. No Control Plane, credenciais transitórias em `ar_commands.payload` são seladas com AES-256-GCM antes do despacho e redatadas após conclusão/expiração, nunca permanecendo em claro no banco nem em `ar_audit_events`.

## Matriz

| Capacidade | 2.3.5 local | Alvo 3.0.0 | Confiança | Observação |
|---|---:|---:|---|---|
| Detectar instalação | Sim | Sim | Alta | Multi-origem, sem pasta fixa. |
| Obter versão CLI/app | Sim | Sim | Alta | Metadata do executável. |
| Listar nomes de jobs | Sim | Sim | Alta | Snapshot SQLite read-only ou fallback CLI. |
| Identificar tipo do job | Parcial | Sim | Alta | Lido de `context.db` read-only e `--export-job`. |
| Saber se agendamento está ativo | Parcial | Sim | Alta | Snapshot read-only + `schedule.enabled` no `--export-job`. |
| Obter última execução | Parcial | Sim | Alta | Snapshot read-only de `context.db` e `routines.db`. |
| Executar job existente | Sim | Sim remoto | Alta | `SqlBak.Job.Cli.exe -runJob`. |
| Escolher tipo de backup no disparo | Sim | Sim remoto | Alta | `Full`, `FullCopy`, `Diff`, `TranLog`, `TranLogCopy`. |
| Capturar exit code e stdout/stderr | Sim | Sim | Alta | Resultado do processo CLI. |
| Afirmar que arquivo chegou ao destino só pelo exit code | Não | Não | Alta | Requer evidência adicional (`BackupObject` / `BackupObjectResult`). |
| Ler configuração completa do job (sem segredos) | Não | Sim remoto | Alta | `--export-job` + `Redact-SqlBakConfigSecrets`. |
| Criar job SQLBackupAndFTP | Não | Sim remoto | Alta | Via `--import-job` oficial (sem tocar `context.db`). |
| Alterar job SQLBackupAndFTP | Não | Sim remoto | Alta | Merge local + `--import-job` preservando senhas omitidas. |
| Excluir job SQLBackupAndFTP | Não | Sim remoto | Alta | Via `--delete-job` oficial. |
| Consultar logs nativos por job | Não | Sim remoto | Alta | Snapshot read-only de `routines.db` (`Backup`, `BackupLog`, `BackupLogParam`, `BackupObjectResult`). |

## Regra de capability negotiation

Quando `SqlBak.Job.Cli.exe` é detectado localmente, o agente anuncia:

```text
jobList=true
jobRun=true
jobRunBackupType=true
inventoryRefresh=true
diagnostics=true
commandCancel=true
jobConfigRead=true
jobCreate=true
jobUpdate=true
jobDelete=true
jobLogs=true
```

O MS-A jamais despacha uma operação sem validar a capability correspondente no agente ativo.

## Fontes externas consultadas

- https://sqlbackupandftp.com/docs/docs/job-settings/backup-job/scripts/cmd-scripts/
- https://sqlbackupandftp.com/blog/run-sqlbackupandftp-v11-command-line/
- https://sqlbackupandftp.com/docs/docs/introduction-and-getting-started/how-to-create-and-configure-a-basic-backup-job/
