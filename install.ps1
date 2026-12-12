# Installs DaVinci Stock Browser as a DaVinci Resolve Studio Workflow Integration plugin.
# Afterwards (re)start Resolve and open it from Workspace > Workflow Integrations > DaVinci Stock Browser.
#
#   powershell -ExecutionPolicy Bypass -File install.ps1            copy the plugin
#   powershell -ExecutionPolicy Bypass -File install.ps1 -Dev       link it instead, so edits here show up after a Resolve restart
#   powershell -ExecutionPolicy Bypass -File install.ps1 -Uninstall
param([switch]$Dev, [switch]$Uninstall)
$ErrorActionPreference = 'Stop'

$support = Join-Path $env:ProgramData 'Blackmagic Design\DaVinci Resolve\Support'
$pluginsRoot = Join-Path $support 'Workflow Integration Plugins'
$target = Join-Path $pluginsRoot 'com.noahp.stockbrowser'
$source = Join-Path $PSScriptRoot 'plugin'
$wiModule = Join-Path $support 'Developer\Workflow Integrations\Examples\SamplePlugin\WorkflowIntegration.node'

$existing = if (Test-Path $target) { Get-Item $target -Force } else { $null }
if ($existing -and ($Uninstall -or $Dev -or $existing.LinkType)) {
    if ($existing.LinkType) { $existing.Delete() } else { Remove-Item $target -Recurse -Force }
}
if ($Uninstall) {
    Write-Host 'DaVinci Stock Browser removed. Your downloaded library was left untouched.'
    exit 0
}

if (-not (Test-Path $wiModule)) {
    throw "Can't find WorkflowIntegration.node at $wiModule. Is DaVinci Resolve Studio installed?"
}
# The bridge module ships with Resolve, so it is copied from there rather than kept in this repo.
Copy-Item $wiModule (Join-Path $source 'WorkflowIntegration.node') -Force

New-Item -ItemType Directory -Force $pluginsRoot | Out-Null
if ($Dev) {
    New-Item -ItemType Junction -Path $target -Target $source | Out-Null
    Write-Host "Linked $target -> $source"
} else {
    # Copy over the old version instead of deleting it first: while the panel is open in Resolve,
    # Windows locks WorkflowIntegration.node, and that file never changes between our versions anyway.
    New-Item -ItemType Directory -Force $target | Out-Null
    Get-ChildItem $source -Recurse -File | ForEach-Object {
        $dest = Join-Path $target $_.FullName.Substring($source.Length + 1)
        New-Item -ItemType Directory -Force (Split-Path $dest) | Out-Null
        try {
            Copy-Item $_.FullName $dest -Force -ErrorAction Stop
        } catch {
            if ($_.Exception.Message -notmatch 'WorkflowIntegration\.node' -and (Split-Path $dest -Leaf) -ne 'WorkflowIntegration.node') { throw }
        }
    }
    Write-Host "Installed to $target"
    Write-Host 'If the panel is open, close it and open it again to load the new version.'
}
Write-Host 'Restart DaVinci Resolve, then open Workspace > Workflow Integrations > DaVinci Stock Browser.'
