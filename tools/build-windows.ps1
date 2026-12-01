param(
  [string]$CertificateThumbprint = $env:KEYCAT_CERT_THUMBPRINT,
  [string]$TimestampUrl = "http://timestamp.digicert.com",
  [switch]$SkipPack,
  [switch]$SkipHookserver,
  [switch]$RefreshApp
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
  if (-not $SkipHookserver) {
    & (Join-Path $PSScriptRoot "build-hookserver.ps1")
    if ($LASTEXITCODE -ne 0) { throw "hookserver build failed" }
  }

  if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    throw "npm not found"
  }

  $out = Join-Path $root "dist\Keycat-win32-x64"
  if (-not $SkipPack) {
    & npm run pack:win
    if ($LASTEXITCODE -ne 0) { throw "npm run pack:win failed" }
  } else {
    Write-Host "Skipping electron-packager; using existing dist\Keycat-win32-x64."
  }

  $exe = Join-Path $out "Keycat.exe"
  if (-not (Test-Path -LiteralPath $exe)) { throw "build output not found: $exe" }

  if ($RefreshApp) {
    $app = Join-Path $out "resources\app"
    if (-not (Test-Path -LiteralPath $app)) { throw "app directory not found: $app" }
    foreach ($file in @("main.js", "preload.js", "package.json", "mac-input.js", "hookserver.exe")) {
      $srcFile = Join-Path $root $file
      if (Test-Path -LiteralPath $srcFile) { Copy-Item -LiteralPath $srcFile -Destination $app -Force }
    }
    foreach ($dir in @("renderer", "assets")) {
      $srcDir = Join-Path $root $dir
      if (Test-Path -LiteralPath $srcDir) {
        $dstDir = Join-Path $app $dir
        if (Test-Path -LiteralPath $dstDir) { Remove-Item -LiteralPath $dstDir -Recurse -Force }
        Copy-Item -LiteralPath $srcDir -Destination $app -Recurse -Force
      }
    }
    Write-Host "Refreshed app files from source into $app"
  }

  if ($CertificateThumbprint -or $PfxPath) {
    & (Join-Path $PSScriptRoot "sign-windows.ps1") `
      -PfxPath $PfxPath `
      -PfxPassword $PfxPassword `
      -CertificateThumbprint $CertificateThumbprint `
      -TimestampUrl $TimestampUrl
    if ($LASTEXITCODE -ne 0) { throw "code signing failed" }
  } else {
    Write-Host "No signing certificate set; producing an unsigned portable build."
    Write-Host "Set KEYCAT_PFX_PATH (+ KEYCAT_PFX_PASSWORD) or KEYCAT_CERT_THUMBPRINT to enable Authenticode signing."
  }

  $zip = Join-Path $root "dist\Keycat-win32-x64.zip"
  if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
  Compress-Archive -Path $out -DestinationPath $zip -CompressionLevel Optimal
  Write-Host "Portable package: $zip"
} finally {
  Pop-Location
}


