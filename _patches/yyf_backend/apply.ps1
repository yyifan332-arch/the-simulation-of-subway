<#
.SYNOPSIS
    Apply the yyf_backend runtime-tuning patch set.

.DESCRIPTION
    Copies the complete patched header files from _patches\yyf_backend\files\ over the
    live tree (02_backend_yyf\include\...), and backs up every file it overwrites
    (first overwrite only) into _patches\yyf_backend\_backup\ with the same layout.

    Idempotent: re-running is safe. Backups are never overwritten, so re-applying the
    patch does not replace the pristine originals with already-patched content.

    By default only the kernel headers (02_backend_yyf\include\...) are touched.
    The frontend host 03_frontend\engine\yyf_export.cpp is wired separately and is
    applied only with -WithHost (that file is co-edited by other work streams).

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File D:\2026.10.6\_patches\yyf_backend\apply.ps1
    powershell -ExecutionPolicy Bypass -File D:\2026.10.6\_patches\yyf_backend\apply.ps1 -WithHost
#>
[CmdletBinding()]
param(
    [switch]$WithHost
)

$ErrorActionPreference = 'Stop'
$PatchRoot  = $PSScriptRoot
$RepoRoot   = Split-Path (Split-Path $PatchRoot -Parent) -Parent
$FilesRoot  = Join-Path $PatchRoot 'files'
$BackupRoot = Join-Path $PatchRoot '_backup'

if (-not (Test-Path $FilesRoot)) { throw "[apply] patch dir not found: $FilesRoot" }

function Get-RelPaths([string]$root) {
    $prefix = (Resolve-Path $root).Path.TrimEnd('\') + '\'
    Get-ChildItem -Path $root -Recurse -File | ForEach-Object { $_.FullName.Substring($prefix.Length) }
}

$targets = @()
foreach ($rel in (Get-RelPaths $FilesRoot)) {
    if (-not $WithHost -and -not $rel.StartsWith('02_backend_yyf\include\')) { continue }
    $targets += $rel
}

Write-Host "[apply] patch set : $PatchRoot"
Write-Host "[apply] live tree : $RepoRoot"
Write-Host "[apply] backup to : $BackupRoot"
Write-Host "[apply] files     : $($targets.Count)  (WithHost=$WithHost)"
Write-Host ""

$overwritten = 0; $backedUp = 0; $created = 0
foreach ($rel in $targets) {
    $src = Join-Path $FilesRoot $rel
    $dst = Join-Path $RepoRoot  $rel
    $bak = Join-Path $BackupRoot $rel
    $dstDir = Split-Path $dst -Parent
    if (-not (Test-Path $dstDir)) { New-Item -ItemType Directory -Force -Path $dstDir | Out-Null }

    if (Test-Path $dst) {
        if (-not (Test-Path $bak)) {
            New-Item -ItemType Directory -Force -Path (Split-Path $bak -Parent) | Out-Null
            Copy-Item $dst $bak -Force
            $backedUp++
            Write-Host ("[apply] backup    {0}" -f $rel)
        }
        Copy-Item $src $dst -Force
        $overwritten++
        Write-Host ("[apply] overwrite {0}" -f $rel)
    }
    else {
        Copy-Item $src $dst -Force
        $created++
        Write-Host ("[apply] create    {0}" -f $rel)
    }
}

Write-Host ""
Write-Host ("[apply] done: overwritten={0} created={1} new-backups={2}." -f $overwritten, $created, $backedUp)
Write-Host "[apply] next: cd 02_backend_yyf ; build.bat host"
exit 0
