; Room Scanner engine: Windows setup (Inno Setup 6.5 or later).
;
; Build: npm run build:engine && node engine/installer/prepare.ts && iscc engine\installer\room-scanner-engine.iss
; (GitHub Actions does this: .github/workflows/engine-setup.yml.)
;
; Design rules, so the setup is transparent and nothing it does looks like malware:
;   - a standard installer with a wizard, an entry in Settings > Apps and an uninstaller;
;   - installs for the current user only, no administrator rights, no services, no drivers;
;   - no scripts: no PowerShell, no batch files, no VBScript, nothing hidden;
;   - every download is pinned at build time to an exact URL and SHA-256 (build\downloads.iss);
;   - the engine runs in its own console window (titled "Room Scanner engine", or "Motor de Room
;     Scanner" in Spanish), started from the Start menu; starting it at sign-in is an option, off
;     by default, in a minimized window;
;   - every name the user sees is in the setup's language, Spanish or English, never mixed: the
;     shortcuts pass --lang={language}, so the engine's window and its folders in Documents
;     (Inbox/Models or Entrada/Modelos) follow the wizard's choice.

#if VER < EncodeVer(6, 5, 0)
  #error Inno Setup 6.5 or later is required (downloads with SHA-256 checks)
#endif

#include "build\version.iss"
#define AppUrl "https://room-scanner.pages.dev/engine.html"
#define NodeExe "{app}\node\node.exe"
; Doubled quotes: Inno Setup turns them into one inside a quoted parameter.
#define EngineArgs '""{app}\engine.mjs"" --lang={language}'

[Setup]
AppId={{F2E26D88-140D-4F3D-81C7-C529A61A8285}
AppName={cm:AppName}
AppVersion={#AppVersion}
AppVerName={cm:AppName} {#AppVersion}
AppPublisher=Room Scanner
AppCopyright=Copyright (c) 2026 dsanchezme
AppPublisherURL={#AppUrl}
AppSupportURL={#AppUrl}
AppUpdatesURL={#AppUrl}
VersionInfoVersion={#AppVersion}
VersionInfoCompany=Room Scanner
VersionInfoCopyright=Copyright (c) 2026 dsanchezme
VersionInfoDescription=Room Scanner engine setup
VersionInfoProductName=Room Scanner engine
VersionInfoProductVersion={#AppVersion}
DefaultDirName={autopf}\RoomScanner
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
ArchiveExtraction=full
WizardStyle=modern
Compression=lzma2/max
SolidCompression=yes
OutputDir=build\output
OutputBaseFilename=RoomScannerEngineSetup
UninstallDisplayName={cm:AppName}
UninstallDisplayIcon={#NodeExe}
SetupLogging=yes
CloseApplications=yes

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"; InfoBeforeFile: "about-en.txt"
Name: "es"; MessagesFile: "compiler:Languages\Spanish.isl"; InfoBeforeFile: "about-es.txt"

[CustomMessages]
en.AppName=Room Scanner engine
es.AppName=Motor de Room Scanner
en.InboxFolder=Inbox
es.InboxFolder=Entrada
en.ModelsFolder=Models
es.ModelsFolder=Modelos
en.TaskGpu=Use my NVIDIA graphics card (faster; the download is larger)
es.TaskGpu=Usar mi tarjeta gráfica NVIDIA (más rápido; la descarga es más grande)
en.TaskAutostart=Start the engine when I sign in to Windows (in a minimized window)
es.TaskAutostart=Iniciar el motor al iniciar sesión en Windows (en una ventana minimizada)
en.StartNow=Start the engine now
es.StartNow=Iniciar el motor ahora
en.OpenApp=Open the Room Scanner app
es.OpenApp=Abrir la app Room Scanner
en.Comment=Processes Room Scanner captures into 3D models. Close its window to stop it.
es.Comment=Procesa las capturas de Room Scanner en modelos 3D. Cierra su ventana para detenerlo.

[Tasks]
Name: "gpu"; Description: "{cm:TaskGpu}"; Check: HasNvidiaGpu
Name: "autostart"; Description: "{cm:TaskAutostart}"; Flags: unchecked

[InstallDelete]
; Tools are downloaded fresh on every install or update.
Type: filesandordirs; Name: "{app}\tools"
; Leftovers of the script installer used before version 0.3.0 (the data folder is kept).
Type: files; Name: "{userstartup}\Room Scanner engine.lnk"
; Shortcuts of a previous install, in either language (their names are translated).
Type: files; Name: "{userstartup}\Motor de Room Scanner.lnk"
Type: files; Name: "{autoprograms}\Room Scanner engine.lnk"
Type: files; Name: "{autoprograms}\Motor de Room Scanner.lnk"
Type: filesandordirs; Name: "{userprograms}\Room Scanner"
Type: files; Name: "{localappdata}\RoomScanner\start-engine.vbs"
Type: files; Name: "{localappdata}\RoomScanner\uninstall.ps1"
Type: filesandordirs; Name: "{localappdata}\RoomScanner\node"
Type: filesandordirs; Name: "{localappdata}\RoomScanner\colmap"
Type: filesandordirs; Name: "{localappdata}\RoomScanner\openmvs"
Type: filesandordirs; Name: "{localappdata}\RoomScanner\openmvs-cuda"
Type: filesandordirs; Name: "{localappdata}\RoomScanner\engine"
Type: filesandordirs; Name: "{localappdata}\RoomScanner\downloads"

[Dirs]
Name: "{userdocs}\Room Scanner\{cm:InboxFolder}"; Flags: uninsneveruninstall
Name: "{userdocs}\Room Scanner\{cm:ModelsFolder}"; Flags: uninsneveruninstall

[Files]
Source: "build\engine.mjs"; DestDir: "{app}"; Flags: ignoreversion
Source: "build\node\node.exe"; DestDir: "{app}\node"; Flags: ignoreversion
Source: "build\node\LICENSE.txt"; DestDir: "{app}\node"; Flags: ignoreversion
Source: "about-en.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "about-es.txt"; DestDir: "{app}"; Flags: ignoreversion
#include "build\downloads.iss"

[Icons]
Name: "{autoprograms}\{cm:AppName}"; Filename: "{#NodeExe}"; Parameters: "{#EngineArgs}"; WorkingDir: "{app}"; Comment: "{cm:Comment}"
Name: "{autostartup}\{cm:AppName}"; Filename: "{#NodeExe}"; Parameters: "{#EngineArgs}"; WorkingDir: "{app}"; Comment: "{cm:Comment}"; Flags: runminimized; Tasks: autostart

[Run]
Filename: "{#NodeExe}"; Parameters: "{#EngineArgs}"; WorkingDir: "{app}"; Description: "{cm:StartNow}"; Flags: postinstall nowait runminimized skipifsilent
Filename: "https://room-scanner.pages.dev/#/pc"; Description: "{cm:OpenApp}"; Flags: postinstall shellexec nowait skipifsilent

[UninstallDelete]
; Unpacked archives and the settings file are not tracked file by file.
Type: filesandordirs; Name: "{app}\tools"
Type: files; Name: "{app}\config.json"
; Jobs, logs and the engine's Google sign-in. Captures and models in Documents are kept.
Type: filesandordirs; Name: "{localappdata}\RoomScanner"

[Code]
function HasNvidiaGpu: Boolean;
begin
  Result := FileExists(ExpandConstant('{sys}\nvidia-smi.exe')) or
    FileExists(ExpandConstant('{commonpf64}\NVIDIA Corporation\NVSMI\nvidia-smi.exe'));
end;

{ Stops a running engine (this one, or the one the old script installer set up) so its files
  can be replaced or removed. Only node.exe processes running Room Scanner's engine.mjs. }
procedure StopEngine;
var
  Locator, Service, Processes, Process: Variant;
  CommandLine: String;
  I: Integer;
begin
  try
    Locator := CreateOleObject('WbemScripting.SWbemLocator');
    Service := Locator.ConnectServer('.', 'root\CIMV2');
    Processes := Service.ExecQuery('SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name = ''node.exe''');
    for I := 0 to Processes.Count - 1 do
    begin
      Process := Processes.ItemIndex(I);
      if not VarIsNull(Process.CommandLine) then
      begin
        CommandLine := Process.CommandLine; { a Variant: assign it before using it as a string }
        CommandLine := Lowercase(CommandLine);
        if (Pos('engine.mjs', CommandLine) > 0) and
           ((Pos('room scanner engine', CommandLine) > 0) or (Pos('roomscanner', CommandLine) > 0)) then
          Process.Terminate();
      end;
    end;
  except
    Log('Could not look for a running engine: ' + GetExceptionMessage);
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  StopEngine;
  Result := '';
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Device: String;
begin
  if CurStep = ssPostInstall then
  begin
    if WizardIsTaskSelected('gpu') then Device := 'auto' else Device := 'cpu';
    SaveStringToFile(ExpandConstant('{app}\config.json'), '{ "device": "' + Device + '" }', False);
  end;
end;

function InitializeUninstall: Boolean;
begin
  StopEngine;
  Result := True;
end;
