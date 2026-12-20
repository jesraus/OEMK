$ErrorActionPreference="Stop"
Set-Location $PSScriptRoot
Add-Type -AssemblyName System.Drawing
$src=[Drawing.Image]::FromFile((Resolve-Path 'web/OEMK.png'))
$ico=[IO.BinaryWriter]::new([IO.File]::Create("$PSScriptRoot\OEMK.ico"))
$sizes=@(256,128,64,48,32,16)
$ico.Write([uint16]0);$ico.Write([uint16]1);$ico.Write([uint16]$sizes.Count)
$offset=6+16*$sizes.Count
$images=@()
foreach($size in $sizes){
 $b=[Drawing.Bitmap]::new($src,$size,$size)
 $s=[IO.MemoryStream]::new();$b.Save($s,[Drawing.Imaging.ImageFormat]::Png);$b.Dispose()
 $images+=,$s.ToArray(); $s.Dispose()
 $ico.Write([byte]($size%256));$ico.Write([byte]($size%256));$ico.Write([uint16]0);$ico.Write([uint16]1);$ico.Write([uint16]32);$ico.Write([int]$images[-1].Length);$ico.Write([int]$offset);$offset+=$images[-1].Length
}
foreach($bytes in $images){$ico.Write([byte[]]$bytes)}
$ico.Close();$src.Dispose()
& "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /codepage:65001 /target:winexe /r:System.IO.Compression.FileSystem.dll /win32icon:OEMK.ico /out:..\OEMK.exe launcher.cs
if($LASTEXITCODE){throw "OEMK.exe derlenemedi"}
