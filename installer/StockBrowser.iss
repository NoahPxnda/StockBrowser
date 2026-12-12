; DaVinci Stock Browser installer (Inno Setup 6). Built by installer\build.ps1, which passes:
;   /DAppVersion=1.1.0  /DSourceDir=<staged plugin folder>  /DOutputDir=<dist folder>
;
; What it does:
;   - installs the panel into Resolve's Workflow Integration Plugins folder;
;   - copies WorkflowIntegration.node from the user's own Resolve install (it's Blackmagic's file,
;     so it isn't shipped here);
;   - offers to install ffmpeg, yt-dlp and Deno with winget when they're missing;
;   - lets normal users write to the panel's folder, so the panel can update itself later.
; Uninstalling removes the panel only: downloads, the library and settings stay.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\plugin"
#endif
#ifndef OutputDir
  #define OutputDir "..\dist"
#endif

[Setup]
AppId={{7E1F2C2A-4C1B-4C5E-9F0A-5B2D3C9E8A11}
AppName=DaVinci Stock Browser
AppVersion={#AppVersion}
AppVerName=DaVinci Stock Browser {#AppVersion}
AppPublisher=noahp
DefaultDirName={commonappdata}\Blackmagic Design\DaVinci Resolve\Support\Workflow Integration Plugins\com.noahp.stockbrowser
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=no
PrivilegesRequired=admin
OutputDir={#OutputDir}
OutputBaseFilename=StockBrowser-Setup-{#AppVersion}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName=DaVinci Stock Browser
SetupIconFile={#SourceDir}\img\app.ico
UninstallDisplayIcon={app}\img\app.ico
CloseApplications=no

[Messages]
WelcomeLabel2=This installs DaVinci Stock Browser, a panel for DaVinci Resolve Studio to search, preview and add free stock videos, images, GIFs, sound effects and music.%n%nIf Resolve is open, close it first.
FinishedLabel=Done. Start DaVinci Resolve and open Workspace > Workflow Integrations > DaVinci Stock Browser.%n%nIn the panel's Settings, add the free API keys for the sites you want (each site has a "get one" link).

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Excludes: "mock-api.js"; Flags: recursesubdirs createallsubdirs ignoreversion

[Dirs]
; The panel updates itself in place, without asking for admin rights.
Name: "{app}"; Permissions: users-modify

[Tasks]
Name: ffmpeg; Description: "Install ffmpeg (for waveforms, covers, normalizing and converting)"; Check: not HasTool('ffmpeg')
Name: ytdlp; Description: "Install yt-dlp (for YouTube, playlists and pasted links)"; Check: not HasTool('yt-dlp')
Name: deno; Description: "Install Deno (YouTube needs it)"; Check: not HasTool('deno')

[Run]
Filename: "{cmd}"; Parameters: "/c winget install --id Gyan.FFmpeg -e --silent --accept-source-agreements --accept-package-agreements"; StatusMsg: "Installing ffmpeg (this can take a minute)..."; Tasks: ffmpeg; Flags: runhidden waituntilterminated
Filename: "{cmd}"; Parameters: "/c winget install --id yt-dlp.yt-dlp -e --silent --accept-source-agreements --accept-package-agreements"; StatusMsg: "Installing yt-dlp..."; Tasks: ytdlp; Flags: runhidden waituntilterminated
Filename: "{cmd}"; Parameters: "/c winget install --id DenoLand.Deno -e --silent --accept-source-agreements --accept-package-agreements"; StatusMsg: "Installing Deno..."; Tasks: deno; Flags: runhidden waituntilterminated

[UninstallDelete]
Type: filesandordirs; Name: "{app}"

[Code]
const
  WIModule = '\Blackmagic Design\DaVinci Resolve\Support\Developer\Workflow Integrations\Examples\SamplePlugin\WorkflowIntegration.node';

function WIPath: String;
begin
  Result := ExpandConstant('{commonappdata}') + WIModule;
end;

// Workflow Integration panels only exist in DaVinci Resolve Studio; its install brings the module.
function InitializeSetup: Boolean;
begin
  Result := FileExists(WIPath);
  if not Result then
    MsgBox('DaVinci Resolve Studio wasn''t found on this PC.' + #13#10#13#10 +
      'DaVinci Stock Browser is a panel for DaVinci Resolve Studio (Workflow Integrations are a Studio feature). ' +
      'Install Resolve Studio first, then run this installer again.', mbError, MB_OK);
end;

// ffmpeg / yt-dlp on PATH, or where winget puts its links.
function HasTool(Name: String): Boolean;
var
  Code: Integer;
begin
  Result := FileExists(ExpandConstant('{localappdata}\Microsoft\WinGet\Links\') + Name + '.exe');
  if not Result then
    Result := Exec(ExpandConstant('{cmd}'), '/c where ' + Name, '', SW_HIDE, ewWaitUntilTerminated, Code) and (Code = 0);
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  // While the panel is open this file is locked; it's the same file anyway, so a failed copy is fine.
  if CurStep = ssPostInstall then
    CopyFile(WIPath, ExpandConstant('{app}\WorkflowIntegration.node'), False);
end;
