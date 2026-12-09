param(
  [string]$ExtensionId = "",
  [string]$FirefoxId = "inkline@open-translator.dev"
)

$ErrorActionPreference = "Stop"

$HostName = "dev.inkline.agent"
$RootDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$HostCmd = Join-Path $RootDir "dist\native-host\inkline-host.cmd"
$ManifestDir = Join-Path $env:LOCALAPPDATA "Inkline\NativeMessagingHosts"

if (-not (Test-Path $HostCmd)) {
  Write-Host "Building native host first..."
  Push-Location $RootDir
  npm run build:native-host
  Pop-Location
}

New-Item -ItemType Directory -Force -Path $ManifestDir | Out-Null

if ($ExtensionId -ne "") {
  $ChromiumManifest = Join-Path $ManifestDir "$HostName.chromium.json"
  $chromiumObj = @{
    name            = $HostName
    description     = "Inkline Local CLI Agent Bridge"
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
  description        = "Inkline Local CLI Agent Bridge"
  path               = $HostCmd
  type               = "stdio"
  allowed_extensions = @($FirefoxId)
}
$firefoxObj | ConvertTo-Json -Depth 4 | Set-Content -Path $FirefoxManifest -Encoding UTF8

$ffRegKey = "HKCU:\Software\Mozilla\NativeMessagingHosts\$HostName"
New-Item -Path $ffRegKey -Force | Out-Null
Set-ItemProperty -Path $ffRegKey -Name "(Default)" -Value $FirefoxManifest
Write-Host "Registered Firefox registry key: $ffRegKey"

Write-Host "Inkline Native Messaging Host installation complete."
