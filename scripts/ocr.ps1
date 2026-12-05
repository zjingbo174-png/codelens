param(
    [Parameter(Mandatory=$true)][string]$ImagePath,
    [Parameter(Mandatory=$true)][string]$OutFile
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

try { Add-Type -AssemblyName System.Runtime.WindowsRuntime } catch { }

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Await($WinRtTask, $ResultType) {
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    $netTask.Result
}

# --- upscale small screenshots so OCR reads code glyphs reliably -----------------
$src = [System.Drawing.Bitmap]::FromFile((Resolve-Path $ImagePath).Path)
$scale = 1.0
if ($src.Width -lt 1600) { $scale = 2.0 } elseif ($src.Width -lt 2400) { $scale = 1.5 }
$w = [int]($src.Width * $scale)
$h = [int]($src.Height * $scale)
$big = New-Object System.Drawing.Bitmap $w, $h
$g = [System.Drawing.Graphics]::FromImage($big)
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.DrawImage($src, 0, 0, $w, $h)
$g.Dispose()
$src.Dispose()
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("codelens-ocr-up-" + [guid]::NewGuid().ToString('N') + ".png")
$big.Save($tmp, [System.Drawing.Imaging.ImageFormat]::Png)
$big.Dispose()

[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrEngine,Windows.Media.Ocr,ContentType=WindowsRuntime] | Out-Null

$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($tmp)) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])

$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) {
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage((New-Object Windows.Globalization.Language 'en-US'))
}
if ($null -eq $engine) { throw 'Windows OCR engine is not available on this system.' }

$result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])

$lines = New-Object System.Collections.ArrayList
foreach ($line in $result.Lines) {
    $minX = 1e9
    $y = 0.0
    $first = $true
    $words = New-Object System.Collections.ArrayList
    foreach ($word in $line.Words) {
        $wx = [double]$word.BoundingRect.X
        $wy = [double]$word.BoundingRect.Y
        $ww = [double]$word.BoundingRect.Width
        $wh = [double]$word.BoundingRect.Height
        if ($wx -lt $minX) { $minX = $wx }
        if ($first) { $y = $wy; $first = $false }
        [void]$words.Add([ordered]@{
            text = $word.Text
            x = $wx
            y = $wy
            w = $ww
            h = $wh
        })
    }
    if ($minX -eq 1e9) { $minX = 0.0 }
    [void]$lines.Add([ordered]@{
        text = $line.Text
        x = $minX
        y = $y
        words = $words
    })
}

$payload = [ordered]@{
    width = $w
    height = $h
    language = $engine.RecognizerLanguage.LanguageTag
    lines = $lines
}

$json = $payload | ConvertTo-Json -Depth 6 -Compress
[System.IO.File]::WriteAllText($OutFile, $json, (New-Object System.Text.UTF8Encoding $false))
Remove-Item $tmp -Force -ErrorAction SilentlyContinue
$stream.Dispose()
