# OEMK 1.5.1 · Tamamen Açık Kaynak Yerel 3D Atölye Kurulum Betiği (Windows x64 / PowerShell 5.1 & 7)
# Kaynak ve lisans: https://github.com/jesraus/OEMK (MIT)
param([switch]$SkipGPU,[switch]$SkipSkin,[switch]$UiOnly)
$ErrorActionPreference='Stop'
Set-Location -LiteralPath (Join-Path $PSScriptRoot 'Studio')
Write-Host '=== OEMK 1.5.1 · Açık Kaynak Yerel 3D Atölye Kurulumu ===' -ForegroundColor Cyan

$nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
if(!$nodeCmd){
 foreach($cand in "$env:ProgramFiles\nodejs\node.exe","${env:ProgramFiles(x86)}\nodejs\node.exe","$env:LOCALAPPDATA\Programs\nodejs\node.exe"){
  if(Test-Path -LiteralPath $cand){$env:Path=(Split-Path $cand)+";"+$env:Path;$nodeCmd=Get-Command node.exe -ErrorAction SilentlyContinue;break}
 }
}
if(!$nodeCmd){throw 'Node.js bulunamadı. Lütfen https://nodejs.org adresinden Node.js 20+ LTS kurup yeniden dene.'}
$nodeVer=(& $nodeCmd.Source -v).Trim()
Write-Host "Node.js algılandı: $nodeVer ($($nodeCmd.Source))" -ForegroundColor DarkCyan

function Confirm-Result { if($LASTEXITCODE -ne 0){throw "İşlem başarısız. Çıkış kodu $LASTEXITCODE"} }
function Get-OemkFile([string]$url,[string]$file,[string]$hash){
 if((Test-Path -LiteralPath $file) -and (Get-FileHash -LiteralPath $file).Hash -eq $hash){return}
 Write-Host "İndiriliyor: $file"
 curl.exe -fSL --retry 4 --retry-delay 2 -o "$file.part" $url
 Confirm-Result
 if((Get-FileHash -LiteralPath "$file.part").Hash -ne $hash){throw "SHA-256 farklı. $file kurulmadı."}
 Move-Item -LiteralPath "$file.part" -Destination $file -Force
}
function Get-Source([string]$folder,[string]$repo,[string]$commit){
 if(!(Get-Command git.exe -ErrorAction SilentlyContinue)){throw 'Git bulunamadı. Lütfen https://git-scm.com adresinden Git kurup yeniden dene.'}
 if(!(Test-Path "engines/$folder")){
  Write-Host "Açık kaynak depo çekiliyor: $repo"
  git clone --filter=blob:none --no-checkout "https://github.com/$repo.git" "engines/$folder"
  Confirm-Result
  git -C "engines/$folder" checkout --detach $commit
  Confirm-Result
 }elseif ((git -C "engines/$folder" rev-parse HEAD) -ne $commit){throw "$folder farklı bir sürüm içeriyor."}
}
foreach($dir in 'engines','engines/skin','engines/trellis-models','assets'){New-Item -ItemType Directory -Path $dir -Force | Out-Null}
Write-Host '[1/5] Node.js paketleri kuruluyor...'
npm.cmd ci --ignore-scripts --no-fund --no-audit
Confirm-Result
Copy-Item $nodeCmd.Source engines/node.exe -Force
if($UiOnly){
 Write-Host 'Arayüz ve yerel paketler hazırlandı (-UiOnly).' -ForegroundColor Green
 Write-Host '[5/5] OEMK.exe kontrol ediliyor...'
 if(!(Test-Path '..\OEMK.exe')){ & ./build.ps1 }
 Write-Host 'OEMK 1.5.1 hazır. OEMK.exe ile başlatabilirsin.' -ForegroundColor Green
 exit 0
}
Write-Host '[2/5] Blender Rigger eklentisi ve TripoSR (Modelado) hazırlanıyor...'
if(Get-Command git.exe -ErrorAction SilentlyContinue){
 Get-Source 'Rigger' 'asu37/Rigger' 'c8f1d1b9a8729582c61fa0ffa9a658ec4f4f6e77'
} else {
 Write-Host 'Git bulunamadı, Blender Rigger eklentisi atlandı (Blender yine çalışır).' -ForegroundColor Yellow
}
if(!(Test-Path engines/modelado/modelado-cli.exe)){
 Get-OemkFile 'https://github.com/alegauss/modelado/releases/download/v0.3.0/Modelado-Setup-0.3.0.exe' 'engines/ModeladoSetup.exe' '075924c84a7cbcc7ec45f5d9543754765684d94a8658532f8926bebf735342bc'
 $p=Start-Process engines/ModeladoSetup.exe -ArgumentList ('/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /SP- /DIR="'+$PSScriptRoot+'\Studio\engines\modelado"') -WindowStyle Hidden -Wait -PassThru
 if($p.ExitCode){throw 'Modelado kurulamadı.'}
}
& ./engines/modelado/modelado-cli.exe download object --provider cpu --models engines/tripo
Confirm-Result
if(!$SkipGPU){
 Write-Host '[3/5] TRELLIS.2 CUDA çalışma zamanı ve GGUF ağırlıkları hazırlanıyor...'
 if(!(Test-Path engines/trellis/trellis-cli.exe)){
  Get-OemkFile 'https://github.com/pwilkin/trellis.cpp/releases/download/v0.8.1/trellis-cuda-windows-x64.zip' 'engines/trellis.zip' 'd2ea7b57174d3bff438064faf0b5fbcc55c29c31e6bba5f41030936fa366ed48'
  Expand-Archive engines/trellis.zip engines/trellis -Force
 }
} else {
 Write-Host '[3/5] GPU (TRELLIS.2) atlandı (-SkipGPU).'
}
foreach($line in Get-Content weights.sha256){
 $name,$hash=$line.Trim() -split ' '
 if($name -in 'mesh-encoder.gguf','skin-vae.gguf','tokenrig.gguf'){
  if(!$SkipSkin){Get-OemkFile "https://huggingface.co/LocalAI-io/SkinTokens-GGUF/resolve/main/F16/$name" "engines/skin/$name" $hash}
 }elseif(!$SkipGPU){Get-OemkFile "https://huggingface.co/ilintar/trellis2-gguf/resolve/main/$name" "engines/trellis-models/$name" $hash}
}
if(!$SkipSkin){
 Write-Host '[4/5] SkinTokens CPU (WSL + -O3 -march=native) derleniyor...'
 Get-Source 'skin-src' 'localai-org/skin-tokens.cpp' '43aac7b0fe45f5cd802365e6964c13bfc5e5fb52'
 git -C engines/skin-src submodule update --init --recursive
 Confirm-Result
 Push-Location engines
 try {wsl.exe -d Ubuntu --exec bash ../skin-build.sh; Confirm-Result}finally{Pop-Location}
} else {
 Write-Host '[4/5] SkinTokens atlandı (-SkipSkin).'
}
Write-Host '[5/5] OEMK.exe derleniyor...'
& ./build.ps1
Write-Host 'OEMK 1.5.1 hazır. OEMK.exe ile başlat. (Ayrıntılar: KURULUM.md ve KAYNAKLAR.md)' -ForegroundColor Green
