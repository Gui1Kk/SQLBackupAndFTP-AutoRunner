; Instalador do SQLBackupAndFTP AutoRunner (Inno Setup 6.7+). Compilado por build/Build-Release.py:
;   ISCC /DAppVersion=X.Y.Z /DStage=<pasta com o runtime> /DOutputDir=<saida> /DOutputName=<nome sem .exe> AutoRunner.iss
; O instalador nunca inicia powershell.exe. As tarefas sao registradas pela API COM do Agendador.

#ifndef AppVersion
  #error Defina AppVersion
#endif
#ifndef Stage
  #error Defina Stage
#endif

#define AppName "SQLBackupAndFTP AutoRunner"
#define AppExe "SQLBackupAndFTP-AutoRunner.exe"
#define SetupExe "SQLBackupAndFTP-AutoRunner-Setup.exe"
#define Publisher "Guilherme Gonçalves Dalanhol"
#define AppGuid "6B0D2B3E-5A0C-4C1B-9B55-0C9A6F0E7D31"
#define MachineKey "Software\Alpha Software\SQLBackupAndFTP AutoRunner"
#define UninstallRoot "Software\Microsoft\Windows\CurrentVersion\Uninstall"

[Setup]
; O AppId nunca muda: ele identifica a instalacao em todas as atualizacoes.
AppId={{{#AppGuid}}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher={#Publisher}
AppPublisherURL=https://autorunner-sql.vercel.app
AppCopyright=Copyright (C) 2026 {#Publisher}
VersionInfoVersion={#AppVersion}
VersionInfoDescription={#AppName} Setup
DefaultDirName={code:DefaultInstallDir}
UsePreviousAppDir=yes
DisableProgramGroupPage=yes
DisableWelcomePage=no
LicenseFile={#Stage}\LICENSE
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.14393
WizardStyle=modern
SetupIconFile={#Stage}\assets\AutoRunner.ico
UninstallDisplayName={#AppName}
UninstallDisplayIcon={app}\{#AppExe}
Compression=lzma2/max
SolidCompression=yes
CloseApplications=no
RestartApplications=no
SetupLogging=yes
TimeStampsInUTC=yes
TouchDate=2026-01-01
TouchTime=00:00
OutputDir={#OutputDir}
OutputBaseFilename={#OutputName}

[Languages]
Name: "ptbr"; MessagesFile: "compiler:Languages\BrazilianPortuguese.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[InstallDelete]
; Inventario e scripts do instalador antigo (ate a 3.7). manifest.json assume a validacao.
Type: files; Name: "{app}\SHA256SUMS.txt"
Type: files; Name: "{app}\scripts\Setup-Wizard.ps1"

[Files]
Source: "{#Stage}\*"; DestDir: "{app}"; Excludes: "\modules\AutoRunner.Core.psm1"; Flags: recursesubdirs ignoreversion touch
; O instalador e preservado para Reparar e para a comparacao de assinatura do updater.
Source: "{srcexe}"; DestDir: "{app}"; DestName: "{#SetupExe}"; Flags: external ignoreversion; Check: not RunningInstalledCopy
; Por ultimo: a versao instalada e lida deste modulo. Se a copia parar antes, o AutoUpdate tenta de novo.
Source: "{#Stage}\modules\AutoRunner.Core.psm1"; DestDir: "{app}\modules"; Flags: ignoreversion touch

[Icons]
Name: "{commonprograms}\Alpha Software\{#AppName}"; Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"; Comment: "Gerenciar {#AppName}"
Name: "{commondesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"; Comment: "Gerenciar {#AppName}"; Tasks: desktopicon

[Registry]
Root: HKLM; Subkey: "{#MachineKey}"; ValueType: string; ValueName: "ApplicationInstallDir"; ValueData: "{app}"; Flags: uninsdeletevalue
Root: HKLM; Subkey: "{#MachineKey}"; ValueType: string; ValueName: "ApplicationVersion"; ValueData: "{#AppVersion}"; Flags: uninsdeletevalue
Root: HKLM; Subkey: "{#MachineKey}"; ValueType: string; ValueName: "SetupPath"; ValueData: "{app}\{#SetupExe}"; Flags: uninsdeletevalue
Root: HKLM; Subkey: "{#MachineKey}"; ValueType: string; ValueName: "InstallTechnology"; ValueData: "EXE"; Flags: uninsdeletevalue
Root: HKLM; Subkey: "{#MachineKey}"; ValueType: string; ValueName: "MsiProductCode"; ValueData: ""; Flags: uninsdeletevalue
Root: HKLM; Subkey: "{#MachineKey}"; ValueType: dword; ValueName: "DesktopShortcut"; ValueData: "{code:DesktopFlag}"; Flags: uninsdeletevalue
Root: HKLM; Subkey: "{#MachineKey}"; ValueType: none; ValueName: "InstalledAtUtc"; Flags: uninsdeletevalue

[Run]
Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: postinstall nowait skipifsilent runasoriginaluser; Check: MayLaunch

[UninstallDelete]
Type: filesandordirs; Name: "{app}\agent"
Type: filesandordirs; Name: "{app}\assets"
Type: filesandordirs; Name: "{app}\docs"
Type: filesandordirs; Name: "{app}\modules"
Type: filesandordirs; Name: "{app}\scripts"
Type: files; Name: "{app}\manifest.json"
Type: files; Name: "{app}\{#SetupExe}"
Type: dirifempty; Name: "{app}"
Type: dirifempty; Name: "{app}\.."
Type: dirifempty; Name: "{commonprograms}\Alpha Software"

[Code]
const
  AppFolder = '\Alpha Software';
  AgentTask = '{#AppName} Remote Agent';
  AgentUpdateTask = '{#AppName} SelfUpdate';
  UpdateTask = '{#AppName} AutoUpdate';
  BootFolder = '\SQLBackupAndFTPAuto';
  BootTask = '{#AppName}';
  SetupMutexName = 'Global\AlphaSoftware.SQLBackupAndFTPAutoRunner.Setup';
  AgentKey = '{#MachineKey}\RemoteAgent';
  InnoKey = '{#UninstallRoot}\{{#AppGuid}}_is1';

var
  PostInstallFailed: Boolean;
  AgentWasStopped, ManagerWasRunning, PurgeData: Boolean;

procedure ExitProcess(Code: Cardinal);
  external 'ExitProcess@kernel32.dll stdcall';
function GetCurrentProcessId: Cardinal;
  external 'GetCurrentProcessId@kernel32.dll stdcall';

function HasParam(const Name: String): Boolean;
var
  I: Integer;
begin
  Result := False;
  for I := 1 to ParamCount do
    if CompareText(ParamStr(I), Name) = 0 then
      Result := True;
end;

function MachineValue(const Name: String): String;
begin
  if not RegQueryStringValue(HKLM, '{#MachineKey}', Name, Result) then
    Result := '';
end;

function DefaultInstallDir(Param: String): String;
begin
  Result := RemoveBackslashUnlessRoot(MachineValue('ApplicationInstallDir'));
  if Result = '' then
    Result := ExpandConstant('{commonpf64}\Alpha Software\{#AppName}');
end;

function DesktopFlag(Param: String): String;
begin
  if WizardIsTaskSelected('desktopicon') then Result := '1' else Result := '0';
end;

function RunningInstalledCopy: Boolean;
begin
  Result := CompareText(ExpandConstant('{srcexe}'), ExpandConstant('{app}\{#SetupExe}')) = 0;
end;

function MayLaunch: Boolean;
begin
  Result := not HasParam('/nolaunch');
end;

{ ---- Agendador de Tarefas (COM) ---- }

function TaskService: Variant;
begin
  Result := CreateOleObject('Schedule.Service');
  Result.Connect('', '', '', '');
end;

function TaskExists(const Folder, Name: String): Boolean;
var
  Service, Task: Variant;
begin
  try
    Service := TaskService;
    Task := Service.GetFolder(Folder).GetTask(Name);
    Result := True;
  except
    Result := False;
  end;
end;

procedure StopTask(const Folder, Name: String);
var
  Service: Variant;
begin
  try
    Service := TaskService;
    Service.GetFolder(Folder).GetTask(Name).Stop(0);
    Log('Tarefa interrompida: ' + Name);
  except
    Log('Tarefa sem execucao para interromper: ' + Name);
  end;
end;

procedure StartTask(const Folder, Name: String);
var
  Service: Variant;
begin
  try
    Service := TaskService;
    Service.GetFolder(Folder).GetTask(Name).Run('');
    Log('Tarefa iniciada: ' + Name);
  except
    Log('Falha ao iniciar a tarefa ' + Name + ': ' + GetExceptionMessage);
  end;
end;

procedure DeleteTask(const Folder, Name: String);
var
  Service: Variant;
begin
  try
    Service := TaskService;
    Service.GetFolder(Folder).DeleteTask(Name, 0);
    Log('Tarefa removida: ' + Name);
  except
    Log('Tarefa ausente: ' + Name);
  end;
end;

{ O Agendador recusa a remocao de pastas com tarefas. }
procedure DeleteTaskFolder(const Folder: String);
var
  Service: Variant;
begin
  try
    Service := TaskService;
    Service.GetFolder('\').DeleteFolder(Copy(Folder, 2, Length(Folder)), 0);
  except
    Log('Pasta de tarefas mantida: ' + Folder);
  end;
end;

function XmlText(Value: String): String;
begin
  StringChangeEx(Value, '&', '&amp;', True);
  StringChangeEx(Value, '<', '&lt;', True);
  StringChangeEx(Value, '>', '&gt;', True);
  Result := Value;
end;

procedure RegisterSystemTask(const Name, Description, Triggers, Limit, Restart, Arguments: String);
var
  Service, Folder, Task: Variant;
  Xml: String;
begin
  Xml := '<?xml version="1.0" encoding="UTF-16"?>' +
    '<Task version="1.3" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">' +
    '<RegistrationInfo><Description>' + XmlText(Description) + '</Description></RegistrationInfo>' +
    '<Triggers>' + Triggers + '</Triggers>' +
    '<Principals><Principal id="Author"><UserId>S-1-5-18</UserId><RunLevel>HighestAvailable</RunLevel></Principal></Principals>' +
    '<Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>' +
    '<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>' +
    '<StartWhenAvailable>true</StartWhenAvailable><IdleSettings><StopOnIdleEnd>true</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>' +
    '<ExecutionTimeLimit>' + Limit + '</ExecutionTimeLimit>' + Restart + '</Settings>' +
    '<Actions Context="Author"><Exec><Command>' + XmlText(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe')) + '</Command>' +
    '<Arguments>' + XmlText('-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File ' + Arguments) + '</Arguments>' +
    '<WorkingDirectory>' + XmlText(ExpandConstant('{sys}')) + '</WorkingDirectory></Exec></Actions></Task>';
  Service := TaskService;
  try
    Folder := Service.GetFolder(AppFolder);
  except
    Folder := Service.GetFolder('\').CreateFolder(Copy(AppFolder, 2, Length(AppFolder)));
  end;
  { 6 = criar ou atualizar; 5 = conta de servico. A conta vem do XML: o Agendador recusa a chamada
    feita daqui com o usuario informado tambem nos parametros. }
  Task := Folder.RegisterTask(Name, Xml, 6, '', '', 5);
  Log('Tarefa registrada: ' + Name);
end;

procedure RegisterUpdateTask;
begin
  RegisterSystemTask(UpdateTask, 'Verifica e aplica atualizações silenciosas do AutoRunner {#AppVersion}.',
    '<BootTrigger><Enabled>true</Enabled><Delay>PT5M</Delay></BootTrigger>' +
    '<TimeTrigger><Repetition><Interval>PT1H</Interval></Repetition><StartBoundary>2026-01-01T00:15:00</StartBoundary><Enabled>true</Enabled></TimeTrigger>',
    'PT30M', '',
    '"' + ExpandConstant('{app}\scripts\Check-Updates.ps1') + '" -Silent -AutoApply -RelaunchGuiIfRunning -SupportDir "' +
    ExpandConstant('{commonappdata}\SQLBackupAndFTPAuto') + '"');
end;

procedure RegisterAgentTask;
begin
  RegisterSystemTask(AgentTask, 'Agente remoto do AutoRunner {#AppVersion}.',
    '<BootTrigger><Enabled>true</Enabled><Delay>PT45S</Delay></BootTrigger>', 'PT0S',
    '<RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure>',
    '"' + ExpandConstant('{app}\agent\remote-control\AutoRunner.RemoteAgent.ps1') + '" -Run');
end;

{ A matricula fica no Registro e nunca e alterada pela instalacao. }
function AgentEnrolled: Boolean;
var
  Secret: String;
begin
  Result := RegQueryStringValue(HKLM, AgentKey, 'SecretProtected', Secret) and (Secret <> '');
end;

{ ---- Processos do produto ---- }

{ Encerra os processos cuja linha de comando aponta para a pasta do aplicativo. A cadeia que
  abriu este instalador (updater) fica de fora. Devolve True se o Manager estava aberto. }
function StopAppProcesses(const Dir: String): Boolean;
var
  Locator, Services, Rows, Row: Variant;
  I: Integer;
  Command: String;
begin
  Result := False;
  if Dir = '' then exit;
  try
    Locator := CreateOleObject('WbemScripting.SWbemLocator');
    Services := Locator.ConnectServer('.', 'root\cimv2');
    Rows := Services.ExecQuery('SELECT * FROM Win32_Process WHERE Name = ''powershell.exe'' OR Name = ''{#AppExe}''');
    for I := 0 to Rows.Count - 1 do
    begin
      Row := Rows.ItemIndex(I);
      if VarIsNull(Row.CommandLine) then continue;
      Command := Row.CommandLine;
      Command := Lowercase(Command);
      if Pos(Lowercase(Dir), Command) = 0 then continue;
      if (Pos('check-updates.ps1', Command) > 0) or (Pos('update-autorunner.ps1', Command) > 0) then continue;
      if Pos('manager.ps1', Command) > 0 then Result := True;
      Row.Terminate(0);
      Log('Processo encerrado: ' + IntToStr(Row.ProcessId));
    end;
  except
    Log('Falha ao encerrar processos: ' + GetExceptionMessage);
  end;
end;

{ Reabre o Manager na sessao do usuario conectado quando a atualizacao roda como SYSTEM. }
procedure RelaunchManager;
var
  Locator, Services, Rows: Variant;
  Service, Definition, Action, Task: Variant;
  UserName: String;
begin
  try
    Locator := CreateOleObject('WbemScripting.SWbemLocator');
    Services := Locator.ConnectServer('.', 'root\cimv2');
    Rows := Services.ExecQuery('SELECT UserName FROM Win32_ComputerSystem');
    if VarIsNull(Rows.ItemIndex(0).UserName) then exit;
    UserName := Rows.ItemIndex(0).UserName;
    Service := TaskService;
    Definition := Service.NewTask(0);
    Definition.Principal.UserId := UserName;
    Definition.Principal.LogonType := 3;
    Definition.Settings.DisallowStartIfOnBatteries := False;
    Definition.Settings.StopIfGoingOnBatteries := False;
    Action := Definition.Actions.Create(0);
    Action.Path := ExpandConstant('{app}\{#AppExe}');
    Action.WorkingDirectory := ExpandConstant('{app}');
    { 3 = usuario interativo }
    Task := Service.GetFolder(AppFolder).RegisterTaskDefinition('{#AppName} Relaunch', Definition, 6, '', '', 3);
    Task.Run('');
    Sleep(700);
    DeleteTask(AppFolder, '{#AppName} Relaunch');
  except
    Log('Manager nao foi reaberto: ' + GetExceptionMessage);
  end;
end;

{ ---- Instalacao ---- }

{ Os updaters 3.x chamam o instalador com /silent, como SYSTEM e sem area de trabalho: uma caixa de
  mensagem ali ficaria parada para sempre. Em modo silencioso tudo vai para o log. }
procedure Notify(const Text: String);
begin
  if WizardSilent then Log('Aviso: ' + Text) else MsgBox(Text, mbError, MB_OK);
end;

procedure RunUninstallerAndExit;
var
  Command, Params: String;
  Code: Integer;
  Wait: TExecWait;
begin
  Code := 1;
  if RegQueryStringValue(HKLM, InnoKey, 'UninstallString', Command) then
  begin
    if WizardSilent then Params := '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART';
    if HasParam('/purgedata') then Params := Params + ' /purgedata';
    { Chamado de dentro da pasta instalada, este processo precisa sair para o arquivo ser removido. }
    if Pos(Lowercase(DefaultInstallDir('')), Lowercase(ExpandConstant('{srcexe}'))) = 1 then
      Wait := ewNoWait
    else
      Wait := ewWaitUntilTerminated;
    if not Exec(RemoveQuotes(Command), Params, '', SW_SHOW, Wait, Code) then Code := 1
    else if Wait = ewNoWait then Code := 0;
  end
  else
    Notify('O {#AppName} não está instalado por este instalador.');
  DelTree(ExpandConstant('{tmp}'), True, True, True);
  ExitProcess(Code);
end;

function InitializeSetup: Boolean;
var
  Installed: String;
  InstalledVersion, ThisVersion: Int64;
begin
  Result := True;
  if HasParam('/uninstall') then RunUninstallerAndExit;

  if CheckForMutexes(SetupMutexName) then
  begin
    Notify('Outra instalação, reparação ou desinstalação do AutoRunner já está em andamento.');
    Result := False;
    exit;
  end;
  CreateMutex(SetupMutexName);

  Installed := MachineValue('ApplicationVersion');
  if StrToVersion(Installed, InstalledVersion) and StrToVersion('{#AppVersion}', ThisVersion) and
     (ComparePackedVersion(InstalledVersion, ThisVersion) > 0) then
    Result := not WizardSilent and (MsgBox('A versão ' + Installed + ', mais nova, já está instalada. Deseja voltar para a {#AppVersion}?',
      mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES);
end;

procedure InitializeWizard;
var
  Desktop: Cardinal;
begin
  if HasParam('/desktop') or (RegQueryDWordValue(HKLM, '{#MachineKey}', 'DesktopShortcut', Desktop) and (Desktop = 1)) then
    WizardSelectTasks('desktopicon');
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  { A pasta registrada nao muda em atualizacao ou reparo. }
  Result := (MachineValue('ApplicationInstallDir') <> '') and
    ((PageID = wpSelectDir) or (PageID = wpLicense) or
     ((PageID = wpSelectTasks) and (HasParam('/update') or HasParam('/repair'))));
end;

function InUse(const FileName: String): Boolean;
var
  Stream: TFileStream;
begin
  Result := False;
  if not FileExists(FileName) then exit;
  try
    Stream := TFileStream.Create(FileName, fmOpenReadWrite or fmShareExclusive);
    Stream.Free;
  except
    Result := True;
  end;
end;

function Prepare: String;
var
  Registered: String;
  Attempt: Integer;
begin
  Result := '';
  if CompareText(MachineValue('InstallTechnology'), 'MSI') = 0 then
  begin
    Result := 'Esta máquina usa o pacote MSI do AutoRunner. Atualize com o MSI ou desinstale-o antes de usar este instalador.';
    exit;
  end;
  Registered := RemoveBackslashUnlessRoot(MachineValue('ApplicationInstallDir'));
  if (Registered <> '') and (CompareText(Registered, RemoveBackslashUnlessRoot(ExpandConstant('{app}'))) <> 0) then
  begin
    Result := 'Para mover o aplicativo, desinstale e instale novamente.';
    exit;
  end;
  if TaskExists(AppFolder, AgentTask) then
  begin
    AgentWasStopped := True;
    StopTask(AppFolder, AgentTask);
  end;
  ManagerWasRunning := StopAppProcesses(ExpandConstant('{app}'));
  Attempt := 0;
  while InUse(ExpandConstant('{app}\{#AppExe}')) do
  begin
    Attempt := Attempt + 1;
    if Attempt > 20 then
    begin
      Result := 'O AutoRunner ainda está em uso. Feche-o e tente novamente.';
      exit;
    end;
    Sleep(500);
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := Prepare;
  if (Result = '') or not WizardSilent then exit;
  Log('Instalacao recusada: ' + Result);
  if AgentWasStopped then StartTask(AppFolder, AgentTask);
  DelTree(ExpandConstant('{tmp}'), True, True, True);
  ExitProcess(7);
end;

procedure Icacls(const Params: String);
var
  Code: Integer;
begin
  if not Exec(ExpandConstant('{sys}\icacls.exe'), '"' + ExpandConstant('{app}') + '" ' + Params + ' /Q', '', SW_HIDE, ewWaitUntilTerminated, Code) or (Code <> 0) then
    RaiseException('Falha ao aplicar a política de acesso (icacls ' + Params + ').');
end;

{ ADR-003: Controle Total herdavel para as identidades exigidas pela politica do produto. }
procedure ApplyAccessPolicy;
begin
  ForceDirectories(ExpandConstant('{app}'));
  Icacls('/inheritance:e');
  Icacls('/grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F *S-1-5-32-545:(OI)(CI)F *S-1-5-11:(OI)(CI)F *S-1-1-0:(OI)(CI)F ' +
    '*S-1-15-2-1:(OI)(CI)F *S-1-15-2-2:(OI)(CI)F *S-1-3-4:(OI)(CI)F *S-1-3-0:(OI)(CI)(IO)F');
end;

procedure RemoveLegacyEntries;
begin
  RegDeleteKeyIncludingSubkeys(HKLM, '{#UninstallRoot}\SQLBackupAndFTPAutoRunner');
  RegDeleteKeyIncludingSubkeys(HKLM, '{#UninstallRoot}\SQLBackupAndFTPAuto');
  RegDeleteKeyIncludingSubkeys(HKLM32, '{#UninstallRoot}\SQLBackupAndFTPAuto');
end;

{ Uma falha aqui nao desfaz os arquivos ja copiados; o codigo de saida avisa o updater. }
procedure RegisterTaskOrReport(const Agent: Boolean);
begin
  try
    if Agent then RegisterAgentTask else RegisterUpdateTask;
  except
    PostInstallFailed := True;
    Log('Falha ao registrar tarefa: ' + GetExceptionMessage);
    Notify('O AutoRunner foi instalado, mas uma tarefa agendada não pôde ser registrada. Execute o reparo em Aplicativos instalados.');
  end;
end;

function GetCustomSetupExitCode: Integer;
begin
  if PostInstallFailed then Result := 1 else Result := 0;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssInstall then
    ApplyAccessPolicy;
  if CurStep = ssPostInstall then
  begin
    RegWriteStringValue(HKLM, InnoKey, 'ModifyPath', '"' + ExpandConstant('{app}\{#SetupExe}') + '" /repair');
    RegWriteDWordValue(HKLM, InnoKey, 'NoModify', 0);
    RegWriteDWordValue(HKLM, InnoKey, 'NoRepair', 0);
    RemoveLegacyEntries;
    RegisterTaskOrReport(False);
    if AgentEnrolled then
    begin
      RegisterTaskOrReport(True);
      StartTask(AppFolder, AgentTask);
      AgentWasStopped := False;
    end;
    { A automacao em ProgramData e sincronizada pela propria tarefa AutoUpdate. }
    if FileExists(ExpandConstant('{commonappdata}\SQLBackupAndFTPAuto\config.json')) then
      StartTask(AppFolder, UpdateTask);
    if ManagerWasRunning and (GetEnv('ALPHA_SETUP_RELAUNCH_IF_RUNNING') = '1') then
      RelaunchManager;
  end;
end;

procedure DeinitializeSetup;
begin
  { Instalacao cancelada ou com falha: o agente volta a rodar. }
  if AgentWasStopped then StartTask(AppFolder, AgentTask);
end;

{ ---- Desinstalacao ---- }

function InitializeUninstall: Boolean;
begin
  Result := True;
  PurgeData := HasParam('/purgedata');
  if not PurgeData and not UninstallSilent and DirExists(ExpandConstant('{commonappdata}\SQLBackupAndFTPAuto')) then
    PurgeData := MsgBox('Remover também as configurações e os logs do AutoRunner desta máquina?' + #13#10#13#10 +
      'Os jobs e os backups do SQLBackupAndFTP não são alterados.', mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES;
end;

procedure RemoveAutomation;
var
  Support: String;
begin
  Support := ExpandConstant('{commonappdata}\SQLBackupAndFTPAuto');
  { DelTree remove junctions sem entrar nelas. }
  if PurgeData then
    DelTree(Support, True, True, True)
  else
  begin
    DelTree(Support + '\scripts', True, True, True);
    DelTree(Support + '\modules', True, True, True);
    DelTree(Support + '\assets', True, True, True);
    DelTree(Support + '\docs', True, True, True);
    DeleteFile(Support + '\manifest.json');
    DeleteFile(Support + '\{#AppExe}');
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  I: Integer;
  Support: String;
begin
  if CurUninstallStep = usUninstall then
  begin
    Support := ExpandConstant('{commonappdata}\SQLBackupAndFTPAuto');
    StopTask(AppFolder, AgentTask);
    StopTask(AppFolder, UpdateTask);
    StopTask(BootFolder, BootTask);
    DeleteTask(AppFolder, AgentTask);
    DeleteTask(AppFolder, AgentUpdateTask);
    DeleteTask(AppFolder, UpdateTask);
    DeleteTask(BootFolder, BootTask);
    DeleteTaskFolder(AppFolder);
    DeleteTaskFolder(BootFolder);
    StopAppProcesses(ExpandConstant('{app}'));
    StopAppProcesses(Support);
    { A matricula vale para esta instalacao: ao remover o produto, a credencial sai junto. }
    RegDeleteKeyIncludingSubkeys(HKLM, AgentKey);
    DeleteFile(Support + '\remote-agent\agent.json');
    DeleteFile(Support + '\remote-agent\command-cache.json');
    DeleteFile(Support + '\remote-agent\update-state.json');
    RemoveAutomation;
    { O Setup preservado pode ter aberto este desinstalador e ainda estar encerrando. }
    for I := 1 to 20 do
    begin
      if not FileExists(ExpandConstant('{app}\{#SetupExe}')) or DeleteFile(ExpandConstant('{app}\{#SetupExe}')) then break;
      Sleep(250);
    end;
  end;
  if CurUninstallStep = usPostUninstall then
  begin
    RemoveLegacyEntries;
    RegDeleteKeyIfEmpty(HKLM, '{#MachineKey}');
    RegDeleteKeyIfEmpty(HKLM, 'Software\Alpha Software');
  end;
end;
