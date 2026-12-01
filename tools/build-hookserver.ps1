param(
  [string]$Output = "hookserver.exe"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$source = Join-Path $PSScriptRoot "hookserver.cs"
if (-not (Test-Path -LiteralPath $source)) { throw "hookserver.cs not found: $source" }

$candidates = @(
  "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe",
  "C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe"
)
$csc = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $csc) {
  $cmd = Get-Command csc.exe -ErrorAction SilentlyContinue
  if ($cmd) { $csc = $cmd.Source }
}
if (-not $csc) { throw "csc.exe not found. Install .NET Framework 4.x." }

$outTools = Join-Path $PSScriptRoot $Output
& $csc /nologo /target:exe /optimize+ /out:$outTools $source
if ($LASTEXITCODE -ne 0) { throw "csc failed" }

$outRoot = Join-Path $root $Output
Copy-Item -LiteralPath $outTools -Destination $outRoot -Force
Write-Host "Built: $outTools"
Write-Host "Copied: $outRoot"
