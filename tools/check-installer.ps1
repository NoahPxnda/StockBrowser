# Builds a test copy of the installer (/DDemo) and walks through every screen and problem.
# It installs into a temporary folder, never into Resolve, and leaves nothing behind.
# The windows open behind the others. -Shots <folder> keeps the pictures.
#   powershell -ExecutionPolicy Bypass -File tools\check-installer.ps1 [-Shots <folder>] [-Only <part of a name>]
# To click through it yourself: -Try ok, or -Try with a problem to fake ("Try again" then fixes it).
# -Try remove shows the uninstaller.
param([string]$Shots = '', [string]$Only = '', [ValidateSet('ok', 'alltools', 'noresolve', 'open', 'space', 'tools', 'link', 'remove')][string]$Try)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$work = Join-Path ([IO.Path]::GetTempPath()) "stockbrowser-installer-$PID"
New-Item -ItemType Directory -Force $work | Out-Null
$exe = Join-Path $work 'StockBrowser-InstallerCheck.exe'
$iscc = @((Get-Command iscc.exe -ErrorAction SilentlyContinue).Source, "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe", "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe", "$env:ProgramFiles\Inno Setup 6\ISCC.exe") | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $iscc) { throw 'Inno Setup 6 not found.' }

Add-Type -AssemblyName System.Drawing
Add-Type @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public class Win {
  public delegate bool P(IntPtr h, IntPtr l);
  public struct R { public int L, T, Rt, B; }
  [DllImport("user32.dll")] static extern bool EnumWindows(P p, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, P p, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr d, uint f);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int t, uint f);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out R r);
  public static string Class(IntPtr h) { var s = new StringBuilder(99); GetClassName(h, s, 99); return s.ToString(); }
  public static string Text(IntPtr h) { var s = new StringBuilder(999); GetWindowText(h, s, 999); return s.ToString(); }
  public static R Rect(IntPtr h) { R r; GetWindowRect(h, out r); return r; }
  public static List<IntPtr> Tops(int[] pids) { var o = new List<IntPtr>(); EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); var r = Rect(h); if (Array.IndexOf(pids, (int)p) >= 0 && (IsWindowVisible(h)) && (r.Rt - r.L > 100 || IsIconic(h))) o.Add(h); return true; }, IntPtr.Zero); return o; }
  public static string Texts(IntPtr w) { var o = new StringBuilder(); EnumChildWindows(w, (h, l) => { if (IsWindowVisible(h)) o.AppendLine(Text(h)); return true; }, IntPtr.Zero); return o.ToString(); }
  public static bool Press(IntPtr w, string caption) { bool hit = false; EnumChildWindows(w, (h, l) => { if (IsWindowVisible(h) && IsWindowEnabled(h) && Class(h) == "TNewButton" && Text(h).Replace("&", "") == caption) { PostMessage(GetParent(h), 0x111, IntPtr.Zero, h); hit = true; return false; } return true; }, IntPtr.Zero); return hit; }
}
'@
[void][Win]::SetProcessDPIAware()

