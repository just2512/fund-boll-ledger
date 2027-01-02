# Shared read-only C: drive guard helpers for start-task.ps1 and finish-task.ps1.
# These functions only read file system metadata. They are evidence collection, not a
# whole-disk zero-write proof: inaccessible paths are reported as UNKNOWN.

function Get-CDriveGuardPaths {
    return @(
        'C:\Users\Jerry\AppData\Local\com.just2512.fundbollledger',
        'C:\Users\Jerry\AppData\Roaming\com.just2512.fundbollledger',
        'C:\Users\Jerry\.fund-boll-ledger',
        'C:\Users\Jerry\AppData\Local\tauri',
        'C:\Users\Jerry\.cargo',
        'C:\Users\Jerry\.rustup',
        'C:\Users\Jerry\AppData\Local\npm-cache',
        'C:\Users\Jerry\AppData\Local\ms-playwright'
    )
}

function Get-FileSystemStateSnapshot([string]$Path) {
    $record = [ordered]@{
        Path = $Path
        Exists = $false
        IsDirectory = $false
        LastWriteTimeUtc = $null
        Files = 0
        Bytes = 0
        Status = 'ok'
        Error = ''
    }
    try {
        if (!(Test-Path -LiteralPath $Path)) { return [pscustomobject]$record }
        $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
        $record.Exists = $true
        $record.IsDirectory = ($item -is [IO.DirectoryInfo])
        $record.LastWriteTimeUtc = $item.LastWriteTimeUtc.ToString('o')
        if ($record.IsDirectory) {
            $files = @(Get-ChildItem -LiteralPath $Path -Recurse -File -Force -ErrorAction Stop)
            $bytes = ($files | Measure-Object -Property Length -Sum).Sum
            if ($null -eq $bytes) { $bytes = 0 }
            $record.Files = [int]$files.Count
            $record.Bytes = [long]$bytes
        } else {
            $record.Files = 1
            $record.Bytes = [long]$item.Length
        }
    } catch {
        $record.Status = 'unknown'
        $record.Error = $_.Exception.Message
    }
    return [pscustomobject]$record
}

function Get-CDriveGuardSnapshot {
    $entries = @()
    foreach ($guardPath in @(Get-CDriveGuardPaths)) {
        $entries += Get-FileSystemStateSnapshot $guardPath
    }
    $status = 'ok'
    if (@($entries | Where-Object { $_.Status -ne 'ok' }).Count -gt 0) { $status = 'unknown' }
    return [pscustomobject]@{
        CapturedAt = (Get-Date).ToString('o')
        Status = $status
        Paths = $entries
    }
}

function Compare-CDriveGuardSnapshots {
    param(
        [object]$Before,
        [object]$After
    )
    $record = [ordered]@{
        Status = 'unknown'
        ChangedPaths = @()
        UnreadablePaths = @()
        Reason = ''
    }
    if ($null -eq $After) {
        $record.Reason = 'after snapshot unavailable'
        return [pscustomobject]$record
    }
    $afterEntries = @($After.Paths)
    if ($null -eq $Before) {
        $record.Status = 'unknown'
        $record.Reason = 'baseline snapshot missing in manifest'
        $record.UnreadablePaths = @($afterEntries | Where-Object { $_.Status -ne 'ok' } | ForEach-Object { "$($_.Path): $($_.Error)" })
        return [pscustomobject]$record
    }
    $beforeMap = @{}
    foreach ($entry in @($Before.Paths)) {
        if ($entry -and $entry.Path) { $beforeMap[[string]$entry.Path] = $entry }
    }
    $changed = @()
    $unreadable = @()
    foreach ($afterEntry in $afterEntries) {
        if (!$afterEntry) { continue }
        $path = [string]$afterEntry.Path
        $beforeEntry = $beforeMap[$path]
        if (!$beforeEntry) {
            $unreadable += "$path (missing in baseline; after=$($afterEntry.Status))"
            continue
        }
        $beforeStatus = [string]$beforeEntry.Status
        $afterStatus = [string]$afterEntry.Status
        if ($beforeStatus -ne 'ok' -or $afterStatus -ne 'ok') {
            $unreadable += "$path (before=$beforeStatus after=$afterStatus error=$($afterEntry.Error))"
            continue
        }
        $keys = @('Exists', 'IsDirectory', 'LastWriteTimeUtc', 'Files', 'Bytes')
        $diff = @()
        foreach ($key in $keys) {
            if ([string]$beforeEntry.$key -ne [string]$afterEntry.$key) { $diff += $key }
        }
        if ($diff.Count -gt 0) { $changed += "$path ($($diff -join ','))" }
    }
    if ($changed.Count -eq 0 -and $unreadable.Count -eq 0) {
        $record.Status = 'unchanged'
        $record.Reason = 'known C: critical paths unchanged between job start and finish'
    } elseif ($changed.Count -eq 0) {
        $record.Status = 'unknown'
        $record.Reason = 'one or more known C: critical paths could not be verified'
    } else {
        $record.Status = 'changed'
        $record.Reason = 'one or more known C: critical paths changed during job'
    }
    $record.ChangedPaths = @($changed)
    $record.UnreadablePaths = @($unreadable)
    return [pscustomobject]$record
}
