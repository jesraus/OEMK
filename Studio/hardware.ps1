$ErrorActionPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$gpu=(nvidia-smi --query-gpu=name,memory.total,memory.free --format=csv,noheader,nounits | Select-Object -First 1) -split ', '
$os=Get-CimInstance Win32_OperatingSystem
$cpu=Get-CimInstance Win32_Processor | Select-Object -First 1
$installed=(Get-CimInstance Win32_PhysicalMemory | Measure-Object -Property Capacity -Sum).Sum
$disc=Get-PSDrive -Name ($PSScriptRoot.Substring(0,1))
[ordered]@{cpu=$cpu.Name;cores=$cpu.NumberOfCores;threads=$cpu.NumberOfLogicalProcessors;installed=[math]::Round($installed/1GB);ram=[math]::Round($os.TotalVisibleMemorySize/1MB,1);free=[math]::Round($os.FreePhysicalMemory/1MB,1);gpu=$gpu[0];vram=[math]::Round([double]$gpu[1]/1024,1);vfree=[math]::Round([double]$gpu[2]/1024,1);disk=[math]::Round($disc.Free/1GB);os=$os.Caption}|ConvertTo-Json -Compress
