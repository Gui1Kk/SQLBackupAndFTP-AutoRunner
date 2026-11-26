# AutoRunner Remote Agent 3.5.3

Agente outbound-only que conecta o AutoRunner instalado ao Control Plane por WSS. Não abre porta de entrada no cliente.

## Matrícula

No painel [Central AutoRunner](https://alpha-autorunner.vercel.app), abra
**Matrículas**, selecione a organização e o cliente e gere um token. No aplicativo
Windows, abra **Conectar à Central** e cole o token. Os endereços HTTPS e WSS
fazem parte do aplicativo.

### Método recomendado (`-EnrollmentRequestPath` + `-EnrollmentRequestSha256`)

Prefira gravar a solicitação de matrícula em um arquivo JSON temporário protegido por ACL e passar seu caminho junto ao hash SHA-256 esperado (evitando expor o token na linha de comando):

```powershell
powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\AutoRunner.RemoteAgent.ps1 -EnrollmentRequestPath C:\caminho\seguro\enroll-request.json -EnrollmentRequestSha256 <SHA256>
```

> **Nota de segurança sobre `-Token`**: o parâmetro `-Token arenr_...` permanece apenas por compatibilidade e está **obsoleto**, pois argumentos de linha de comando ficam visíveis em listagens de processos (como `Win32_Process.CommandLine`, Gerenciador de Tarefas e logs de auditoria do sistema). Use `-EnrollmentRequestPath` com `-EnrollmentRequestSha256` sempre que possível.

O enrollment grava a identidade em HKLM com ACL restrita a `SYSTEM` e `Administrators`, protege o segredo via DPAPI `LocalMachine`, remove o `EnrollmentRequestId` transitório após concluir e instala uma tarefa `SYSTEM` no boot. O agente anuncia inventário, mantém heartbeat, gerencia fila idempotente de entregas e executa somente comandos tipados e autorizados pelo Control Plane.

## Capacidades na 3.5.3

- `jobList` / `inventoryRefresh`: descoberta assíncrona de instalações e jobs de backup do SQLBackupAndFTP (excluindo `Restore`) com validação de segurança do caminho executável.
- `jobRun` / `jobRunBackupType`: execução direta via `SqlBak.Job.Cli.exe` com validação contra jobs descobertos, guarda de concorrência e respeito ao mutex `Global\SQLBackupAndFTPAutoRunner-*`.
- `jobConfigRead` / `jobCreate` / `jobUpdate` / `jobDelete` / `jobEnvironment` / `jobTestConnection`: leitura sanitizada, descoberta local de instâncias SQL Server, teste de conexão com listagem de bancos, criação com herança local de segredos, atualização e exclusão remota de jobs via CLI oficial (`SqlBak.Job.Cli.exe` com `--export-job`, `--import-job` e `--delete-job`), com validação de caminho como `SYSTEM`, sem escrita direta em `context.db` ou `routines.db` (ADR-002).
- `jobLogs`: consulta separada de histórico e logs nativos por job a partir de snapshots read-only do `routines.db`.
- `diagnostics`: coleta isolada em diretório dedicado com ACL restrita e limpeza automática após envio do resumo.
- `commandCancel`: encerramento limpo da árvore de processos do job ativo sem órfãos.
- `agentUpdate`: verificação autônoma de novas releases estáveis no GitHub Releases (com ETag, fallback por redirect de `releases/latest` e intervalo criptograficamente aleatório de 2h a 6h via `RNGCryptoServiceProvider`), além de suporte ao comando `command.updateAgent` com validação estrita da tag semver no GitHub Releases (recusando URLs arbitrárias) e atualização desacoplada via tarefa transitória `SYSTEM` quando ocioso.
