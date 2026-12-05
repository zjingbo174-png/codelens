param([string]$OutFile)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$img = [System.Windows.Forms.Clipboard]::GetImage()
if ($img) {
    $img.Save($OutFile, [System.Drawing.Imaging.ImageFormat]::Png)
    $img.Dispose()
    Write-Output 'image'
    exit 0
}

if ([System.Windows.Forms.Clipboard]::ContainsFileDropList()) {
    foreach ($file in [System.Windows.Forms.Clipboard]::GetFileDropList()) {
        if ($file -match '\.(png|jpe?g|bmp|webp|gif)$') {
            Copy-Item -LiteralPath $file -Destination $OutFile -Force
            Write-Output 'file'
            exit 0
        }
    }
}

Write-Output 'none'
