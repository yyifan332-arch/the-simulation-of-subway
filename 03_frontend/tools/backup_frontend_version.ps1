param(
  [Parameter(Mandatory = $true)]
  [string]$Feature,
  [string]$Reason = '',
  [string[]]$Sources = @('web/next', 'docs')
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$backupRoot = Join-Path $root 'backups/frontend'
New-Item -ItemType Directory -Force -Path $backupRoot | Out-Null

$slug = ($Feature.ToLowerInvariant() -replace '[^a-z0-9]+', '-').Trim('-')
if (-not $slug) {
  throw 'Feature must contain at least one letter or digit.'
}

$existing = Get-ChildItem -LiteralPath $backupRoot -Directory -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -match "^frontend_\d{8}_\d{6}_$([regex]::Escape($slug))_v(\d{3})$" }
$next = 1
if ($existing) {
  $next = (($existing | ForEach-Object {
    if ($_.Name -match '_v(\d{3})$') { [int]$Matches[1] } else { 0 }
  } | Measure-Object -Maximum).Maximum) + 1
}
$version = 'v{0:D3}' -f $next
$stamp = Get-Date -Format 'yyyyMMdd_HHmmss'
$backupId = "frontend_${stamp}_${slug}_${version}"
$dest = Join-Path $backupRoot $backupId
New-Item -ItemType Directory -Path $dest | Out-Null

$copied = @()
foreach ($source in $Sources) {
  $sourcePath = Join-Path $root $source
  if (-not (Test-Path -LiteralPath $sourcePath)) {
    throw "Backup source not found: $sourcePath"
  }
  $targetPath = Join-Path $dest $source
  $targetParent = Split-Path -Parent $targetPath
  New-Item -ItemType Directory -Force -Path $targetParent | Out-Null
  Copy-Item -LiteralPath $sourcePath -Destination $targetPath -Recurse -Force
  $copied += $source
}

$files = Get-ChildItem -LiteralPath $dest -Recurse -File | ForEach-Object {
  [pscustomobject]@{
    path = $_.FullName.Substring($dest.Length + 1).Replace('\', '/')
    bytes = $_.Length
    sha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash
  }
}

$manifest = [pscustomobject]@{
  backupId = $backupId
  feature = $slug
  version = $version
  createdAt = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
  reason = $Reason
  sources = $copied
  files = $files
}
$manifest | ConvertTo-Json -Depth 5 |
  Set-Content -LiteralPath (Join-Path $dest 'MANIFEST.json') -Encoding UTF8

Write-Output $dest
Write-Output ("FILES={0}" -f $files.Count)
Write-Output ("BYTES={0}" -f (($files | Measure-Object -Property bytes -Sum).Sum))
