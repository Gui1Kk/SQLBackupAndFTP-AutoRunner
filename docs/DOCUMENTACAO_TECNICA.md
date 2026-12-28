# Documentação técnica 3.0.1

## Fluxo principal

```text
SQLBackupAndFTP-AutoRunner.exe, PE32+ x64, asInvoker
  -> Windows PowerShell 5.1, STA, janela oculta
     -> scripts\Manager.ps1
        -> modules\AutoRunner.Core.psm1
        -> ProgramData\SQLBackupAndFTPAuto
        -> Agendador de Tarefas, SYSTEM
        -> SqlBak.Job.Cli.exe
```

A 3.0.1 mantém a arquitetura local sem host .NET gerado na primeira abertura. Isso remove dependências de `csc.exe`, seleção de CLR, cache de host e arquivos `.exe.config` produzidos localmente.

Quando conectado à Central, `agent/remote-control` adiciona uma segunda tarefa SYSTEM outbound-only que usa HTTPS/WSS e comandos tipados. A automação local continua independente da disponibilidade do Control Plane.

A política dos recursos do AutoRunner na linha 3.x é FullControl amplo conforme ADR-003. Isso é uma decisão explícita de produto e não deve ser confundida com hardening. Diretórios transitórios usados como fronteira de elevação continuam privados para SYSTEM/Administradores, e a CLI de terceiros continua sujeita à validação de caminho/ACL antes de execução como SYSTEM.

## Setup

O Setup é gerado pelo Inno Setup a partir de `installer/AutoRunner.iss` e exige elevação. Ele não executa PowerShell. Em cada execução, ele:

1. recusa instalações feitas pelo MSI, mudança de pasta e, em modo silencioso, versões mais antigas que a instalada;
2. para a tarefa do agente remoto e os processos que usam a pasta do aplicativo;
3. aplica a política de acesso da ADR-003 e copia os arquivos. `AutoRunner.Core.psm1` é o último: se a cópia for interrompida, a versão lida continua sendo a antiga e a tarefa AutoUpdate tenta de novo;
4. grava o Registro e uma única entrada em **Aplicativos instalados** e remove as entradas antigas;
5. registra as tarefas AutoUpdate e, se a máquina estiver matriculada, Remote Agent, pela API COM do Agendador.

A matrícula em `HKLM\...\RemoteAgent` nunca é alterada pela instalação. Se uma tarefa não puder ser registrada, o Setup termina com código `1`.

Parâmetros: `/SILENT`, `/VERYSILENT`, `/update`, `/nolaunch`, `/desktop`, `/repair`, `/uninstall`, `/purgedata` e `/LOG=arquivo`. Em modo silencioso nenhuma caixa de mensagem do AutoRunner é exibida: o motivo vai para o log e o código de saída é diferente de zero (`7` quando a instalação é recusada na preparação).

## Atualização

`Update-AutoRunner.ps1` baixa e valida o Setup e o inicia com `/silent /update /nolaunch`. O Setup não altera a automação em `ProgramData`. Ele dispara a tarefa AutoUpdate, que percebe a diferença entre a versão instalada e a de `config.json` e executa `Install-SQLBackupAndFTP-Auto.ps1 -Mode Repair`, com o rollback do próprio reparo. O alinhamento espera um backup em andamento terminar e, em caso de falha, é repetido depois de 24 horas.

## MSI

`installer/AutoRunner.wxs` instala os mesmos arquivos, sem agendar o AutoUpdate: em ambientes gerenciados, a atualização é feita pela ferramenta de implantação. Propriedade `PRESERVEDATA=1` mantém a automação e os dados na desinstalação.

## Manutenção e scratch privilegiado

**Reparar** e **Desinstalar** no aplicativo e em **Aplicativos instalados** usam o Setup preservado na pasta de instalação. A interface valida o caminho e solicita elevação. O staging e o rollback da automação ficam em um diretório privado de nome GUID sob `Program Files`, nunca no `%TEMP%` do usuário. Solicitações JSON que atravessam o UAC são vinculadas por SHA-256 à linha de comando e analisadas a partir do mesmo buffer validado.

## Identidade visual hospedada

A interface continua sendo PowerShell/WinForms, mas não depende da identidade visual do `powershell.exe`. O HWND recebe, via `IPropertyStore`, `RelaunchCommand`, `RelaunchDisplayNameResource`, `RelaunchIconResource` e depois `AppUserModelID`, apontando para o launcher nativo. O formulário também recebe o ICO incorporado ao pacote.

## Concorrência

- mutex global para instalação, reparo e desinstalação;
- mutex local por SID para a interface;
- mutex do runner com recuperação de abandono;
- tarefa com política `IgnoreNew`.

## Diretórios

- aplicação: `C:\Program Files\Alpha Software\SQLBackupAndFTP AutoRunner`;
- operação: `C:\ProgramData\SQLBackupAndFTPAuto`;
- preferências: `HKCU\Software\Alpha Software\SQLBackupAndFTP AutoRunner`;
- registro da aplicação: `HKLM\Software\Alpha Software\SQLBackupAndFTP AutoRunner`.

O segmento `Alpha Software` nesses caminhos, na pasta `\Alpha Software\` do Agendador de Tarefas e nos nomes de mutex é um identificador legado, mantido para não quebrar atualizações e agentes já matriculados. O software pertence a Guilherme Gonçalves Dalanhol; a Alpha Software é cliente.

## Segurança

Arquivos executados como `SYSTEM` são validados por hash e por ACL. Caminhos da CLI e seus ancestrais são recusados quando graváveis por identidades amplas. Manifesto, configuração e estado são escritos de forma atômica. A remoção não segue links e não opera fora das raízes registradas.

## Códigos relevantes do runner

- `0`: execução concluída ou condição normal sem disparo;
- `10`: falha consolidada;
- `11`: falha da CLI;
- `12`: todos os jobs ignorados pelo intervalo;
- `13`: outra execução manual já ativa;
- `14`: job não executado após parada configurada;
- `23`: CLI em caminho inseguro.
