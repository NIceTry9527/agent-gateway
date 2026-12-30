# Creates an "Agent Gateway" shortcut on the Desktop that double-click
# launches the gateway + panel app window (via "Agent Gateway.cmd").
# Run it once: right-click > Run with PowerShell, or double-click
# "Create Desktop Shortcut.cmd". Safe to re-run; it overwrites the .lnk.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$target = Join-Path $root 'Agent Gateway.cmd'
if (-not (Test-Path $target)) { throw "Agent Gateway.cmd not found next to this script: $target" }

$desktop = [Environment]::GetFolderPath('Desktop')
$linkPath = Join-Path $desktop 'Agent Gateway.lnk'

# Remove any old shortcut first so Windows refreshes the icon instead
# of keeping the cached (icon-less) one.
if (Test-Path $linkPath) { Remove-Item $linkPath -Force }
$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($linkPath)
$link.TargetPath = $target
$link.WorkingDirectory = $root
$link.WindowStyle = 7   # minimized console
$link.Description = 'Agent Gateway - start gateway and open panel app window'
# App icon shipped next to "Agent Gateway.cmd" (icon.ico, multi-size).
$icon = Join-Path $root 'icon.ico'
if (Test-Path $icon) { $link.IconLocation = "$icon,0" }
# Fallback only if icon.ico is missing: the Edge icon.
$edge = @(
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:LOCALAPPDATA\Microsoft\Edge\Application\msedge.exe"
) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not (Test-Path $icon) -and $edge) { $link.IconLocation = "$edge,0" }
$link.Save()

Write-Host "Desktop shortcut created: $linkPath"
Write-Host "桌面快捷方式已创建，双击即可打开面板。"
