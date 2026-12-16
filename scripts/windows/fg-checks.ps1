<#
 KS Forge DEV verification checks on Windows, DEV-only, following the AST-008 run-bound status contract:
   powershell -ExecutionPolicy Bypass -File scripts\windows\fg-checks.ps1 (-Setup <ks-forge-dev-...-setup.exe> | -Exe <...\KS Forge DEV\ks-forge.exe>) [-Work <dir>] [-RunId <id>] [-StatusFile <path>]
 Refuses (FAIL) without -Setup or -Exe, and refuses anything that is not the KS Forge DEV identity
 (specs/release-cycle.md, DEV identity): the exe must be exactly %LOCALAPPDATA%\KS Forge DEV\ks-forge.exe with
 ProductName "KS Forge DEV"; a -Setup must be named ks-forge-dev-*-windows-x64-setup.exe and, once installed,
 must have produced that exe and the KSForgeDev Explorer entry. It never falls back to the production app.
 It stops a process only when its exact Path is that DEV exe, and never touches the production data folders
 (%APPDATA%\com.ks.forge, %LOCALAPPDATA%\com.ks.forge): it records a SHA-256 of each before and after and FAILs
 if either changed (close production KS Forge first: a running one changes its own files and fails this check).
 Runs KS_FORGE_SELFTEST=1 with KS_FORGE_SELFTEST_OUT inside $Work, waits up to 180 s, asserts
 `KS_FORGE_SELFTEST PASS`, and writes UTF-8 JSON {"runId":...,"result":"PASS|FAIL"} atomically via .tmp
 rename as the last line of -StatusFile.
#>
param(
    [string]$Setup,
    [string]$Exe,
    [string]$Work = (Join-Path $env:TEMP 'fg-checks'),
    [string]$RunId = 'manual',
    [string]$StatusFile = (Join-Path $Work 'status.txt')
)
$ErrorActionPreference = 'Stop'
$failed = 0
$DevExe = Join-Path $env:LOCALAPPDATA 'KS Forge DEV\ks-forge.exe'

