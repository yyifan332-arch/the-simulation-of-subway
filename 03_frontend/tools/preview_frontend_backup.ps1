param(
  [Parameter(Mandatory = $true)]
  [string]$Backup,
  [string]$Name = '',
  [switch]$Force,
  [switch]$Remove
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$backupRoot = Join-Path $root 'backups/frontend'

if ($Backup -match '[\\/]') {
  $src = $Backup
} else {
  $src = Join-Path $backupRoot $Backup
}
$srcNext = Join-Path $src 'web/next'
if (-not (Test-Path -LiteralPath $srcNext)) {
  throw "Backup not found or has no web/next: $srcNext"
}

if (-not $Name) {
  $Name = 'next__preview_' + (Get-Date -Format 'HHmmss')
}
if ($Name -notmatch '^[A-Za-z0-9._-]+$') {
  throw "Name may only contain letters, digits, dot, underscore, dash: $Name"
}
$dest = Join-Path $root "web/$Name"

if ($Remove) {
  if (Test-Path -LiteralPath $dest) {
    Remove-Item -LiteralPath $dest -Recurse -Force
    Write-Output "removed $dest"
  } else {
    Write-Output "not found: $dest"
  }
  return
}

if (Test-Path -LiteralPath $dest) {
  if (-not $Force) {
    throw "Preview already exists: $dest (pass -Force to replace it)"
  }
  Remove-Item -LiteralPath $dest -Recurse -Force
}

Copy-Item -LiteralPath $srcNext -Destination $dest -Recurse -Force

$index = Join-Path $dest 'index.html'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$text = [System.IO.File]::ReadAllText($index, $utf8)
$old = '<base href="/next/">'
$new = '<base href="/' + $Name + '/">'
if (-not $text.Contains($old)) {
  throw "index.html has no $old; cannot rewrite base for preview"
}
$text = $text.Replace($old, $new)
[System.IO.File]::WriteAllText($index, $text, $utf8)

Write-Output "preview : http://127.0.0.1:5010/$Name/index.html"
Write-Output "cleanup : ./tools/preview_frontend_backup.ps1 -Backup '$Backup' -Name '$Name' -Remove"