$failed = 0
$script:p = $null
$script:main = 'TWizardForm'
function Pids { [int[]](@($script:p.Id) + @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($script:p.Id)" | ForEach-Object ProcessId)) }
function Find-Window([string]$class) { foreach ($h in [Win]::Tops($script:pids)) { if ([Win]::Class($h) -eq $class) { return $h } } }
function Wait-For([scriptblock]$test, [string]$what, [int]$seconds = 20) {
    for ($end = (Get-Date).AddSeconds($seconds); (Get-Date) -lt $end; Start-Sleep -Milliseconds 100) { $v = & $test; if ($v) { return $v } }
    throw "timed out waiting for: $what`n$(if ($w = Find-Window $script:main) { [Win]::Texts($w) })"
}
function Main { Wait-For { Find-Window $script:main } 'the window' }
function Wait-Text([string]$text) { [void](Wait-For { $h = Find-Window $script:main; $h -and [Win]::Texts($h).Contains($text) } "'$text'") }
function Press([string]$caption, [string]$class = $script:main) { [void](Wait-For { $h = Find-Window $class; $h -and [Win]::Press($h, $caption) } "button '$caption'") }
function Shot([string]$name) {
    if (-not $Shots) { return }
    Start-Sleep -Milliseconds 400
    $main = Main; $m = [Win]::Rect($main)
    $bmp = New-Object Drawing.Bitmap ($m.Rt - $m.L), ($m.B - $m.T); $g = [Drawing.Graphics]::FromImage($bmp)
    foreach ($h in (@($main) + @([Win]::Tops($script:pids) | Where-Object { $_ -ne $main }))) {
        $r = [Win]::Rect($h); $one = New-Object Drawing.Bitmap ($r.Rt - $r.L), ($r.B - $r.T); $q = [Drawing.Graphics]::FromImage($one)
        $dc = $q.GetHdc(); [void][Win]::PrintWindow($h, $dc, 2); $q.ReleaseHdc($dc)
        $g.DrawImage($one, ($r.L - $m.L), ($r.T - $m.T), $one.Width, $one.Height); $q.Dispose(); $one.Dispose()
    }
    $g.Dispose(); $bmp.Save((Join-Path $Shots "$name.png")); $bmp.Dispose()
}
function Check([string]$name, [string]$state, [int]$fails, [scriptblock]$steps, [string]$pick = '') {
    if ($Only -and $name -notlike "*$Only*") { return }
    $dir = Join-Path $work $name
    $script:main = 'TWizardForm'
    try {
        $script:p = Start-Process $exe -PassThru -ArgumentList "/demo=`"$dir`"", "/state=$state", "/fails=$fails", "/LOG=`"$dir.log`"", "/pick=`"$pick`""
        $script:dir = $dir
        $script:pids = Wait-For { $x = Pids; if ($x.Count -gt 1) { , $x } } 'the installer to start'
        $h = Main
        [void][Win]::SetWindowPos($h, [IntPtr]1, 100, 100, 0, 0, 0x11)
        & $steps
        Write-Host "ok   $name"
    } catch { $script:failed++; Write-Host "FAIL $name`: $_" }
    finally {
        if ($Shots) { Copy-Item "$dir.log" $Shots -ErrorAction SilentlyContinue }
        foreach ($id in Pids) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }
        $un = Join-Path $dir 'unins000.exe'
        if (Test-Path $un) { Start-Process $un '/VERYSILENT /SUPPRESSMSGBOXES' -Wait }
    }
}
# Installs quietly, then starts the uninstaller as Windows does. It runs on from a copy of itself.
function Open-Uninstaller([string]$state, [string]$show = '') {
    Start-Process $exe -Wait -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', "/demo=`"$script:dir`"", '/state=alltools'
    $script:pids = @()
    Start-Process (Join-Path $script:dir 'unins000.exe') -ArgumentList "/state=$state", '/fails=1', "/show=$show"
}
function UninstallerPids { [int[]]@(Get-CimInstance Win32_Process | Where-Object { $_.Name -ne 'powershell.exe' -and $_.CommandLine -like "*$script:dir*" } | ForEach-Object ProcessId) }
function Check-Uninstall([string]$name, [string]$state, [scriptblock]$steps) {
    if ($Only -and $name -notlike "*$Only*") { return }
    $script:dir = Join-Path $work $name
    $script:main = 'TSetupForm'
    try {
        Open-Uninstaller $state
        [void](Wait-For { $script:pids = [int[]]@(UninstallerPids); Find-Window 'TSetupForm' } 'the uninstaller window')
        [void][Win]::SetWindowPos((Main), [IntPtr]1, 100, 100, 0, 0, 0x11)
        & $steps
        [void](Wait-For { -not (UninstallerPids) } 'the uninstaller to close')
        Write-Host "ok   $name"
    } catch { $script:failed++; Write-Host "FAIL $name`: $_" }
    finally { foreach ($id in UninstallerPids) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue } }
}
function Assert($ok, [string]$what) { if (-not $ok) { throw $what } }
function Wait-Exit { [void](Wait-For { $script:p.HasExited } 'the installer to close') }

