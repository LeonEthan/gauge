param(
  [string]$ExtensionId = "",
  [string]$FirefoxId = "gauge@open-translator.dev"
)

$ErrorActionPreference = "Stop"

$HostName = "dev.gauge.agent"
$RootDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$HostScript = Join-Path $RootDir "dist\native-host\gauge-host"
$HostCmd = Join-Path $RootDir "dist\native-host\gauge-host.cmd"
$ManifestDir = Join-Path $env:LOCALAPPDATA "Gauge\NativeMessagingHosts"

$NodeBin = (Get-Command node -ErrorAction Stop).Source

if (-not (Test-Path $HostScript)) {
  Write-Host "Building native host first..."
  Push-Location $RootDir
  npm run build:native-host
  $buildExit = $LASTEXITCODE
  Pop-Location
  if ($buildExit -ne 0) {
    throw "Failed to build native host (exit code $buildExit)"
  }
}

# Pin absolute node.exe path inside launcher so GUI browsers can always invoke it
$cmdContent = "@echo off`r`n`"$NodeBin`" `"%~dp0gauge-host`" %*`r`n"
Set-Content -Path $HostCmd -Value $cmdContent -Encoding ASCII

$versionOut = & $HostCmd --version
if ($LASTEXITCODE -ne 0) {
  throw "Native host launcher verification failed (exit code $LASTEXITCODE)"
}
Write-Host "Verified native host launcher: $versionOut"

New-Item -ItemType Directory -Force -Path $ManifestDir | Out-Null

if ($ExtensionId -ne "") {
  $ChromiumManifest = Join-Path $ManifestDir "$HostName.chromium.json"
  $chromiumObj = @{
    name            = $HostName
    description     = "Gauge Local CLI Agent Bridge"
    path            = $HostCmd
    type            = "stdio"
    allowed_origins = @("chrome-extension://$ExtensionId/")
  }
  $chromiumObj | ConvertTo-Json -Depth 4 | Set-Content -Path $ChromiumManifest -Encoding UTF8

  $chromiumRegKeys = @(
    "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName",
    "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName",
    "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$HostName"
  )
  foreach ($key in $chromiumRegKeys) {
    New-Item -Path $key -Force | Out-Null
    Set-ItemProperty -Path $key -Name "(Default)" -Value $ChromiumManifest
    Write-Host "Registered Chromium registry key: $key"
  }
}

$FirefoxManifest = Join-Path $ManifestDir "$HostName.firefox.json"
$firefoxObj = @{
  name               = $HostName
  description        = "Gauge Local CLI Agent Bridge"
  path               = $HostCmd
  type               = "stdio"
  allowed_extensions = @($FirefoxId)
}
$firefoxObj | ConvertTo-Json -Depth 4 | Set-Content -Path $FirefoxManifest -Encoding UTF8

$ffRegKey = "HKCU:\Software\Mozilla\NativeMessagingHosts\$HostName"
New-Item -Path $ffRegKey -Force | Out-Null
Set-ItemProperty -Path $ffRegKey -Name "(Default)" -Value $FirefoxManifest
Write-Host "Registered Firefox registry key: $ffRegKey"

Write-Host "Gauge Native Messaging Host installation complete."
