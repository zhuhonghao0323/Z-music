# 在桌面创建「Z music」快捷方式
$ErrorActionPreference = 'Stop'

$launcherDir = $PSScriptRoot
$appRoot = Split-Path -Parent $launcherDir
$vbs = Join-Path $launcherDir 'Beans Music.vbs'

if (-not (Test-Path $vbs)) {
    Write-Error "找不到启动器：$vbs"
    exit 1
}

$desktop = [Environment]::GetFolderPath('Desktop')
$linkPath = Join-Path $desktop 'Z music.lnk'

$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($linkPath)
$shortcut.TargetPath = "$env:WINDIR\System32\wscript.exe"
$shortcut.Arguments = '"' + $vbs + '"'
$shortcut.WorkingDirectory = $appRoot
$shortcut.Description = 'Z music 桌面端'
$shortcut.IconLocation = "$env:WINDIR\System32\shell32.dll,138"
$shortcut.Save()

Write-Host "已创建桌面快捷方式：$linkPath"