try {
    & $iscc /Q /DDemo "/DOutputDir=$work" "/DSourceDir=$(Join-Path $root 'plugin')" (Join-Path $root 'installer\StockBrowser.iss') | Out-Host
    if ($LASTEXITCODE) { throw "Inno Setup failed ($LASTEXITCODE)." }
    # Only ever start the test build: the real one asks for admin rights and installs into Resolve.
    # Its file name exists only in the /DDemo part of the script.
    if (-not (Test-Path $exe)) { throw 'This is not the test build. Nothing was started.' }
    if ($Try -eq 'remove') {
        $script:dir = Join-Path $work 'try'
        Open-Uninstaller '' '1'
        Start-Sleep 2
        while (UninstallerPids) { Start-Sleep -Milliseconds 500 }
        Write-Host 'Closed. The test copy is removed.'
        return
    }
    if ($Try) {
        $dir = Join-Path $work 'try'
        $fails = if ($Try -eq 'tools') { 2 } else { 1 } # two tools fail once each
        Start-Process $exe -Wait -ArgumentList "/show=1", "/demo=`"$dir`"", "/state=$Try", "/fails=$fails"
        $un = Join-Path $dir 'unins000.exe'
        if (Test-Path $un) { Start-Process $un '/VERYSILENT /SUPPRESSMSGBOXES' -Wait }
        Write-Host 'Closed. The test copy is removed.'
        return
    }
    if ($Shots) { $Shots = (New-Item -ItemType Directory -Force $Shots).FullName }

    Check 'install' '' 0 {
        Wait-Text 'Free stock videos'; Shot 'welcome'; Press 'Next'
        Wait-Text 'Helper tools'; Wait-Text 'Programs\Deno'; Shot 'tools'
        Press 'Change'; Wait-Text 'My tools\Deno' <# the button on top #>; Shot 'tools-changed'; Press 'Install'
        Wait-Text 'Installing yt-dlp (2 of 3)'; Shot 'installing'
        Wait-Text 'Ready to use'; Shot 'finished'
        Assert (Test-Path "$script:dir\main.js") 'the panel was not installed'
        Assert (Test-Path "$script:dir\WorkflowIntegration.node") "Resolve's file was not copied"
        Press 'Finish'; Wait-Exit
        $log = Get-Content "$script:dir.log" -Raw
        Assert ($log.Contains("Deno goes to $work\My tools\Deno") -and $log -match 'yt-dlp goes to .*\\Programs\\yt-dlp') 'the chosen location was not used'
    } "$work\My tools"
    Check 'location inside the panel' '' 0 {
        Press 'Next'; Wait-Text 'Helper tools'; Press 'Change'
        [void](Wait-For { ($q = Find-Window 'TSetupForm') -and [Win]::Texts($q).Contains('belongs to Stock Browser') } 'the refusal'); Shot 'location-refused'
        Press 'OK' 'TSetupForm'; Wait-Text 'Programs\ffmpeg'
        Press 'Cancel'; Press 'Close installer' 'TSetupForm'; Wait-Exit
    } "$work\location inside the panel\sub"
    Check 'no tools needed' 'alltools' 0 {
        Wait-Text 'Free stock videos'; Press 'Install'; Wait-Text 'Ready to use'; Press 'Finish'; Wait-Exit
    }
    Check 'Resolve Studio missing' 'noresolve' 1 {
        Wait-Text 'DaVinci Resolve Studio not found'; Shot 'no-resolve'; Press 'Try again'; Wait-Text 'Helper tools'
        Press 'Back'; Wait-Text 'Free stock videos'
        Press 'Cancel'; Press 'Close installer' 'TSetupForm'; Wait-Exit
    }
    Check 'Resolve open' 'open' 2 {
        Press 'Next'; Wait-Text 'Close DaVinci Resolve first'; Shot 'resolve-open'
        Press 'Try again'; Start-Sleep 1; Wait-Text 'Close DaVinci Resolve first'
        Press 'Try again'; Wait-Text 'Helper tools'
        Press 'Cancel'; Press 'Close installer' 'TSetupForm'; Wait-Exit
    }
    Check 'disk full' 'space' 1 {
        Press 'Next'; Wait-Text 'only 3 MB is free'; Shot 'disk-full'; Press 'Close'; Wait-Exit
        Assert (-not (Test-Path "$script:dir\main.js")) 'something was installed'
    }
    Check 'tools fail' 'tools' 2 {
        Press 'Next'; Wait-Text 'Helper tools'; Press 'Install'
        Wait-Text 'Installed, but 2 tools are missing'; Wait-Text 'Could not install: yt-dlp, Deno.'; Shot 'tools-missing'
        Press 'Try again'; Wait-Text 'Trying again'; Shot 'trying-again'; Wait-Text 'Ready to use'; Press 'Finish'; Wait-Exit
    }
    Check 'Resolve file fails' 'link' 1 {
        Press 'Next'; Wait-Text 'Helper tools'; Press 'Install'
        Wait-Text 'Not connected to Resolve yet'; Shot 'not-connected'; Press 'Try again'; Wait-Text 'Ready to use'; Press 'Finish'; Wait-Exit
    }
    Check 'close early' '' 0 {
        Wait-Text 'Free stock videos'; Start-Sleep -Milliseconds 500; Press 'Cancel' # painted first, or the blur has holes
        [void](Wait-For { Find-Window 'TSetupForm' } 'the question'); Shot 'close-question'
        # The window behind it is blurred and darker: the orange clip (430,372) is no longer full orange.
        $one = New-Object Drawing.Bitmap 596, 464; $q = [Drawing.Graphics]::FromImage($one); $dc = $q.GetHdc()
        [void][Win]::PrintWindow((Main), $dc, 2); $q.ReleaseHdc($dc); $px = $one.GetPixel(430, 372); $q.Dispose(); $one.Dispose()
        Assert ($px.R -lt 210 -and $px.R -gt 60) "the background is not blurred ($px)"
        Press 'Keep going' 'TSetupForm'; [void](Wait-For { -not (Find-Window 'TSetupForm') } 'the question to close')
        $h = Main; [void][Win]::PostMessage($h, 0x112, [IntPtr]0xF020, [IntPtr]::Zero)
        Start-Sleep 1; Assert ([Win]::IsIconic($h) -or -not (Find-Window 'TWizardForm')) 'it did not minimise'
        [void][Win]::PostMessage($h, 0x112, [IntPtr]0xF120, [IntPtr]::Zero); Start-Sleep 1
        Press 'Cancel'; Press 'Close installer' 'TSetupForm'; Wait-Exit
        Assert (-not (Test-Path "$script:dir\main.js")) 'something was installed'
    }
    Check-Uninstall 'remove' '' {
        Wait-Text 'Remove Stock Browser?'; Shot 'remove'; Press 'Remove'
        Wait-Text 'Stock Browser is removed'; Shot 'removed'
        Assert (-not (Test-Path "$script:dir\main.js")) 'the panel is still there'
        Press 'Close'
    }
    Check-Uninstall 'remove, panel open' 'open' {
        Press 'Remove'; Wait-Text 'Stock Browser is still open'; Shot 'remove-open'
        Assert (Test-Path "$script:dir\main.js") 'it was removed anyway'
        Press 'Try again'; Wait-Text 'Stock Browser is removed'; Press 'Close'
    }
    Check-Uninstall 'remove, files left' 'left' { Press 'Remove'; Wait-Text 'Some files are left'; Shot 'remove-left'; Press 'Close' }
    Check-Uninstall 'remove, keep it' '' {
        Press 'Keep it'; [void](Wait-For { -not (UninstallerPids) } 'the uninstaller to close')
        Assert (Test-Path "$script:dir\main.js") 'it was removed anyway'
        Start-Process (Join-Path $script:dir 'unins000.exe') '/VERYSILENT /SUPPRESSMSGBOXES' -Wait
        Assert (-not (Test-Path "$script:dir\main.js")) 'the silent uninstall did not work'
    }
} finally {
    Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
}
if ($failed) { throw "$failed installer check(s) failed" }
Write-Host 'All installer checks passed.'
