# Builds HongVHDLEditor.exe from Launcher.cs with the C# compiler that comes with Windows
# (.NET Framework 4). The page (static\) is embedded, so the .exe alone is the whole editor.
# Needs 'npm install' and 'npm run build' first.
#   powershell -ExecutionPolicy Bypass -File launcher\build.ps1
$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$tool = Split-Path -Parent $here
$repo = $tool
$out = Join-Path $tool "HongVHDLEditor.exe"
$ico = Join-Path ([IO.Path]::GetTempPath()) "HongVHDLEditor.ico"
$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) { $csc = Join-Path $env:WINDIR "Microsoft.NET\Framework\v4.0.30319\csc.exe" }
if (-not (Test-Path $csc)) { throw "The .NET Framework 4 C# compiler (csc.exe) was not found." }

# The icon (same drawing as static/icon.svg): two waveforms on a teal square.
Add-Type -AssemblyName System.Drawing
function New-IconPng([int]$size) {
    $bmp = New-Object System.Drawing.Bitmap $size, $size
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $k = $size / 64.0
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $r = 28 * $k; $x = 2 * $k; $w = 60 * $k
    $path.AddArc($x, $x, $r, $r, 180, 90)
    $path.AddArc($x + $w - $r, $x, $r, $r, 270, 90)
    $path.AddArc($x + $w - $r, $x + $w - $r, $r, $r, 0, 90)
    $path.AddArc($x, $x + $w - $r, $r, $r, 90, 90)
    $path.CloseFigure()
    $g.FillPath((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(15, 118, 110))), $path)
    $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::White), ([Math]::Max(1.5, 5 * $k))
    $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
    $pt = { param($a, $b) New-Object System.Drawing.PointF ($a * $k), ($b * $k) }
    $g.DrawLines($pen, [System.Drawing.PointF[]]@((& $pt 10 29), (& $pt 19 29), (& $pt 19 15), (& $pt 32 15), (& $pt 32 29), (& $pt 45 29), (& $pt 45 15), (& $pt 54 15)))
    $g.DrawLines($pen, [System.Drawing.PointF[]]@((& $pt 10 49), (& $pt 26 49), (& $pt 32 38), (& $pt 54 38)))
    $g.Dispose()
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    return ,$ms.ToArray()
}

# .ico with PNG images inside (Windows Vista and later read these).
$sizes = 16, 24, 32, 48, 64, 256
$pngs = $sizes | ForEach-Object { ,(New-IconPng $_) }
$f = New-Object System.IO.BinaryWriter ([System.IO.File]::Create($ico))
$f.Write([UInt16]0); $f.Write([UInt16]1); $f.Write([UInt16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
    $s = $sizes[$i]; $len = $pngs[$i].Length
    $f.Write([Byte]($s % 256)); $f.Write([Byte]($s % 256)); $f.Write([Byte]0); $f.Write([Byte]0)
    $f.Write([UInt16]1); $f.Write([UInt16]32); $f.Write([UInt32]$len); $f.Write([UInt32]$offset)
    $offset += $len
}
foreach ($p in $pngs) { $f.Write($p) }
$f.Close()

# Files served by the program: static\* as static/<name>.
$resources = @()
foreach ($f in Get-ChildItem (Join-Path $tool "static") -File) { $resources += "/resource:$($f.FullName),static/$($f.Name)" }
$f = Join-Path $repo "node_modules\mermaid\dist\mermaid.min.js"
if (-not (Test-Path $f)) { throw "Missing $f. Run 'npm install' in $repo first." }
$resources += "/resource:$f,static/mermaid.js"
# What this build is (About in the page): the repo's commit, whether the editor's files had
# changes not yet committed, and when it was built.
$commit = ""; $dirty = $false
try {
    $commit = (& git -C $repo rev-parse --short HEAD 2>$null)
    if ($commit) { $dirty = [bool](& git -C $repo status --porcelain -- src static launcher 2>$null) }
} catch { $commit = "" }
$info = Join-Path ([IO.Path]::GetTempPath()) "HongVHDLEditor-build.json"
$stamp = @{ commit = "$commit"; dirty = $dirty; built = (Get-Date -Format "yyyy-MM-dd HH:mm") } | ConvertTo-Json -Compress
[IO.File]::WriteAllText($info, $stamp, (New-Object System.Text.UTF8Encoding $false))
$resources += "/resource:$info,build.json"
if (-not (Test-Path (Join-Path $tool "static\editor.js"))) { throw "Missing static\editor.js. Run 'npm run build' in $repo first." }

# An editor window that is still open keeps the .exe in use, but Windows lets a running program
# be renamed: move it aside, so the new build goes in its place and open windows keep working.
# The old copy is deleted on a later build, once nothing runs it any more.
$old = [IO.Path]::ChangeExtension($out, ".old.exe")
if (Test-Path $old) { Remove-Item $old -ErrorAction SilentlyContinue }
if (Test-Path $out) {
    try { [IO.File]::Open($out, "Open", "ReadWrite", "None").Close() }
    catch { if (-not (Test-Path $old)) { Rename-Item $out (Split-Path -Leaf $old) } }
}

& $csc /nologo /target:winexe /optimize+ "/win32icon:$ico" "/out:$out" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll @resources (Join-Path $here "Launcher.cs")
if ($LASTEXITCODE -ne 0) { throw "csc failed ($LASTEXITCODE)" }
Remove-Item $ico, $info
Write-Host ("Built {0} ({1:N1} MB)" -f $out, ((Get-Item $out).Length / 1MB))
