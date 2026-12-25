; Stock Browser installer (Inno Setup 6). Built by installer\build.ps1, which passes:
;   /DAppVersion=1.1.0  /DSourceDir=<staged plugin folder>  /DOutputDir=<dist folder>
;
; What it does:
;   - installs the panel into Resolve's Workflow Integration Plugins folder;
;   - copies WorkflowIntegration.node from the user's own Resolve install (it's Blackmagic's file,
;     so it isn't shipped here);
;   - offers to install ffmpeg, yt-dlp and Deno with winget when they're missing, each in a folder the user can change,
;     and says so when that fails. They are separate programs: removing Stock Browser leaves them;
;   - lets normal users write to the panel's folder, so the panel can update itself later.
; Uninstalling removes the panel only: downloads, the library, settings and the helper tools stay. It has a window of
; its own (InitializeUninstall), which runs the silent uninstaller.
;
; The look (dark full-window art, no title bar, problems shown inside the window) is the standard for every version.
; Pictures: installer\art. Check it without touching the real panel: tools\check-installer.ps1, which builds with /DDemo.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\plugin"
#endif
#ifndef OutputDir
  #define OutputDir "..\dist"
#endif
#ifndef NeedMB
  #define NeedMB "20"
#endif

[Setup]
#ifdef Demo
; A test build: installs to /demo=<folder>, and /state=<problem> fakes a problem /fails=<n> times.
AppId=StockBrowserInstallerCheck
DefaultDirName={param:demo}
UsePreviousAppDir=no
PrivilegesRequired=lowest
OutputBaseFilename=StockBrowser-InstallerCheck
#else
AppId={{7E1F2C2A-4C1B-4C5E-9F0A-5B2D3C9E8A11}
DefaultDirName={commonappdata}\Blackmagic Design\DaVinci Resolve\Support\Workflow Integration Plugins\com.noahp.stockbrowser
PrivilegesRequired=admin
OutputBaseFilename=StockBrowser-Setup-{#AppVersion}
#endif
AppName=Stock Browser
AppVersion={#AppVersion}
AppVerName=Stock Browser {#AppVersion}
AppPublisher=noahp
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
DisableWelcomePage=no
OutputDir={#OutputDir}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern dark windows11 hidebevels
WizardBackColor=#121214
WizardBackImageFile=art\back.png
WizardImageFile={#SourceDir}\img\app.png
UninstallDisplayName=Stock Browser
SetupIconFile={#SourceDir}\img\app.ico
UninstallDisplayIcon={app}\img\app.ico
CloseApplications=no

[Messages]
SetupWindowTitle=%1
SetupAppTitle=Stock Browser
UninstallAppTitle=Stock Browser
UninstallAppFullTitle=Remove %1
ErrorTitle=Stock Browser
WelcomeLabel1=Stock Browser
WelcomeLabel2=Free stock videos, images, GIFs, sound effects and music, right inside DaVinci Resolve Studio.%n%nIf Resolve is open, close it first.
ClickNext=
WizardSelectTasks=Helper tools
SelectTasksDesc=Free tools Stock Browser uses, installed separately in their own folders.
WizardPreparing=Getting ready
PreparingDesc=Checking your PC.
WizardInstalling=Installing
InstallingLabel=This usually takes a minute or two.
FinishedHeadingLabel=Ready to use
FinishedLabel=In DaVinci Resolve, open Workspace > Workflow Integrations > Stock Browser.%n%nThen add your free API keys in Settings. Each site has a "get one" link.
FinishedLabelNoIcons=In DaVinci Resolve, open Workspace > Workflow Integrations > Stock Browser.%n%nThen add your free API keys in Settings. Each site has a "get one" link.
ClickFinish=
SetupAborted=Stock Browser was not installed.%n%nFix the problem, then run this installer again.
AbortRetryIgnoreSelectAction=What do you want to do?
FileAbortRetryIgnoreSkipNotRecommended=&Skip this file (Stock Browser may not work)
FileAbortRetryIgnoreIgnoreNotRecommended=&Continue anyway (Stock Browser may not work)
ConfirmUninstall=Remove %1 from DaVinci Resolve?%n%nYour library, downloads and settings stay.

[Files]
; Used by the installer window itself; first, so they unpack fast.
Source: "art\*.png"; Flags: dontcopy
Source: "{#SourceDir}\img\app.png"; Flags: dontcopy
Source: "{#SourceDir}\fonts\Inter.ttf"; Flags: dontcopy
; The uninstaller has no access to the pictures above.
Source: "art\remove.png"; DestDir: "{app}\img"; Flags: ignoreversion
Source: "art\removed.png"; DestDir: "{app}\img"; Flags: ignoreversion
Source: "{#SourceDir}\*"; DestDir: "{app}"; Excludes: "mock-api.js"; Flags: recursesubdirs createallsubdirs ignoreversion

[Dirs]
; The panel updates itself in place, without asking for admin rights.
Name: "{app}"; Permissions: users-modify

[Tasks]
Name: ffmpeg; Description: "ffmpeg, for waveforms, covers and converting"; Check: not HasTool('ffmpeg')
Name: ytdlp; Description: "yt-dlp, for YouTube, playlists and pasted links"; Check: not HasTool('yt-dlp')
Name: deno; Description: "Deno, which YouTube needs"; Check: not HasTool('deno')

[UninstallDelete]
Type: filesandordirs; Name: "{app}"

[Code]
const
  WIModule = '\Blackmagic Design\DaVinci Resolve\Support\Developer\Workflow Integrations\Examples\SamplePlugin\WorkflowIntegration.node';
  { The panel's colours (plugin\css\app.css), as $BBGGRR }
  Bg = $141212; Raised = $242020; Hovered = $2C2727; Line = $3C3434; LineStrong = $4C4444;
  TextMain = $EFECEC; TextSoft = $B9B0B0; TextFaint = $988E8E; Orange = $3F74E8; OrangeHover = $669AFF; Ink = $060D1A;
  Red = $606AEF; RedHover = $8088FF;
  WM_SYSCOMMAND = $112; WM_COMMAND = $111;

type
  TFace = record
    Button: TNewButton;
    Edge, Fill: TPanel;
    Rounded: HWND; { showing a page can make the window anew, without its round corners }
  end;

var
  Track, Fill, MinBtn, CloseBtn, Strip, Cover, Ring, RingGap: TPanel;
  CoverImage: TBitmapImage;
  AccentTarget, Again: TNewButton;
  Faces: array of TFace;
  Rows: array of TPanel;
  Marks: array of TBitmapImage;
  FirstFocus, DragArea: HWND;
  Host: TSetupForm; { the installer's window, or the uninstaller's }
  MainColor, MainHover: TColor;
  Uninstalling, Removed: Boolean;
  UTitle, UBody: TNewStaticText;
  UImage: TBitmapImage;
  UMain, UOther: TNewButton;
  RemovedPng: TPngImage;
  RowTool: array of Integer;
  Paths: array of TNewStaticText;
  Change: array of TNewButton;
  ToolDir: array[0..2] of String;
  Keyboard: Boolean;
  WasDown, Busy, Blocked, Linked, NoTools: Boolean;
  Timer: LongWord;
  ToolTask, ToolName, ToolId: array[0..2] of String;
  Wanted, Got: array[0..2] of Boolean;
#ifdef Demo
  Fakes: Integer;
#endif

function AddFontResourceEx(Name: String; Flags, Res: LongWord): Integer; external 'AddFontResourceExW@gdi32.dll stdcall';
function RemoveFontResourceEx(Name: String; Flags, Res: LongWord): BOOL; external 'RemoveFontResourceExW@gdi32.dll stdcall';
function GetSystemMetrics(Index: Integer): Integer; external 'GetSystemMetrics@user32.dll stdcall';
function GetWindowLongW(Wnd: HWND; Index: Integer): LongWord; external 'GetWindowLongW@user32.dll stdcall';
function SetWindowLongW(Wnd: HWND; Index: Integer; Value: LongWord): LongWord; external 'SetWindowLongW@user32.dll stdcall';
function CreateRoundRectRgn(L, T, R, B, W, H: Integer): LongWord; external 'CreateRoundRectRgn@gdi32.dll stdcall';
function SetWindowRgn(Wnd: HWND; Rgn: LongWord; Redraw: BOOL): Integer; external 'SetWindowRgn@user32.dll stdcall';
function DwmSetWindowAttribute(Wnd: HWND; Attr: LongWord; var Value: LongWord; Size: LongWord): Integer; external 'DwmSetWindowAttribute@dwmapi.dll stdcall';
function SetTimer(Wnd, Id, Ms, Proc: LongWord): LongWord; external 'SetTimer@user32.dll stdcall';
function KillTimer(Wnd, Id: LongWord): BOOL; external 'KillTimer@user32.dll stdcall';
function GetCursorPos(var P: TPoint): BOOL; external 'GetCursorPos@user32.dll stdcall';
function WindowFromPoint(X, Y: Integer): HWND; external 'WindowFromPoint@user32.dll stdcall';
function GetAsyncKeyState(Key: Integer): Word; external 'GetAsyncKeyState@user32.dll stdcall';
function GetFocus: HWND; external 'GetFocus@user32.dll stdcall';
function ReleaseCapture: BOOL; external 'ReleaseCapture@user32.dll stdcall';
function PostMessageW(Wnd: HWND; Msg, W, L: LongWord): BOOL; external 'PostMessageW@user32.dll stdcall';
function GetDCEx(Wnd: HWND; Rgn, Flags: LongWord): LongWord; external 'GetDCEx@user32.dll stdcall';
function ReleaseDC(Wnd: HWND; DC: LongWord): Integer; external 'ReleaseDC@user32.dll stdcall';
function BitBlt(DC: LongWord; X, Y, W, H: Integer; Src: LongWord; SX, SY: Integer; Rop: LongWord): BOOL; external 'BitBlt@gdi32.dll stdcall';
function PatBlt(DC: LongWord; X, Y, W, H: Integer; Rop: LongWord): BOOL; external 'PatBlt@gdi32.dll stdcall';
function AlphaBlend(DC: LongWord; X, Y, W, H: Integer; Src: LongWord; SX, SY, SW, SH: Integer; Blend: LongWord): BOOL; external 'AlphaBlend@msimg32.dll stdcall';

{ ---------- What the PC has ---------- }

#ifdef Demo
function Fake(Name: String): Boolean;
begin
  Result := (ExpandConstant('{param:state}') = Name) and (Fakes < StrToIntDef(ExpandConstant('{param:fails|99}'), 99));
  if Result then Fakes := Fakes + 1;
end;
#endif

function WIPath: String;
begin
  Result := ExpandConstant('{commonappdata}') + WIModule;
end;

// Workflow Integration panels only exist in DaVinci Resolve Studio; its install brings the module.
function HasResolve: Boolean;
begin
  Result := FileExists(WIPath);
#ifdef Demo
  Result := not Fake('noresolve');
#endif
end;

function ResolveRunning: Boolean;
var Code: Integer;
begin
  Result := Exec(ExpandConstant('{cmd}'), '/c tasklist /fi "imagename eq Resolve.exe" /nh | find /i "Resolve.exe"', '', SW_HIDE, ewWaitUntilTerminated, Code) and (Code = 0);
#ifdef Demo
  Result := Fake('open');
#endif
end;

function FreeMB: Int64;
var Free, Total: Int64;
begin
  Result := {#NeedMB};
  if GetSpaceOnDisk64(ExpandConstant('{commonappdata}'), Free, Total) then Result := Free / 1048576;
#ifdef Demo
  if Fake('space') then Result := 3;
#endif
end;

// ffmpeg / yt-dlp on PATH, or where winget puts its links.
function HasTool(Name: String): Boolean;
var
  Code: Integer;
begin
#ifdef Demo
  Result := ExpandConstant('{param:state}') = 'alltools';
#else
  Result := FileExists(ExpandConstant('{localappdata}\Microsoft\WinGet\Links\') + Name + '.exe');
  if not Result then
    Result := Exec(ExpandConstant('{cmd}'), '/c where ' + Name, '', SW_HIDE, ewWaitUntilTerminated, Code) and (Code = 0);
#endif
end;

function InstallTool(I: Integer): Boolean;
var Code: Integer; More: String;
begin
  Log(ToolName[I] + ' goes to ' + ToolDir[I]);
#ifdef Demo
  Exec(ExpandConstant('{cmd}'), '/c ping -n 3 127.0.0.1', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Result := (I = 0) or not Fake('tools');
#else
  { By itself winget adds a second ffmpeg and Deno to yt-dlp, in folders of its own. }
  if I = 1 then More := ' --skip-dependencies';
  Result := Exec(ExpandConstant('{cmd}'), '/c winget install --id ' + ToolId[I] + ' -e --silent --accept-source-agreements --accept-package-agreements --location "' + ToolDir[I] + '"' + More, '', SW_HIDE, ewWaitUntilTerminated, Code) and (Code = 0);
  if not Result then Result := HasTool(ToolName[I]);
  Log(ToolName[I] + ': winget exit code ' + IntToStr(Code));
#endif
end;

// While the panel is open this file is locked; it's the same file anyway, so an existing copy is fine.
procedure LinkResolve;
var Dest: String;
begin
  Dest := ExpandConstant('{app}\WorkflowIntegration.node');
  Linked := CopyFile(WIPath, Dest, False) or FileExists(Dest);
#ifdef Demo
  if Fake('link') then Linked := False;
#endif
end;

{ ---------- Drawing ---------- }

// No title bar: Windows 11 still rounds the corners and draws the thin edge and shadow.
procedure Frame(Wnd: HWND);
var V: LongWord;
begin
  V := 2; DwmSetWindowAttribute(Wnd, 33, V, 4);
  V := Line; DwmSetWindowAttribute(Wnd, 34, V, 4);
end;

function Block(Parent: TWinControl; Color: TColor): TPanel;
begin
  Result := TPanel.Create(Host);
  Result.Parent := Parent;
  Result.BevelOuter := bvNone;
  Result.ParentBackground := False;
  Result.StyleElements := [];
  Result.Color := Color;
end;

procedure RoundCorners(P: TPanel);
begin
  SetWindowRgn(P.Handle, CreateRoundRectRgn(0, 0, P.Width + 1, P.Height + 1, ScaleX(8), ScaleY(8)), True);
end;

procedure Text(L: TNewStaticText; X, Y, W, H, Size: Integer; Bold: Boolean; Color: TColor);
begin
  L.AutoSize := False;
  L.WordWrap := True;
  L.SetBounds(ScaleX(X), ScaleY(Y), ScaleX(W), ScaleY(H));
  L.Font.Name := 'Inter';
  L.Font.Size := Size;
  if Bold then L.Font.Style := [fsBold] else L.Font.Style := [];
  L.StyleElements := [seClient, seBorder];
  L.Font.Color := Color;
end;

// The real button is a little smaller than its face, so its Windows look (blue when focused) never shows at the corners.
procedure PlaceButton(B: TNewButton; X, Y, W: Integer);
begin
  B.Font.Name := 'Inter';
  B.SetBounds(ScaleX(X) + 2, Y + 2, ScaleX(W) - 4, ScaleY(30) - 4);
end;

// Mouse clicks do not move the keyboard focus, so the focus ring stays a keyboard thing.
procedure Click(B: TNewButton);
begin
  if B.Enabled then PostMessageW(B.Parent.Handle, WM_COMMAND, 0, B.Handle);
end;

procedure FaceClick(Sender: TObject);
begin
  Click(Faces[TPanel(Sender).Tag].Button);
end;

// The visible face of a real button; the button stays underneath for the keyboard and screen readers.
procedure AddFace(B: TNewButton);
var I: Integer;
begin
  I := GetArrayLength(Faces);
  SetArrayLength(Faces, I + 1);
  Faces[I].Button := B;
  Faces[I].Edge := Block(B.Parent, LineStrong);
  Faces[I].Edge.Width := 0;
  Faces[I].Fill := Block(Faces[I].Edge, Hovered);
  Faces[I].Fill.Font.Name := 'Inter';
  Faces[I].Fill.Tag := I;
  Faces[I].Fill.OnClick := @FaceClick;
end;

// Orange for the main button, grey for the others. H = the window under the mouse.
procedure PaintFace(I: Integer; H: HWND; Down: Boolean);
var B: TNewButton; E, P: TPanel; S: String; Main, Over: Boolean;
begin
  B := Faces[I].Button; E := Faces[I].Edge; P := Faces[I].Fill;
  S := B.Caption;
  StringChangeEx(S, '&', '', True);
  P.Caption := S;
  Main := (B.Handle = AccentTarget.Handle) or (B.Default and (B.Parent.Handle <> AccentTarget.Parent.Handle)); { or a question's own }
  Over := B.Enabled and (H = P.Handle) and not Down;
  if not B.Enabled then begin
    E.Color := Line; P.Color := Raised; P.Font.Color := LineStrong;
  end else if Main then begin
    if Over then P.Color := MainHover else P.Color := MainColor;
    E.Color := P.Color; P.Font.Color := Ink;
  end else begin
    if Over then P.Color := Line else P.Color := Hovered;
    E.Color := LineStrong; P.Font.Color := TextMain;
  end;
  if Main and B.Enabled then P.Font.Style := [fsBold] else P.Font.Style := [];
  if (E.Left <> B.Left - 2) or (E.Top <> B.Top - 2) or (E.Width <> B.Width + 4) or (E.Handle <> Faces[I].Rounded) then begin
    E.SetBounds(B.Left - 2, B.Top - 2, B.Width + 4, B.Height + 4);
    P.SetBounds(1, 1, E.Width - 2, E.Height - 2);
    RoundCorners(E);
    RoundCorners(P);
    Faces[I].Rounded := E.Handle;
    E.BringToFront;
  end;
  E.Visible := B.Visible;
end;

procedure PaintFaces;
var I: Integer;
begin
  for I := 0 to GetArrayLength(Faces) - 1 do PaintFace(I, 0, False);
end;

procedure SetAccent(B: TNewButton);
begin
  AccentTarget := B;
  PaintFaces;
  if B.Visible and B.Enabled then Host.ActiveControl := B;
  FirstFocus := 0;
end;

procedure HideRing;
begin
  Ring.Visible := False;
  Ring.Parent := Host;
end;

// An orange ring with a small gap, as in the panel.
procedure RingAround(P: TPanel);
begin
  if Ring.Visible and (Ring.Parent.Handle = P.Parent.Handle) and (Ring.Left = P.Left - 3) and (Ring.Top = P.Top - 3) and (Ring.Width = P.Width + 6) then Exit;
  Ring.Parent := P.Parent;
  Ring.SetBounds(P.Left - 3, P.Top - 3, P.Width + 6, P.Height + 6);
  RingGap.SetBounds(2, 2, P.Width + 2, P.Height + 2);
  RoundCorners(Ring);
  RoundCorners(RingGap);
  Ring.Visible := True;
  Ring.BringToFront;
  P.BringToFront;
end;

// The ring shows once the keyboard moves the focus, and goes away with a mouse click.
procedure ShowFocus(Clicked: Boolean);
var F: HWND; I, Item: Integer;
begin
  F := GetFocus;
  if Clicked then begin
    Keyboard := False;
    FirstFocus := 0;
  end else if (FirstFocus = 0) or (F = 0) then begin
    if F <> 0 then FirstFocus := F;
  end else if F <> FirstFocus then Keyboard := True;
  if Keyboard and (F <> 0) then begin
    for I := 0 to GetArrayLength(Faces) - 1 do
      if (F = Faces[I].Button.Handle) and Faces[I].Button.Visible then begin
        RingAround(Faces[I].Edge);
        Exit;
      end;
    if GetArrayLength(Rows) > 0 then if F = WizardForm.TasksList.Handle then begin
      Item := WizardForm.TasksList.ItemIndex;
      if Item < 0 then begin
        Item := 0;
        WizardForm.TasksList.ItemIndex := 0;
      end;
      RingAround(Rows[Item]);
      Exit;
    end;
  end;
  if Ring.Visible then HideRing;
end;

procedure Art(Lit: Boolean);
var G: TArrayOfGraphic;
begin
  SetArrayLength(G, 1);
  G[0] := TPngImage.Create;
  try
    if Lit then G[0].LoadFromFile(ExpandConstant('{tmp}\back.png')) else G[0].LoadFromFile(ExpandConstant('{tmp}\unlit.png'));
    WizardSetBackImage(G, True, True, 255);
  finally
    G[0].Free;
  end;
end;

procedure SetBar(Percent: Integer);
begin
  Fill.Width := Track.Width * Percent / 100;
  Track.Update;
end;

{ ---------- Questions, over a blurred window ---------- }

// Averages the picture with copies of itself moved a few pixels, then darkens it.
procedure Blur(DC, Tmp: LongWord; W, H: Integer);
var I, D: Integer;
begin
  for I := 1 to 6 do begin
    D := (I + 1) / 2;
    BitBlt(Tmp, 0, 0, W, H, DC, 0, 0, $CC0020);
    if I mod 2 = 1 then AlphaBlend(DC, D, 0, W - D, H, Tmp, 0, 0, W - D, H, $800000)
    else AlphaBlend(DC, 0, 0, W - D, H, Tmp, D, 0, W - D, H, $800000);
    BitBlt(Tmp, 0, 0, W, H, DC, 0, 0, $CC0020);
    if I mod 2 = 1 then AlphaBlend(DC, 0, D, W, H - D, Tmp, 0, 0, W, H - D, $800000)
    else AlphaBlend(DC, 0, 0, W, H - D, Tmp, 0, D, W, H - D, $800000);
  end;
  PatBlt(Tmp, 0, 0, W, H, $42);
  AlphaBlend(DC, 0, 0, W, H, Tmp, 0, 0, W, H, $600000);
end;

procedure ShowCover;
var Tmp: TBitmap; B: TBitmap; W, H: Integer; DC: LongWord; Copied: Boolean;
begin
  W := WizardForm.ClientWidth;
  H := WizardForm.ClientHeight;
  B := TBitmap.Create;
  Tmp := TBitmap.Create;
  try
    B.Width := W; B.Height := H;
    Tmp.Width := W; Tmp.Height := H;
    DC := GetDCEx(WizardForm.Handle, 0, 3); { the whole window with everything in it }
    Copied := BitBlt(B.Canvas.Handle, 0, 0, W, H, DC, 0, 0, $CC0020);
    ReleaseDC(WizardForm.Handle, DC);
    Log('Blurred background: ' + IntToStr(W) + 'x' + IntToStr(H) + ', copied=' + IntToStr(Ord(Copied)));
    if not Copied then Exit;
    Blur(B.Canvas.Handle, Tmp.Canvas.Handle, W, H);
    CoverImage.Bitmap := B;
    Cover.SetBounds(0, 0, W, H);
    CoverImage.SetBounds(0, 0, W, H);
    Cover.Visible := True;
    Cover.BringToFront;
    Cover.Update;
  finally
    Tmp.Free;
    B.Free;
  end;
end;

// True = go ahead; the orange button (also Enter and Esc) keeps going. Without Yes it is a plain message.
function Ask(Title, Body, Yes, No: String): Boolean;
var F: TSetupForm; T: TNewStaticText; B: TNewButton; P: TPanel; N: Integer;
begin
  N := GetArrayLength(Faces);
  F := CreateCustomForm(ScaleX(400), ScaleY(176), False, False);
  try
    F.BorderStyle := bsNone;
    F.Caption := Title;
    F.CenterOnShow := False;
    F.Position := poDesigned;
    F.SetBounds(WizardForm.Left + (WizardForm.Width - ScaleX(400)) / 2, WizardForm.Top + (WizardForm.Height - ScaleY(176)) / 2, ScaleX(400), ScaleY(176));
    Frame(F.Handle);
    P := Block(F, LineStrong);
    P.SetBounds(0, 0, F.Width, F.Height);
    P := Block(P, Raised);
    P.SetBounds(1, 1, F.Width - 2, F.Height - 2);
    T := TNewStaticText.Create(F); T.Parent := P; T.Caption := Title;
    Text(T, 24, 22, 352, 26, 13, True, TextMain);
    T := TNewStaticText.Create(F); T.Parent := P; T.Caption := Body;
    Text(T, 24, 54, 352, 56, 10, False, TextSoft);
    if Yes <> '' then begin
      B := TNewButton.Create(F); B.Parent := P; B.Caption := Yes; B.ModalResult := mrOk;
      PlaceButton(B, 126, ScaleY(124), 122);
      AddFace(B);
    end;
    B := TNewButton.Create(F); B.Parent := P; B.Caption := No; B.ModalResult := mrCancel; B.Default := True; B.Cancel := True;
    PlaceButton(B, 256, ScaleY(124), 120);
    AddFace(B);
    F.ActiveControl := B;
    HideRing;
    ShowCover;
    PaintFaces;
    FirstFocus := 0;
    Result := F.ShowModal = mrOk;
  finally
    Cover.Visible := False;
    HideRing; { it must not go down with the question }
    SetArrayLength(Faces, N);
    FirstFocus := 0;
    F.Free;
  end;
end;

procedure CancelButtonClick(CurPageID: Integer; var Cancel, Confirm: Boolean);
begin
  Confirm := False;
  if Blocked then Exit; { nothing to lose on a problem screen }
  if CurPageID = wpInstalling then
    Cancel := Ask('Stop installing?', 'Stock Browser will not be installed.', 'Stop installing', 'Keep going')
  else
    Cancel := Ask('Close the installer?', 'Stock Browser is not installed yet. You can run this installer again at any time.', 'Close installer', 'Keep going');
end;

{ ---------- The top buttons ---------- }

function TopButton(X: Integer; Glyph: String): TPanel;
begin
  Result := Block(Host, Bg);
  Result.SetBounds(ScaleX(X), ScaleY(12), ScaleX(28), ScaleY(26));
  Result.Font.Name := 'Segoe MDL2 Assets';
  Result.Font.Size := 8;
  Result.Font.Color := TextFaint;
  Result.Caption := Glyph;
  RoundCorners(Result);
end;

procedure MinClick(Sender: TObject);
begin
  PostMessageW(Host.Handle, WM_SYSCOMMAND, $F020, 0);
end;

procedure CloseClick(Sender: TObject);
begin
  if Uninstalling then Click(UOther)
  else if WizardForm.CurPageID = wpFinished then Click(WizardForm.NextButton)
  else Click(WizardForm.CancelButton);
end;

// Highlights, and dragging the window by its empty top strip: Pascal Script has no mouse events.
procedure MouseTimer(Wnd, Msg, Id, Time: LongWord);
var P: TPoint; H: HWND; Down: Boolean; I: Integer;
begin
  GetCursorPos(P);
  H := WindowFromPoint(P.X, P.Y);
  if H = MinBtn.Handle then MinBtn.Color := Hovered else MinBtn.Color := Bg;
  if Uninstalling then CloseBtn.Enabled := not Busy
  else CloseBtn.Enabled := not Busy and (WizardForm.CancelButton.Enabled or (WizardForm.CurPageID = wpFinished));
  if CloseBtn.Enabled then CloseBtn.Font.Color := TextFaint else CloseBtn.Font.Color := LineStrong;
  if (H = CloseBtn.Handle) and CloseBtn.Enabled then CloseBtn.Color := Hovered else CloseBtn.Color := Bg;
  Down := GetAsyncKeyState(1) >= $8000;
  for I := 0 to GetArrayLength(Faces) - 1 do PaintFace(I, H, Down);
  for I := 0 to GetArrayLength(Rows) - 1 do
    if H <> Rows[I].Handle then Rows[I].Color := Bg
    else if Rows[I].Color <> Hovered then begin
      RoundCorners(Rows[I]); { showing the page drops the ones set before }
      Rows[I].Color := Hovered;
    end;
  ShowFocus(Down and not WasDown);
  if Down and not WasDown and (H = DragArea) then begin
    ReleaseCapture;
    PostMessageW(Host.Handle, WM_SYSCOMMAND, $F012, 0);
  end;
  WasDown := Down;
end;

{ ---------- The helper tools list: own rows over the real ones ---------- }

procedure SyncMarks(Sender: TObject);
var I: Integer; F: String;
begin
  for I := 0 to GetArrayLength(Marks) - 1 do begin
    if WizardForm.TasksList.Checked[I] then F := 'on.png' else F := 'off.png';
    Marks[I].PngImage.LoadFromFile(ExpandConstant('{tmp}\') + F);
    Change[I].Enabled := WizardForm.TasksList.Checked[I];
    if Change[I].Enabled then Paths[I].Font.Color := TextFaint else Paths[I].Font.Color := LineStrong;
  end;
end;

procedure Toggle(I: Integer);
begin
  WizardForm.TasksList.Checked[I] := not WizardForm.TasksList.Checked[I];
  SyncMarks(nil);
end;

procedure RowClick(Sender: TObject);
begin
  Toggle(TPanel(Sender).Tag);
end;

procedure MarkClick(Sender: TObject);
begin
  Toggle(TBitmapImage(Sender).Tag);
end;

procedure LabelClick(Sender: TObject);
begin
  Toggle(TLabel(Sender).Tag);
end;

procedure PathClick(Sender: TObject);
begin
  Toggle(TNewStaticText(Sender).Tag);
end;

procedure ShowPath(Row: Integer);
begin
  Paths[Row].Caption := MinimizePathName(ToolDir[RowTool[Row]], Paths[Row].Font, Paths[Row].Width);
end;

// The tool always gets a folder of its own, so nothing else is ever mixed with it or removed with it.
procedure ChangeClick(Sender: TObject);
var Row, I: Integer; Dir, App: String; New, Ok: Boolean;
begin
  Row := TNewButton(Sender).Tag;
  I := RowTool[Row];
  Dir := ExtractFileDir(ToolDir[I]);
  while not DirExists(Dir) and (ExtractFileDir(Dir) <> Dir) do Dir := ExtractFileDir(Dir);
#ifdef Demo
  if ExpandConstant('{param:pick}') <> '' then begin
    Dir := ExpandConstant('{param:pick}');
    Ok := True;
  end else
#endif
  Ok := BrowseForFolder('Choose where ' + ToolName[I] + ' goes. It gets its own folder there.', Dir, True);
  if not Ok then Exit;
  Dir := RemoveBackslashUnlessRoot(Dir);
  if CompareText(ExtractFileName(Dir), ToolName[I]) <> 0 then Dir := AddBackslash(Dir) + ToolName[I];
  App := AddBackslash(ExpandConstant('{app}'));
  if CompareText(Copy(AddBackslash(Dir), 1, Length(App)), App) = 0 then begin
    Ask('Choose another folder', 'That folder belongs to Stock Browser. Removing Stock Browser would remove ' + ToolName[I] + ' too.', '', 'OK');
    Exit;
  end;
  New := not DirExists(Dir);
  if New then begin
    if not ForceDirectories(Dir) then begin
      Ask('Choose another folder', 'Nothing can be saved in that folder.', '', 'OK');
      Exit;
    end;
    RemoveDir(Dir);
  end;
  ToolDir[I] := Dir;
  ShowPath(Row);
end;

procedure AddRows;
var I, N: Integer; P: TPanel; L: TNewCheckListBox; T: TLabel;
begin
  L := WizardForm.TasksList;
  L.Top := ScaleY(4); { Setup moves it up; the focus ring needs the room }
  SetArrayLength(Marks, L.Items.Count);
  SetArrayLength(Rows, L.Items.Count);
  SetArrayLength(Paths, L.Items.Count);
  SetArrayLength(Change, L.Items.Count);
  SetArrayLength(RowTool, L.Items.Count);
  for I := 0 to L.Items.Count - 1 do begin
    P := Block(L.Parent, Bg);
    P.SetBounds(L.Left, L.Top + I * L.MinItemHeight, L.Width, L.MinItemHeight - 2);
    P.Tag := I;
    P.OnClick := @RowClick;
    P.BringToFront;
    Rows[I] := P;
    Marks[I] := TBitmapImage.Create(WizardForm);
    Marks[I].Parent := P;
    Marks[I].Stretch := True;
    Marks[I].Tag := I;
    Marks[I].SetBounds(ScaleX(8), ScaleY(4), ScaleX(16), ScaleY(16));
    Marks[I].OnClick := @MarkClick;
    T := TLabel.Create(WizardForm);
    T.Parent := P;
    T.Font.Name := 'Inter';
    T.Font.Size := 10;
    T.Font.Color := TextMain;
    T.Caption := L.ItemCaption[I];
    T.Left := ScaleX(31);
    T.Top := ScaleY(3);
    T.Tag := I;
    T.OnClick := @LabelClick;
    for N := 0 to 2 do if Pos(ToolName[N], L.ItemCaption[I]) = 1 then RowTool[I] := N;
    Paths[I] := TNewStaticText.Create(WizardForm);
    Paths[I].Parent := P;
    Text(Paths[I], 31, 20, 385, 15, 8, False, TextFaint);
    Paths[I].WordWrap := False;
    Paths[I].ShowAccelChar := False;
    Paths[I].Tag := I;
    Paths[I].OnClick := @PathClick;
    ShowPath(I);
    Change[I] := TNewButton.Create(WizardForm);
    Change[I].Parent := L.Parent;
    Change[I].Caption := 'Change';
    Change[I].Tag := I;
    Change[I].OnClick := @ChangeClick;
    PlaceButton(Change[I], 464, P.Top + ScaleY(6), 72);
    Change[I].Height := ScaleY(26) - 4;
    AddFace(Change[I]);
  end;
  L.OnClickCheck := @SyncMarks;
  SyncMarks(nil);
end;

{ ---------- Problems, shown in the window itself ---------- }

procedure Welcome(Tile, Title, Body: String);
begin
  Blocked := Tile <> 'app.png';
  WizardForm.WizardBitmapImage.PngImage.LoadFromFile(ExpandConstant('{tmp}\') + Tile);
  WizardForm.WelcomeLabel1.Caption := Title;
  WizardForm.WelcomeLabel2.Caption := Body;
  Art(not Blocked);
  if Blocked then begin
    WizardForm.NextButton.Caption := 'Try again';
    WizardForm.CancelButton.Caption := 'Close';
  end else begin
    if NoTools then WizardForm.NextButton.Caption := SetupMessage(msgButtonInstall)
    else WizardForm.NextButton.Caption := SetupMessage(msgButtonNext);
    WizardForm.CancelButton.Caption := SetupMessage(msgButtonCancel);
  end;
  SetAccent(WizardForm.NextButton);
end;

// Shows the first thing that stops the install. True = nothing does.
function CheckPC(All: Boolean): Boolean;
var Free: Int64;
begin
  Result := False;
  if not HasResolve then begin
    Welcome('stop.png', 'DaVinci Resolve Studio not found', 'Stock Browser is a panel inside Resolve Studio, and the free version of Resolve cannot run it.'#13#10#13#10'Install Resolve Studio, then try again.');
    Exit;
  end;
  if All then begin
    if ResolveRunning then begin
      Welcome('warn.png', 'Close DaVinci Resolve first', 'Resolve is running and may be using files that need to be replaced.'#13#10#13#10'Save your project, close Resolve, then try again.');
      Exit;
    end;
    Free := FreeMB;
    if Free < {#NeedMB} then begin
      Welcome('warn.png', 'Not enough free space', 'Stock Browser needs {#NeedMB} MB on drive ' + ExtractFileDrive(ExpandConstant('{commonappdata}')) + ', but only ' + IntToStr(Free) + ' MB is free.'#13#10#13#10'Free up some space, then try again.');
      Exit;
    end;
  end;
  Result := True;
end;

procedure Finished(Tile, Title, Body: String);
begin
  WizardForm.WizardBitmapImage2.PngImage.LoadFromFile(ExpandConstant('{tmp}\') + Tile);
  WizardForm.FinishedHeadingLabel.Caption := Title;
  WizardForm.FinishedLabel.Caption := Body;
  Art(Tile = 'app.png');
end;

procedure ShowResult;
var I, N: Integer; Names, Lost, Title: String;
begin
  PlaceButton(WizardForm.NextButton, 468, WizardForm.CancelButton.Top - 2, 92); { no Cancel here: the button goes to the edge }
  WizardForm.NextButton.Enabled := True;
  WizardForm.NextButton.Caption := SetupMessage(msgButtonFinish);
  Again.Visible := False;
  if not Linked then begin
    Finished('stop.png', 'Not connected to Resolve yet', 'One file from DaVinci Resolve could not be copied, so the panel will not open.'#13#10#13#10'Close Resolve and try again. If it keeps happening, reinstall Resolve Studio.');
    Again.Visible := True;
    WizardForm.NextButton.Caption := 'Close';
    SetAccent(Again);
    Exit;
  end;
  for I := 0 to 2 do
    if Wanted[I] and not Got[I] then begin
      N := N + 1;
      if Names <> '' then Names := Names + ', ';
      Names := Names + ToolName[I];
    end;
  if N = 0 then
    Finished('app.png', 'Ready to use', SetupMessage(msgFinishedLabel))
  else begin
    if (Wanted[1] and not Got[1]) or (Wanted[2] and not Got[2]) then Lost := ' YouTube and pasted links will not work yet.';
    if Wanted[0] and not Got[0] then Lost := Lost + ' Waveforms, covers and converting will not work yet.';
    if N = 1 then Title := Names + ' is' else Title := IntToStr(N) + ' tools are';
    Finished('warn.png', 'Installed, but ' + Title + ' missing', 'Could not install: ' + Names + '.' + Lost + #13#10#13#10'Check your internet connection and try again. Everything else is ready to use.');
    Again.Visible := True;
  end;
  SetAccent(WizardForm.NextButton);
end;

procedure InstallTools(Status: TNewStaticText);
var I, N, Total: Integer;
begin
  for I := 0 to 2 do if Wanted[I] and not Got[I] then Total := Total + 1;
  for I := 0 to 2 do
    if Wanted[I] and not Got[I] then begin
      Status.Caption := 'Installing ' + ToolName[I] + ' (' + IntToStr(N + 1) + ' of ' + IntToStr(Total) + ')...';
      Status.Update;
      SetBar(25 + 75 * N / Total);
      Got[I] := InstallTool(I);
      N := N + 1;
    end;
  SetBar(100);
end;

procedure AgainClick(Sender: TObject);
begin
  if Busy then Exit;
  Busy := True;
  try
    Again.Visible := False;
    WizardForm.NextButton.Enabled := False;
    PaintFaces;
    Finished('app.png', 'Trying again', '');
    WizardForm.Update;
    if not Linked then LinkResolve;
    InstallTools(WizardForm.FinishedLabel);
  finally
    Busy := False;
  end;
  ShowResult;
end;

{ ---------- Setup's own steps ---------- }

function InitializeSetup: Boolean;
begin
  Result := not WizardSilent or HasResolve;
  if not Result then Log('DaVinci Resolve Studio was not found.');
end;

procedure InitializeWizard;
var W: TWizardForm; Y: Integer;
begin
  ToolTask[0] := 'ffmpeg'; ToolName[0] := 'ffmpeg'; ToolId[0] := 'Gyan.FFmpeg';
  ToolTask[1] := 'ytdlp'; ToolName[1] := 'yt-dlp'; ToolId[1] := 'yt-dlp.yt-dlp';
  ToolTask[2] := 'deno'; ToolName[2] := 'Deno'; ToolId[2] := 'DenoLand.Deno';
  for Y := 0 to 2 do ToolDir[Y] := ExpandConstant('{localappdata}\Programs\') + ToolName[Y];
  NoTools := HasTool('ffmpeg') and HasTool('yt-dlp') and HasTool('deno');

  W := WizardForm;
  Host := W;
  MainColor := Orange; MainHover := OrangeHover;
  ExtractTemporaryFile('back.png'); ExtractTemporaryFile('unlit.png');
  ExtractTemporaryFile('warn.png'); ExtractTemporaryFile('stop.png');
  ExtractTemporaryFile('on.png'); ExtractTemporaryFile('off.png');
  ExtractTemporaryFile('app.png');
  ExtractTemporaryFile('Inter.ttf');
  AddFontResourceEx(ExpandConstant('{tmp}\Inter.ttf'), $10, 0);

  W.Font.Name := 'Inter';
  W.BorderStyle := bsNone;
  W.SetBounds(W.Left, W.Top, ScaleX(596), ScaleY(464));
  W.OuterNotebook.SetBounds(0, ScaleY(32), ScaleX(596), ScaleY(354));
  Art(True);

  W.WizardBitmapImage.SetBounds(ScaleX(36), ScaleY(20), ScaleX(44), ScaleY(44));
  W.WizardBitmapImage2.SetBounds(ScaleX(36), ScaleY(20), ScaleX(44), ScaleY(44));
  Text(W.WelcomeLabel1, 36, 74, 530, 40, 20, True, TextMain);
  Text(W.WelcomeLabel2, 36, 116, 400, 100, 10, False, TextSoft);
  Text(W.FinishedHeadingLabel, 36, 74, 530, 40, 20, True, TextMain);
  Text(W.FinishedLabel, 36, 116, 530, 100, 10, False, TextSoft);

  W.WizardSmallBitmapImage.Visible := False;
  W.MainPanel.Height := ScaleY(86);
  Text(W.PageNameLabel, 36, 12, 520, 36, 18, True, TextMain);
  Text(W.PageDescriptionLabel, 36, 50, 520, 24, 10, False, TextSoft);
  W.InnerNotebook.SetBounds(ScaleX(24), ScaleY(86), ScaleX(540), ScaleY(130)); { room for the focus ring }
  W.SelectTasksLabel.Visible := False;
  W.TasksList.SetBounds(ScaleX(4), ScaleY(4), ScaleX(436), ScaleY(120));
  W.TasksList.Font.Name := 'Inter';
  W.TasksList.Font.Size := 10;
  W.TasksList.MinItemHeight := ScaleY(40);

  Text(W.StatusLabel, 12, 8, 520, 22, 10, False, TextMain);
  W.FilenameLabel.Visible := False;
  W.ProgressGauge.Visible := False;
  Track := Block(W.InstallingPage, Line);
  Track.SetBounds(ScaleX(12), ScaleY(38), ScaleX(520), ScaleY(4));
  Fill := Block(Track, Orange);
  Fill.SetBounds(0, 0, 0, ScaleY(4));

  Y := W.ClientHeight - ScaleY(50);
  PlaceButton(W.BackButton, 268, Y, 92);
  PlaceButton(W.NextButton, 368, Y, 92);
  PlaceButton(W.CancelButton, 468, Y, 92);
  Again := TNewButton.Create(W);
  Again.Parent := W;
  Again.Caption := 'Try again';
  Again.OnClick := @AgainClick;
  Again.Visible := False;
  PlaceButton(Again, 368, Y, 92);
  AccentTarget := W.NextButton;
  AddFace(W.BackButton); AddFace(W.NextButton); AddFace(W.CancelButton); AddFace(Again);
  Ring := Block(W, Orange);
  Ring.Visible := False;
  RingGap := Block(Ring, Bg);

  Strip := Block(W, Bg);
  Strip.SetBounds(0, 0, W.Width, ScaleY(44));
  DragArea := Strip.Handle;
  MinBtn := TopButton(526, #$E921);
  MinBtn.OnClick := @MinClick;
  CloseBtn := TopButton(556, #$E8BB);
  CloseBtn.OnClick := @CloseClick;

  Cover := Block(W, Bg);
  Cover.Visible := False;
  CoverImage := TBitmapImage.Create(W);
  CoverImage.Parent := Cover;

  if not WizardSilent then Timer := SetTimer(0, 0, 60, CreateCallback(@MouseTimer));
end;

procedure DeinitializeSetup;
begin
  if Timer <> 0 then KillTimer(0, Timer);
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := (CurPageID <> wpWelcome) or WizardSilent or CheckPC(True);
  if Result then Blocked := False;
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  Frame(WizardForm.Handle);
  if CurPageID = wpWelcome then begin
#ifdef Demo
    if ExpandConstant('{param:show}') = '' then WizardForm.Left := -4000; { the check moves it behind the other windows }
#endif
    if CheckPC(False) then Welcome('app.png', SetupMessage(msgWelcomeLabel1), SetupMessage(msgWelcomeLabel2));
    Exit;
  end;
  Art(True);
  WizardForm.CancelButton.Caption := SetupMessage(msgButtonCancel);
  if CurPageID = wpSelectTasks then begin
    WizardForm.NextButton.Caption := SetupMessage(msgButtonInstall);
    if GetArrayLength(Rows) = 0 then AddRows;
  end;
  if CurPageID = wpFinished then ShowResult else SetAccent(WizardForm.NextButton);
end;

procedure CurInstallProgressChanged(CurProgress, MaxProgress: Integer);
var Share: Integer;
begin
  Share := 100;
  if WizardSelectedTasks(False) <> '' then Share := 25; { the helper tools take the rest }
  if MaxProgress > 0 then SetBar(Share * CurProgress / MaxProgress);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var I: Integer;
begin
  if CurStep <> ssPostInstall then Exit;
  LinkResolve;
  for I := 0 to 2 do Wanted[I] := WizardIsTaskSelected(ToolTask[I]);
  InstallTools(WizardForm.StatusLabel);
end;

{ ---------- The uninstaller's own window: the installer's opposite ---------- }

procedure UShow(Title, Body, Main, Other: String; Color, Hover: TColor);
begin
  UTitle.Caption := Title;
  UBody.Caption := Body;
  UMain.Caption := Main;
  UMain.Visible := Main <> '';
  UOther.Caption := Other;
  if Main = '' then PlaceButton(UOther, 32, UMain.Top - 2, 108) else PlaceButton(UOther, 148, UMain.Top - 2, 108);
  MainColor := Color; MainHover := Hover;
  if Main = '' then AccentTarget := UOther else AccentTarget := UMain;
  PaintFaces;
  if UOther.Visible then Host.ActiveControl := UOther; { the safe choice }
  FirstFocus := 0;
end;

procedure BuildUninstaller;
var P: TPanel; F: TSetupForm; Pic: String;
begin
  Uninstalling := True;
  { The panel's files are about to go: use copies, and keep the pictures in memory. }
  if CopyFile(ExpandConstant('{app}\fonts\Inter.ttf'), ExpandConstant('{tmp}\Inter.ttf'), False) then
    AddFontResourceEx(ExpandConstant('{tmp}\Inter.ttf'), $10, 0);
  F := CreateCustomForm(ScaleX(440), ScaleY(412), False, False);
  Host := F;
  F.BorderStyle := bsNone;
  F.Caption := 'Remove Stock Browser';
  F.Color := Bg;
  F.CenterOnShow := False;
  F.Position := poDesigned;
  F.SetBounds((GetSystemMetrics(0) - ScaleX(440)) / 2, (GetSystemMetrics(1) - ScaleY(412)) / 2, ScaleX(440), ScaleY(412));
#ifdef Demo
  if ExpandConstant('{param:show}') = '' then F.Left := -4000;
#endif
  SetWindowLongW(F.Handle, -20, GetWindowLongW(F.Handle, -20) or $40000); { on the taskbar }
  Frame(F.Handle);
  UImage := TBitmapImage.Create(F);
  UImage.Parent := F;
  UImage.Stretch := True;
  UImage.SetBounds(0, 0, ScaleX(440), ScaleY(196));
  Pic := ExpandConstant('{app}\img\remove.png');
  if FileExists(Pic) then UImage.PngImage.LoadFromFile(Pic);
  Pic := ExpandConstant('{app}\img\removed.png');
  if FileExists(Pic) then begin
    RemovedPng := TPngImage.Create;
    RemovedPng.LoadFromFile(Pic);
  end;
  P := Block(F, Bg);
  P.SetBounds(0, ScaleY(196), ScaleX(440), ScaleY(216));
  UTitle := TNewStaticText.Create(F); UTitle.Parent := P;
  Text(UTitle, 32, 8, 380, 36, 16, True, TextMain);
  UBody := TNewStaticText.Create(F); UBody.Parent := P;
  Text(UBody, 32, 46, 376, 108, 10, False, TextSoft);
  UBody.ShowAccelChar := False;
  Track := Block(P, Line);
  Track.SetBounds(ScaleX(32), ScaleY(60), ScaleX(376), ScaleY(4));
  Track.Visible := False;
  Fill := Block(Track, Red);
  Fill.SetBounds(0, 0, Track.Width, ScaleY(4));
  UMain := TNewButton.Create(F); UMain.Parent := P; UMain.ModalResult := mrOk;
  PlaceButton(UMain, 32, ScaleY(158), 108);
  UOther := TNewButton.Create(F); UOther.Parent := P; UOther.ModalResult := mrCancel; UOther.Cancel := True;
  PlaceButton(UOther, 148, ScaleY(158), 108);
  AccentTarget := UMain;
  AddFace(UMain); AddFace(UOther);
  Ring := Block(F, Orange);
  Ring.Visible := False;
  RingGap := Block(Ring, Bg);
  MinBtn := TopButton(370, #$E921);
  MinBtn.OnClick := @MinClick;
  CloseBtn := TopButton(400, #$E8BB);
  CloseBtn.OnClick := @CloseClick;
  DragArea := F.Handle;
  Timer := SetTimer(0, 0, 60, CreateCallback(@MouseTimer));
end;

// A loaded file cannot be opened for writing: then the panel is still open and would stay half removed.
function PanelOpen: Boolean;
var F: TFileStream; Name: String;
begin
  Result := False;
  Name := ExpandConstant('{app}\WorkflowIntegration.node');
  if FileExists(Name) then
    try
      F := TFileStream.Create(Name, fmOpenReadWrite or fmShareExclusive);
      F.Free;
    except
      Result := True;
    end;
#ifdef Demo
  Result := Fake('open');
#endif
end;

function InitializeUninstall: Boolean;
var Code: Integer; More: String;
begin
  Result := True;
  if ExpandConstant('{param:ui}') <> '1' then begin
    if UninstallSilent then Exit;
    { Windows' own question and progress window cannot be restyled, so the silent uninstaller runs behind ours. }
#ifdef Demo
    More := ' /state=' + ExpandConstant('{param:state}') + ' /fails=' + ExpandConstant('{param:fails}') + ' /show=' + ExpandConstant('{param:show}');
#endif
    Result := not Exec(ExpandConstant('{uninstallexe}'), '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /ui=1' + More, '', SW_SHOW, ewNoWait, Code);
    Exit;
  end;
  BuildUninstaller;
  UShow('Remove Stock Browser?', 'The panel leaves DaVinci Resolve.'#13#10#13#10'Your library, downloads, settings and API keys stay. So do ffmpeg, yt-dlp and Deno.', 'Remove', 'Keep it', Red, RedHover);
  repeat
    Result := Host.ShowModal = mrOk;
    if not Result then Exit;
    if not PanelOpen then Break;
    UShow('Stock Browser is still open', 'Close its window in DaVinci Resolve, or close Resolve, then try again.'#13#10#13#10'Nothing has been removed yet.', 'Try again', 'Keep it', Orange, OrangeHover);
  until False;
  Busy := True;
  UShow('Removing', '', '', '', Red, RedHover);
  UOther.Visible := False;
  PaintFaces;
  UBody.Visible := False;
  Track.Visible := True;
  Host.Show;
  Host.Update;
end;

procedure CurUninstallStepChanged(Step: TUninstallStep);
begin
  if Uninstalling and (Step = usPostUninstall) then Removed := True;
end;

procedure DeinitializeUninstall;
var I, Code: Integer; App: String; Left: Boolean;
begin
  if not Uninstalling then Exit;
  if Removed then begin
    { The installer's bar fills up; this one runs empty. }
    for I := 20 downto 0 do begin
      SetBar(I * 5);
      Host.Update;
      Sleep(15);
    end;
    App := ExpandConstant('{app}');
    Left := FileExists(App + '\main.js') or FileExists(App + '\WorkflowIntegration.node');
#ifdef Demo
    if Fake('left') then Left := True;
#endif
    Track.Visible := False;
    UBody.Visible := True;
    UOther.Visible := True;
    Busy := False;
    if Left then
      UShow('Some files are left', 'Windows could not delete everything. Close DaVinci Resolve, then delete this folder:'#13#10 + App, 'Open folder', 'Close', Orange, OrangeHover)
    else begin
      if RemovedPng <> nil then UImage.PngImage := RemovedPng;
      UShow('Stock Browser is removed', 'Your library, downloads and settings are still here.'#13#10#13#10'Install Stock Browser again and everything comes back.', '', 'Close', Orange, OrangeHover);
    end;
    Host.Hide;
    if Host.ShowModal = mrOk then ShellExec('open', App, '', '', SW_SHOW, ewNoWait, Code);
  end;
  KillTimer(0, Timer);
  RemoveFontResourceEx(ExpandConstant('{tmp}\Inter.ttf'), $10, 0);
  Host.Free;
end;
