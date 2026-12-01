param(
  [string]$PfxPath = $env:KEYCAT_PFX_PATH,
  [string]$PfxPassword = $env:KEYCAT_PFX_PASSWORD,
  [string]$CertificateThumbprint = $env:KEYCAT_CERT_THUMBPRINT,
  [string]$TimestampUrl = "http://timestamp.digicert.com",
  [string[]]$Files
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

function Find-SignTool {
  $cmd = Get-Command signtool.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $bases = @(
    "C:\Program Files (x86)\Windows Kits\10\bin",
    "C:\Program Files\Windows Kits\10\bin"
  )
  foreach ($base in $bases) {
    if (-not (Test-Path -LiteralPath $base)) { continue }
    $hit = Get-ChildItem -Path $base -Filter signtool.exe -Recurse -ErrorAction SilentlyContinue |
      Where-Object { $_.FullName -match '\\x64\\signtool\.exe$' } |
      Select-Object -First 1
    if ($hit) { return $hit.FullName }
  }
  throw "signtool.exe not found. Install the Windows SDK or add signtool to PATH."
}

if (-not $Files -or $Files.Count -eq 0) {
  $Files = @(
    (Join-Path $root "dist\Keycat-win32-x64\Keycat.exe"),
    (Join-Path $root "dist\Keycat-win32-x64\resources\app\hookserver.exe")
  )
}

if (-not $PfxPath -and -not $CertificateThumbprint) {
  throw "No signing certificate. Set KEYCAT_PFX_PATH (+ KEYCAT_PFX_PASSWORD) or KEYCAT_CERT_THUMBPRINT. A self-signed certificate is NOT trusted by Windows/HIPS."
}
if ($PfxPath -and -not (Test-Path -LiteralPath $PfxPath)) {
  throw "PFX not found: $PfxPath"
}

$signtool = Find-SignTool
foreach ($file in $Files) {
  if (-not (Test-Path -LiteralPath $file)) { throw "File not found: $file" }
  $args = @("sign", "/fd", "SHA256", "/tr", $TimestampUrl, "/td", "SHA256", "/d", "Keycat")
  if ($PfxPath) {
    $args += @("/f", $PfxPath)
    if ($PfxPassword) { $args += @("/p", $PfxPassword) }
  } else {
    $args += @("/sha1", $CertificateThumbprint)
  }
  $args += $file
  & $signtool @args
  if ($LASTEXITCODE -ne 0) { throw "Signing failed: $file" }
  $sig = Get-AuthenticodeSignature -FilePath $file
  if ($sig.Status -ne "Valid") {
    Write-Warning ("Signed but not trusted: {0} ({1})" -f $file, $sig.Status)
  } else {
    Write-Host ("Valid signature: {0} <- {1}" -f $file, $sig.SignerCertificate.Subject)
  }
}