$lines = New-Object System.Collections.Generic.List[string]
function Log($line) { Write-Host $line; $script:lines.Add([string]$line) }
function Write-Status {
    $result = if ($script:failed -gt 0) { 'FAIL' } else { 'PASS' }
    $final = [ordered]@{ runId = $RunId; result = $result } | ConvertTo-Json -Compress
    $all = @($script:lines) + $final
    $tmp = "$StatusFile.tmp"
    $parent = Split-Path -Parent $StatusFile
    if ($parent) { New-Item -ItemType Directory -Force $parent | Out-Null }
    [IO.File]::WriteAllLines($tmp, [string[]]$all, (New-Object Text.UTF8Encoding($false)))
    Move-Item -LiteralPath $tmp -Destination $StatusFile -Force
}
function Check($name, [scriptblock]$body) {
    try {
        $ok = & $body
        if ($ok -eq $true) { Log "PASS  $name" } else { Log "FAIL  $name  ($ok)"; $script:failed++ }
    } catch {
        Log "FAIL  $name  ($($_.Exception.Message))"
        $script:failed++
    }
}
function Same-Path($a, $b) {
    if (-not $a -or -not $b) { return $false }
    return [string]::Equals([IO.Path]::GetFullPath($a), [IO.Path]::GetFullPath($b), [StringComparison]::OrdinalIgnoreCase)
}
# Stops a process only when its exact Path is the DEV exe; any other path is refused.
function StopDevExe {
    Get-Process -ErrorAction SilentlyContinue | Where-Object { Same-Path $_.Path $DevExe } | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 500
}
# SHA-256 over every file (relative path, size, content hash) of a data folder, read-only.
function Folder-Hash($dir) {
    if (-not (Test-Path -LiteralPath $dir)) { return 'absent' }
    $root = (Resolve-Path -LiteralPath $dir).Path.TrimEnd('\')
    $sha = [Security.Cryptography.SHA256]::Create()
    $rows = New-Object System.Collections.Generic.List[string]
    $files = @(Get-ChildItem -LiteralPath $root -Recurse -Force -File -ErrorAction SilentlyContinue)
    foreach ($f in $files) {
        $rel = $f.FullName.Substring($root.Length)
        try {
            $fs = New-Object IO.FileStream($f.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
            try { $h = [BitConverter]::ToString($sha.ComputeHash($fs)) } finally { $fs.Dispose() }
            $rows.Add("$rel|$($f.Length)|$h")
        } catch { $rows.Add("$rel|unreadable") }
    }
    $rows.Sort([StringComparer]::OrdinalIgnoreCase)
    $all = [Text.Encoding]::UTF8.GetBytes(($rows -join "`n"))
    return "$($rows.Count) files " + [BitConverter]::ToString($sha.ComputeHash($all))
}

$prodDirs = @(
    (Join-Path $env:APPDATA 'com.ks.forge'),
    (Join-Path $env:LOCALAPPDATA 'com.ks.forge')
)
$before = @{}

try {
    New-Item -ItemType Directory -Force $Work | Out-Null

    Check 'DEV only: -Setup or -Exe is given' {
        if ($Setup -or $Exe) { $true } else { 'pass -Setup (DEV installer) or -Exe (the KS Forge DEV install); there is no fallback to production' }
    }
    if ($Setup) {
        Check 'DEV only: -Setup is a KS Forge DEV installer (ks-forge-dev-*-windows-x64-setup.exe)' {
            if ((Split-Path -Leaf $Setup) -like 'ks-forge-dev-*-windows-x64-setup.exe') { $true } else { "refused: $(Split-Path -Leaf $Setup)" }
        }
    }
    if ($Exe) {
        Check 'DEV only: -Exe is exactly the KS Forge DEV install path' {
            if (Test-Path -LiteralPath $Exe) {
                if (Same-Path (Resolve-Path -LiteralPath $Exe).Path $DevExe) { $true } else { "refused: $Exe is not $DevExe" }
            } else { "not found: $Exe" }
        }
    }

    if ($failed -eq 0) {
        foreach ($d in $prodDirs) { $before[$d] = Folder-Hash $d }
        if (Get-Process -Name 'ks-forge' -ErrorAction SilentlyContinue | Where-Object { -not (Same-Path $_.Path $DevExe) }) {
            Log 'INFO  another ks-forge process (not the DEV exe) is running and is left alone; if it writes its data, the production-data check will FAIL'
        }
    }

    if ($failed -eq 0 -and $Setup) {
        $resolvedSetup = (Resolve-Path -LiteralPath $Setup).Path
        StopDevExe
        Check 'the KS Forge DEV setup installs silently (exit 0)' {
            $code = (Start-Process -FilePath $resolvedSetup -ArgumentList '/S' -Wait -PassThru).ExitCode
            if ($code -eq 0) { $true } else { "exit $code" }
        }
    }

    if ($failed -eq 0) {
        Check 'DEV identity: exe, product name and Explorer entry' {
            if (-not (Test-Path -LiteralPath $DevExe)) { return "not installed: $DevExe" }
            $name = (Get-Item -LiteralPath $DevExe).VersionInfo.ProductName
            if ($name -ne 'KS Forge DEV') { return "ProductName is '$name', not 'KS Forge DEV'" }
            if (-not (Test-Path -LiteralPath 'HKCU:\Software\Classes\Directory\shell\KSForgeDev')) { return 'KSForgeDev Explorer entry missing' }
            $true
        }
    }

    if ($failed -eq 0) {
        $outFile = Join-Path $Work ("selftest-" + [Guid]::NewGuid().ToString('N') + '.txt')
        $prevSelftest = $env:KS_FORGE_SELFTEST
        $prevOut = $env:KS_FORGE_SELFTEST_OUT
        StopDevExe
        try {
            $env:KS_FORGE_SELFTEST = '1'
            $env:KS_FORGE_SELFTEST_OUT = $outFile
            $proc = Start-Process -FilePath $DevExe -PassThru
            $finished = $proc.WaitForExit(180000)
            if (-not $finished) { StopDevExe }
            Check 'KS_FORGE_SELFTEST completes within 180 s' {
                if ($finished) { $true } else { 'selftest timed out after 180 s' }
            }
            Check 'KS_FORGE_SELFTEST reports PASS' {
                if (-not (Test-Path -LiteralPath $outFile)) { return 'no selftest output file written' }
                $linesOut = Get-Content -LiteralPath $outFile -Encoding UTF8
                $passLine = $linesOut | Where-Object { $_ -match '^KS_FORGE_SELFTEST ' } | Select-Object -First 1
                if ($passLine -and $passLine.StartsWith('KS_FORGE_SELFTEST PASS')) {
                    Log "INFO  $passLine"
                    $true
                } else {
                    "unexpected selftest output: $passLine"
                }
            }
        } finally {
            $env:KS_FORGE_SELFTEST = $prevSelftest
            $env:KS_FORGE_SELFTEST_OUT = $prevOut
            StopDevExe
            Remove-Item -LiteralPath $outFile -Force -ErrorAction SilentlyContinue
        }
    }

    if ($before.Count -gt 0) {
        foreach ($d in $prodDirs) {
            Check "production data unchanged: $d" {
                $now = Folder-Hash $d
                if ($now -eq $before[$d]) { $true } else { "changed (before: $($before[$d]); after: $now)" }
            }
        }
    }
    Log "fg-checks: $failed failed"
} catch {
    Log "FAIL  the checks stopped early ($($_.Exception.Message))"
    $failed++
} finally {
    Write-Status
}
if ($failed -gt 0) { exit 1 }
exit 0
