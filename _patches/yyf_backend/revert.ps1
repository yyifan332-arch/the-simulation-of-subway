<#
.SYNOPSIS
    Revert the yyf_backend runtime-tuning patch set.

.DESCRIPTION
    Restores the pre-patch files from _patches\yyf_backend\_backup\ and deletes the
    files that the patch set itself created (they have no backup entry, e.g.
    include\Implementation\KernelRuntimeTuning.h).

    Idempotent: running it twice yields the same tree.

    By default only kernel headers are restored. The frontend host
    03_frontend\engine\yyf_export.cpp is restored only with -WithHost.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File D:\2026.10.6\_patches\yyf_backend\revert.ps1
    powershell -ExecutionPolicy Bypass -File D:\2026.10.6\_patches\yyf_backend\revert.ps1 -WithHost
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

if (-not (Test-Path $BackupRoot)) { throw "[revert] backup dir not found: $BackupRoot (never applied?)" }

function Get-RelPaths([string]$root) {
    $prefix = (Resolve-Path $root).Path.TrimEnd('\') + '\'
    Get-ChildItem -Path $root -Recurse -File | ForEach-Object { $_.FullName.Substring($prefix.Length) }
}

$patchFiles = @(Get-RelPaths $FilesRoot)

Write-Host "[revert] patch set : $PatchRoot"
Write-Host "[revert] live tree : $RepoRoot"
Write-Host "[revert] backup dir: $BackupRoot"
Write-Host "[revert] files     : $($patchFiles.Count)  (WithHost=$WithHost)"
Write-Host ""

$restored = 0; $removed = 0; $skipped = 0
foreach ($rel in $patchFiles) {
    if (-not $WithHost -and -not $rel.StartsWith('02_backend_yyf\include\')) { continue }

    $bak = Join-Path $BackupRoot $rel
    $dst = Join-Path $RepoRoot  $rel
    if (Test-Path $bak) {
        New-Item -ItemType Directory -Force -Path (Split-Path $dst -Parent) | Out-Null
        Copy-Item $bak $dst -Force
        $restored++
        Write-Host ("[revert] restore  {0}" -f $rel)
    }
    elseif (Test-Path $dst) {
        Remove-Item $dst -Force
        $removed++
        Write-Host ("[revert] delete   {0}  (created by this patch set)" -f $rel)
    }
    else {
        $skipped++
        Write-Host ("[revert] skip     {0}  (already absent)" -f $rel)
    }
}

Write-Host ""
Write-Host ("[revert] done: restored={0} deleted={1} skipped={2}." -f $restored, $removed, $skipped)
Write-Host "[revert] next: cd 02_backend_yyf ; build.bat host"
exit 0
