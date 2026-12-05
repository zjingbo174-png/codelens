# 创建桌面快捷方式
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$exe = Join-Path $root 'release\CodeLens-win32-x64\CodeLens.exe'
if (-not (Test-Path $exe)) { throw "找不到可执行文件：$exe，请先运行 npm run pack" }
$desktop = [Environment]::GetFolderPath('Desktop')
$lnkPath = Join-Path $desktop '码镜 CodeLens.lnk'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($lnkPath)
$shortcut.TargetPath = $exe
$shortcut.WorkingDirectory = Split-Path $exe
$shortcut.IconLocation = "$exe,0"
$shortcut.Description = '码镜 CodeLens · AI 代码讲解助手'
$shortcut.WindowStyle = 1
$shortcut.Save()
Write-Output "已创建：$lnkPath"
Write-Output "目标：$exe"
