[CmdletBinding()]
param(
    [string]$TasksPath = 'D:\fund-boll-ledger-data\parallel-delivery\queue.json',
    [string]$Repo = 'D:\fund-boll-ledger',
    [string]$WorktreeRoot = 'D:\fund-boll-ledger-worktrees',
    [string]$DataRoot = 'D:\fund-boll-ledger-data',
    [string]$ExpectedMainSha = '',
    [string]$ClaudeExecutable = '',
    [string]$RepoSlug = '',
    [string]$GhExecutable = '',
    [double]$PrQueryTimeoutSeconds = 30,
    [switch]$AllowUnknownOpenPr,
    [int]$MaxConcurrency = 0,
    [int]$DefaultMaxAttempts = 3,
    [double]$RetryBaseDelaySeconds = 2,
    [double]$RetryMaxDelaySeconds = 30,
    [double]$TotalTimeoutSeconds = 1800,
    [switch]$ConcurrencyProbe,
    [string]$MemorySamplingProbeFile = ''
)

$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'storage-guard.ps1')
$startTaskPath = Join-Path $PSScriptRoot 'start-task.ps1'
if (!(Test-Path -LiteralPath $startTaskPath)) { throw "start-task.ps1 missing: $startTaskPath" }
if ($MaxConcurrency -lt 0) { throw 'MaxConcurrency must be >= 0 (0 = auto resource-bounded dependency-graph concurrency)' }
if ($TotalTimeoutSeconds -le 0) { throw 'TotalTimeoutSeconds must be > 0' }
if ($PrQueryTimeoutSeconds -le 0) { throw 'PrQueryTimeoutSeconds must be > 0' }
if ($RepoSlug -and $RepoSlug -notmatch '^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$') { throw "Invalid RepoSlug: $RepoSlug" }

function Assert-OnD([string]$Path, [string]$Label) {
    if ([IO.Path]::GetPathRoot($Path) -ne 'D:\') { throw "$Label must be on D: $Path" }
}

function Write-JsonFile([string]$Path, $Value) {
    $json = $Value | ConvertTo-Json -Depth 12
    [IO.File]::WriteAllText($Path, $json + "`r`n", (New-Object System.Text.UTF8Encoding($false)))
}

function ConvertTo-PsSingleQuoted([string]$Value) {
    if ($null -eq $Value) { return "''" }
    return "'" + ($Value -replace "'", "''") + "'"
}

function Get-TaskValue([object]$Object, [string[]]$Names, [object]$Default = $null) {
    if ($null -eq $Object) { return $Default }
    foreach ($name in $Names) {
        $prop = $Object.PSObject.Properties[$name]
        if ($prop) { return $prop.Value }
    }
    return $Default
}

function Get-StringArray($Value) {
    if ($null -eq $Value) { return @() }
    if ($Value -is [string]) { if ($Value.Trim()) { return @($Value.Trim()) } else { return @() } }
    return @($Value | ForEach-Object { [string]$_ } | Where-Object { ![string]::IsNullOrWhiteSpace($_) })
}

function Normalize-RepoPath([string]$Path) {
    return (($Path -replace '\\', '/').Trim() -replace '^\./', '')
}

function Get-ProcessSnapshot {
    try {
        return @(Get-CimInstance -ClassName Win32_Process -Property ProcessId, ParentProcessId, CreationDate, Name, WorkingSetSize, PeakWorkingSetSize -ErrorAction Stop)
    } catch {
        return $null
    }
}

function ConvertTo-ProcessCreationTicks([object]$Value) {
    if ($null -eq $Value) { return $null }
    try {
        if ($Value -is [datetime]) { return ([datetime]$Value).ToUniversalTime().Ticks.ToString() }
        $text = [string]$Value
        if ($text -match '^\d{17,20}$') { return $text }
        return ([Management.ManagementDateTimeConverter]::ToDateTime($text)).ToUniversalTime().Ticks.ToString()
    } catch { return $null }
}

function Test-ProcessCreationMatch([string]$Expected, [string]$Actual) {
    if (!$Expected -or !$Actual) { return $true }
    $expectedLong = [long]0
    $actualLong = [long]0
    if (![long]::TryParse($Expected, [ref]$expectedLong) -or ![long]::TryParse($Actual, [ref]$actualLong)) { return $true }
    return ([Math]::Abs($expectedLong - $actualLong) -le 10000)
}

# Strict identity check: both creation timestamps are required and must agree within 10 ms.
function Test-ProcessIdentityEqual([string]$Expected, [string]$Actual) {
    if ([string]::IsNullOrWhiteSpace($Expected) -or [string]::IsNullOrWhiteSpace($Actual)) { return $false }
    $expectedLong = [long]0
    $actualLong = [long]0
    if (![long]::TryParse($Expected, [ref]$expectedLong) -or ![long]::TryParse($Actual, [ref]$actualLong)) { return $false }
    return ([Math]::Abs($expectedLong - $actualLong) -le 10000)
}

# --- Worker process-tree memory sampling and measured per-worker budget ---
# Win32_Process.WorkingSetSize is bytes; Win32_Process.PeakWorkingSetSize is KB (verified against
# Get-Process.PeakWorkingSet64), so peak bytes = PeakWorkingSetSize * 1024.
$script:memorySampleSchemaVersion = 1
$script:defaultMemorySampleMaxAgeHours = 24.0
$script:defaultMemorySafetyMarginPercent = 25.0
$script:defaultReservedMemoryMB = 256
$script:memorySamplesWritten = 0

function Get-MemorySamplesPath {
    if ($env:FUND_BOLL_LEDGER_MEMORY_SAMPLES_PATH) { return [string]$env:FUND_BOLL_LEDGER_MEMORY_SAMPLES_PATH }
    return (Join-Path $dataRoot 'parallel-delivery\memory-samples.jsonl')
}

function Get-MemorySampleMaxAgeHours {
    $raw = [string]$env:FUND_BOLL_LEDGER_MEMORY_SAMPLE_MAX_AGE_HOURS
    $parsed = 0.0
    if ($raw -and [double]::TryParse($raw, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$parsed) -and $parsed -gt 0) { return $parsed }
    return $script:defaultMemorySampleMaxAgeHours
}

function Get-MemorySafetyMarginPercent {
    $raw = [string]$env:FUND_BOLL_LEDGER_MEMORY_SAFETY_MARGIN_PERCENT
    $parsed = 0.0
    if ($raw -and [double]::TryParse($raw, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$parsed) -and $parsed -ge 0 -and $parsed -le 1000) { return $parsed }
    return $script:defaultMemorySafetyMarginPercent
}

function New-WorkerMemoryState {
    param([int]$WorkerPid, [string]$WorkerCreationTicks)
    return [pscustomobject]@{
        WorkerPid = $WorkerPid
        WorkerCreationTicks = [string]$WorkerCreationTicks
        Processes = @{}
        SampleCount = 0
        TreePeakBytes = [long]0
        TreeWorkingSetPeakBytes = [long]0
        SamplingErrors = New-Object System.Collections.ArrayList
        IdentityMismatches = New-Object System.Collections.ArrayList
        DuplicateExcludedPids = New-Object System.Collections.ArrayList
        FirstSampleAt = $null
        LastSampleAt = $null
        StartedAt = (Get-Date).ToString('o')
        EndedAt = $null
    }
}

function Add-MemorySamplingMessage {
    param([object]$State, [string]$Field, [string]$Message)
    if ($null -eq $State -or [string]::IsNullOrWhiteSpace($Message)) { return $false }
    $list = $State.$Field
    if ($null -eq $list) { return $false }
    if (!@($list).Contains($Message)) { [void]$list.Add($Message); return $true }
    return $false
}

# One snapshot frame attributed across all running workers. Each process PID is claimed by at most
# one worker per frame (global ClaimedPids) so two workers can never double-count a shared process.
# Process peaks are retained after exit; identity is checked against WorkerCreationTicks and tracked
# descendants so a reused PID is never attributed to the wrong worker.
function Invoke-WorkerMemorySampleFrame {
    param(
        [object[]]$Workers,
        [object[]]$Snapshot,
        [string]$SampleTime,
        [hashtable]$ClaimedPids = $null
    )
    $outcome = [ordered]@{
        ObservedWorkers = 0
        ObservedProcesses = 0
        Errors = @()
        IdentityMismatches = @()
        DuplicateExcluded = @()
    }
    if ($null -eq $ClaimedPids) { $ClaimedPids = @{} }
    if ($null -eq $Snapshot) {
        foreach ($worker in @($Workers)) {
            if ($null -eq $worker.MemoryState) { continue }
            Add-MemorySamplingMessage $worker.MemoryState 'SamplingErrors' 'snapshot_unavailable'
            $outcome.Errors += ("$($worker.Id):snapshot_unavailable")
        }
        return $outcome
    }
    $byId = @{}
    $children = @{}
    foreach ($proc in @($Snapshot)) {
        $procId = 0
        if (![int]::TryParse([string]$proc.ProcessId, [ref]$procId) -or $procId -le 0) { continue }
        $byId[$procId] = $proc
        $parentId = 0
        [void][int]::TryParse([string]$proc.ParentProcessId, [ref]$parentId)
        if (!$children.ContainsKey($parentId)) { $children[$parentId] = New-Object System.Collections.ArrayList }
        [void]$children[$parentId].Add($procId)
    }
    foreach ($worker in @($Workers)) {
        $state = $worker.MemoryState
        if ($null -eq $state) { continue }
        $workerPid = [int]$worker.WorkerPid
        if ($workerPid -le 0) {
            Add-MemorySamplingMessage $state 'SamplingErrors' 'invalid_worker_pid'
            $outcome.Errors += "$($worker.Id):invalid_worker_pid"
            continue
        }
        $rootProc = $byId[$workerPid]
        $mismatchFound = $false
        if ($null -ne $rootProc) {
            $rootTicks = [string](ConvertTo-ProcessCreationTicks $rootProc.CreationDate)
            $expectedRoot = [string]$worker.WorkerCreationTicks
            if ([string]::IsNullOrWhiteSpace($expectedRoot) -and ![string]::IsNullOrWhiteSpace($rootTicks)) {
                $worker.WorkerCreationTicks = $rootTicks
                $state.WorkerCreationTicks = $rootTicks
                $expectedRoot = $rootTicks
            }
            if ([string]::IsNullOrWhiteSpace($expectedRoot) -or !(Test-ProcessIdentityEqual $expectedRoot $rootTicks)) {
                $msg = "root_identity_mismatch:expected=${expectedRoot}:actual=${rootTicks}"
                if (Add-MemorySamplingMessage $state 'IdentityMismatches' $msg) { $outcome.IdentityMismatches += "$($worker.Id):$msg" }
                $mismatchFound = $true
            }
        }
        $liveKeys = @{}
        $queue = New-Object System.Collections.Generic.Queue[int]
        $queued = @{}
        $tracked = $worker.TrackedDescendants
        if ($null -eq $tracked) { $tracked = @{} }
        if (!$mismatchFound) {
            if ($null -ne $rootProc) { $queued[$workerPid] = $true; $queue.Enqueue($workerPid) }
            foreach ($key in @($tracked.Keys)) {
                $pidValue = 0
                if (![int]::TryParse([string]$key, [ref]$pidValue) -or $pidValue -le 0) { continue }
                $liveProc = $byId[$pidValue]
                if ($null -eq $liveProc) { continue }
                $trackedTicks = [string]$tracked[$key]
                $liveTicks = [string](ConvertTo-ProcessCreationTicks $liveProc.CreationDate)
                if (!(Test-ProcessIdentityEqual $trackedTicks $liveTicks)) {
                    $msg = "descendant_identity_mismatch:pid=${pidValue}:expected=${trackedTicks}:actual=${liveTicks}"
                    if (Add-MemorySamplingMessage $state 'IdentityMismatches' $msg) { $outcome.IdentityMismatches += "$($worker.Id):$msg" }
                    continue
                }
                if (!$queued.ContainsKey($pidValue)) { $queued[$pidValue] = $true; $queue.Enqueue($pidValue) }
            }
        }
        $observedThisFrame = 0
        [long]$frameWorkingSum = 0
        while ($queue.Count -gt 0) {
            $curPid = $queue.Dequeue()
            $curProc = $byId[$curPid]
            if ($null -eq $curProc) { continue }
            $curTicks = [string](ConvertTo-ProcessCreationTicks $curProc.CreationDate)
            if ([string]::IsNullOrWhiteSpace($curTicks)) {
                Add-MemorySamplingMessage $state 'SamplingErrors' "missing_process_identity:pid=$curPid"
                $outcome.Errors += "$($worker.Id):missing_process_identity:pid=$curPid"
                continue
            }
            if ($curPid -ne $workerPid -and $tracked.ContainsKey($curPid)) {
                $expectedTicks = [string]$tracked[$curPid]
                if (!(Test-ProcessIdentityEqual $expectedTicks $curTicks)) {
                    $msg = "descendant_identity_mismatch:pid=${curPid}:expected=${expectedTicks}:actual=${curTicks}"
                    if (Add-MemorySamplingMessage $state 'IdentityMismatches' $msg) { $outcome.IdentityMismatches += "$($worker.Id):$msg" }
                    continue
                }
            }
            if ($ClaimedPids.ContainsKey($curPid)) {
                $owner = [string]$ClaimedPids[$curPid]
                if ($owner -ne [string]$worker.Id) {
                    $msg = "duplicate_excluded:pid=${curPid}:owner=${owner}"
                    if (Add-MemorySamplingMessage $state 'DuplicateExcludedPids' $msg) { $outcome.DuplicateExcluded += "$($worker.Id):$msg" }
                }
                continue
            }
            $ClaimedPids[$curPid] = [string]$worker.Id
            [long]$working = 0
            [long]$peak = 0
            try { $working = [long]$curProc.WorkingSetSize } catch { $working = 0 }
            try {
                if ($null -ne $curProc.PSObject.Properties['PeakWorkingSetBytes'] -and $null -ne $curProc.PeakWorkingSetBytes) {
                    $peak = [long]$curProc.PeakWorkingSetBytes
                } else {
                    [long]$peakKb = 0
                    if ($null -ne $curProc.PeakWorkingSetSize) { $peakKb = [long]$curProc.PeakWorkingSetSize }
                    $peak = $peakKb * 1024
                }
            } catch { $peak = 0 }
            if ($working -lt 0) { $working = 0 }
            if ($peak -lt $working) { $peak = $working }
            $name = [string]$curProc.Name
            $key = "$curPid|$curTicks"
            $entry = $state.Processes[$key]
            if ($null -eq $entry) {
                $entry = [pscustomobject]@{
                    Pid = $curPid
                    CreationTicks = $curTicks
                    Name = $name
                    ParentPid = 0
                    FirstSeen = $SampleTime
                    LastSeen = $SampleTime
                    PeakWorkingSetBytes = $peak
                    MaxObservedWorkingSetBytes = $working
                    Exited = $false
                    ExitedAt = $null
                }
                try { $entry.ParentPid = [int]$curProc.ParentProcessId } catch { $entry.ParentPid = 0 }
                $state.Processes[$key] = $entry
            } else {
                $entry.Name = $name
                $entry.LastSeen = $SampleTime
                if ($peak -gt $entry.PeakWorkingSetBytes) { $entry.PeakWorkingSetBytes = $peak }
                if ($working -gt $entry.MaxObservedWorkingSetBytes) { $entry.MaxObservedWorkingSetBytes = $working }
                $entry.Exited = $false
                $entry.ExitedAt = $null
            }
            $liveKeys[$key] = $true
            $observedThisFrame += 1
            $frameWorkingSum += $working
            $outcome.ObservedProcesses += 1
            if ($children.ContainsKey($curPid)) {
                foreach ($childId in @($children[$curPid])) {
                    if (!$queued.ContainsKey($childId)) { $queued[$childId] = $true; $queue.Enqueue([int]$childId) }
                }
            }
        }
        foreach ($key in @($state.Processes.Keys)) {
            if (!$liveKeys.ContainsKey($key)) {
                $entry = $state.Processes[$key]
                if (!$entry.Exited) { $entry.Exited = $true; $entry.ExitedAt = $SampleTime }
            }
        }
        if ($observedThisFrame -gt 0 -and !$mismatchFound) {
            $state.SampleCount += 1
            if ($null -eq $state.FirstSampleAt) { $state.FirstSampleAt = $SampleTime }
            $state.LastSampleAt = $SampleTime
            $outcome.ObservedWorkers += 1
        }
        [long]$treePeak = 0
        foreach ($key in @($state.Processes.Keys)) { $treePeak += [long]$state.Processes[$key].PeakWorkingSetBytes }
        if ($treePeak -gt $state.TreePeakBytes) { $state.TreePeakBytes = $treePeak }
        if ($frameWorkingSum -gt $state.TreeWorkingSetPeakBytes) { $state.TreeWorkingSetPeakBytes = $frameWorkingSum }
    }
    return $outcome
}

function Get-WorkerMemoryRecord {
    param([object]$Worker, [string]$RunId, [string]$RecordedAt)
    $state = $Worker.MemoryState
    if ($null -eq $state) { return $null }
    $processes = @()
    foreach ($entry in @($state.Processes.Values | Sort-Object Pid, CreationTicks)) {
        $processes += [ordered]@{
            Pid = [int]$entry.Pid
            CreationTicks = [string]$entry.CreationTicks
            Name = [string]$entry.Name
            ParentPid = [int]$entry.ParentPid
            FirstSeen = [string]$entry.FirstSeen
            LastSeen = [string]$entry.LastSeen
            PeakWorkingSetBytes = [long]$entry.PeakWorkingSetBytes
            MaxObservedWorkingSetBytes = [long]$entry.MaxObservedWorkingSetBytes
            Exited = [bool]$entry.Exited
            ExitedAt = $entry.ExitedAt
        }
    }
    [long]$treePeak = 0
    foreach ($proc in $processes) { $treePeak += [long]$proc.PeakWorkingSetBytes }
    $claudeCount = @($processes | Where-Object { ([string]$_.Name) -match '(?i)^claude(\.exe)?$' }).Count
    $rootPresent = @($processes | Where-Object { [int]$_.Pid -eq [int]$state.WorkerPid -and (Test-ProcessIdentityEqual ([string]$state.WorkerCreationTicks) ([string]$_.CreationTicks)) }).Count -gt 0
    return [ordered]@{
        SchemaVersion = [int]$script:memorySampleSchemaVersion
        RecordedAt = [string]$RecordedAt
        RunId = [string]$RunId
        TaskId = [string]$Worker.Id
        Attempt = [int]$Worker.Attempts
        WorkerPid = [int]$state.WorkerPid
        WorkerCreationTicks = [string]$state.WorkerCreationTicks
        StartedAt = [string]$state.StartedAt
        EndedAt = [string]$state.EndedAt
        FirstSampleAt = $state.FirstSampleAt
        LastSampleAt = $state.LastSampleAt
        SampleCount = [int]$state.SampleCount
        ProcessCount = @($processes).Count
        RootProcessPresent = [bool]$rootPresent
        ClaudeProcessCount = [int]$claudeCount
        TreePeakBytes = [long]$treePeak
        TreePeakMB = [Math]::Round(($treePeak / 1MB), 3)
        TreeWorkingSetPeakBytes = [long]$state.TreeWorkingSetPeakBytes
        SamplingErrors = @($state.SamplingErrors)
        IdentityMismatches = @($state.IdentityMismatches)
        DuplicateExcludedPids = @($state.DuplicateExcludedPids)
        Processes = $processes
    }
}

# A history record is usable as budget evidence only when it is fresh, identifies a full worker
# tree (wrapper root + descendants, never a lone claude.exe), has verifiable process identities,
# no sampling/identity failures, and its declared tree peak equals the sum of process peaks.
function Test-MemorySampleValidity {
    param([object]$Record, [datetime]$Now, [double]$MaxAgeHours = 24)
    if ($null -eq $Record) { return [pscustomobject]@{ Valid = $false; Reason = 'null_record'; TreePeakBytes = [long]0 } }
    $recordedAtText = [string]$Record.RecordedAt
    if ([string]::IsNullOrWhiteSpace($recordedAtText)) { return [pscustomobject]@{ Valid = $false; Reason = 'missing_recorded_at'; TreePeakBytes = [long]0 } }
    try { $recordedAt = [datetimeoffset]::Parse($recordedAtText).UtcDateTime } catch { return [pscustomobject]@{ Valid = $false; Reason = 'invalid_recorded_at'; TreePeakBytes = [long]0 } }
    $ageHours = ($Now.ToUniversalTime() - $recordedAt).TotalHours
    if ($MaxAgeHours -gt 0 -and $ageHours -gt $MaxAgeHours) {
        return [pscustomobject]@{ Valid = $false; Reason = "sample_expired:ageHours=$([Math]::Round($ageHours, 2))"; TreePeakBytes = [long]0 }
    }
    if ($ageHours -lt -0.1) { return [pscustomobject]@{ Valid = $false; Reason = 'sample_timestamp_in_future'; TreePeakBytes = [long]0 } }
    $workerPid = 0
    if (![int]::TryParse([string]$Record.WorkerPid, [ref]$workerPid) -or $workerPid -le 0) { return [pscustomobject]@{ Valid = $false; Reason = 'invalid_worker_pid'; TreePeakBytes = [long]0 } }
    $workerTicks = [string]$Record.WorkerCreationTicks
    if ([string]::IsNullOrWhiteSpace($workerTicks) -or $workerTicks -notmatch '^\d{17,20}$') { return [pscustomobject]@{ Valid = $false; Reason = 'missing_worker_identity'; TreePeakBytes = [long]0 } }
    $samplingErrors = @($Record.SamplingErrors | Where-Object { [string]$_ })
    if ($samplingErrors.Count -gt 0) { return [pscustomobject]@{ Valid = $false; Reason = ('sampling_error:' + [string]$samplingErrors[0]); TreePeakBytes = [long]0 } }
    $mismatches = @($Record.IdentityMismatches | Where-Object { [string]$_ })
    if ($mismatches.Count -gt 0) { return [pscustomobject]@{ Valid = $false; Reason = ('identity_mismatch:' + [string]$mismatches[0]); TreePeakBytes = [long]0 } }
    $processes = @($Record.Processes)
    if ($processes.Count -lt 2) { return [pscustomobject]@{ Valid = $false; Reason = 'insufficient_process_tree'; TreePeakBytes = [long]0 } }
    if ([int]$Record.ProcessCount -ne $processes.Count) { return [pscustomobject]@{ Valid = $false; Reason = 'process_count_mismatch'; TreePeakBytes = [long]0 } }
    $seenKeys = @{}
    $seenPids = @{}
    [long]$sumPeak = 0
    $rootFound = $false
    $nonRootFound = $false
    foreach ($proc in $processes) {
        $procPid = 0
        if (![int]::TryParse([string]$proc.Pid, [ref]$procPid) -or $procPid -le 0) { return [pscustomobject]@{ Valid = $false; Reason = 'invalid_process_pid'; TreePeakBytes = [long]0 } }
        $procTicks = [string]$proc.CreationTicks
        if ([string]::IsNullOrWhiteSpace($procTicks) -or $procTicks -notmatch '^\d{17,20}$') { return [pscustomobject]@{ Valid = $false; Reason = 'missing_process_identity'; TreePeakBytes = [long]0 } }
        $key = "$procPid|$procTicks"
        if ($seenKeys.ContainsKey($key)) { return [pscustomobject]@{ Valid = $false; Reason = "duplicate_process:pid=$procPid"; TreePeakBytes = [long]0 } }
        $seenKeys[$key] = $true
        if ($seenPids.ContainsKey($procPid)) { return [pscustomobject]@{ Valid = $false; Reason = "duplicate_pid:pid=$procPid"; TreePeakBytes = [long]0 } }
        $seenPids[$procPid] = $true
        [long]$peak = 0
        if (![long]::TryParse([string]$proc.PeakWorkingSetBytes, [ref]$peak) -or $peak -le 0) { return [pscustomobject]@{ Valid = $false; Reason = "invalid_process_peak:pid=$procPid"; TreePeakBytes = [long]0 } }
        $sumPeak += $peak
        if ($procPid -eq $workerPid) {
            if (!(Test-ProcessIdentityEqual $workerTicks $procTicks)) { return [pscustomobject]@{ Valid = $false; Reason = "root_identity_mismatch:pid=$workerPid"; TreePeakBytes = [long]0 } }
            $rootFound = $true
        } else {
            $nonRootFound = $true
        }
    }
    if (!$rootFound) { return [pscustomobject]@{ Valid = $false; Reason = 'root_process_missing'; TreePeakBytes = [long]0 } }
    if (!$nonRootFound) { return [pscustomobject]@{ Valid = $false; Reason = 'insufficient_process_tree'; TreePeakBytes = [long]0 } }
    [long]$treePeak = 0
    if (![long]::TryParse([string]$Record.TreePeakBytes, [ref]$treePeak) -or $treePeak -le 0) { return [pscustomobject]@{ Valid = $false; Reason = 'invalid_tree_peak'; TreePeakBytes = [long]0 } }
    if ($treePeak -ne $sumPeak) { return [pscustomobject]@{ Valid = $false; Reason = "tree_peak_sum_mismatch:declared=${treePeak}:sum=${sumPeak}"; TreePeakBytes = [long]0 } }
    return [pscustomobject]@{ Valid = $true; Reason = ''; TreePeakBytes = $treePeak }
}

function Get-MemoryBudgetFromLedger {
    param([string]$LedgerPath, [datetime]$Now, [double]$MaxAgeHours = 24, [double]$SafetyMarginPercent = 25)
    $budget = [ordered]@{
        Ok = $false
        Reason = ''
        LedgerPath = [string]$LedgerPath
        MaxSampleAgeHours = $MaxAgeHours
        SafetyMarginPercent = $SafetyMarginPercent
        TotalRecords = 0
        ValidRecords = 0
        RejectedRecords = 0
        RejectionSummary = @()
        ObservedPeakBytes = [long]0
        ObservedPeakMB = 0.0
        BudgetPerWorkerMB = 0.0
        BudgetPerWorkerBytes = [long]0
        Evidence = $null
        Formula = ''
    }
    if ([string]::IsNullOrWhiteSpace($LedgerPath) -or !(Test-Path -LiteralPath $LedgerPath)) {
        $budget.Reason = 'ledger_missing'
        return [pscustomobject]$budget
    }
    $lines = @()
    try { $lines = @([IO.File]::ReadAllLines($LedgerPath, [Text.Encoding]::UTF8)) } catch {
        $budget.Reason = 'ledger_unreadable:' + $_.Exception.Message
        return [pscustomobject]$budget
    }
    $reasons = @{}
    $lineNumber = 0
    [long]$bestPeak = 0
    $bestRecord = $null
    $bestLine = 0
    foreach ($line in $lines) {
        $lineNumber += 1
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        $budget.TotalRecords += 1
        $record = $null
        try { $record = $line | ConvertFrom-Json } catch {
            $budget.RejectedRecords += 1
            if (!$reasons.ContainsKey('invalid_json')) { $reasons['invalid_json'] = 0 }
            $reasons['invalid_json'] += 1
            continue
        }
        $validity = Test-MemorySampleValidity $record $Now $MaxAgeHours
        if (!$validity.Valid) {
            $budget.RejectedRecords += 1
            $reasonKey = ([string]$validity.Reason) -replace ':.*$', ''
            if (!$reasons.ContainsKey($reasonKey)) { $reasons[$reasonKey] = 0 }
            $reasons[$reasonKey] += 1
            continue
        }
        $budget.ValidRecords += 1
        [long]$peak = $validity.TreePeakBytes
        if ($peak -gt $bestPeak) {
            $bestPeak = $peak
            $bestRecord = $record
            $bestLine = $lineNumber
        }
    }
    $budget.RejectionSummary = @($reasons.Keys | Sort-Object | ForEach-Object { [ordered]@{ Reason = [string]$_; Count = [int]$reasons[$_] } })
    if ($budget.ValidRecords -eq 0) {
        $summaryReasons = @($budget.RejectionSummary | ForEach-Object { "$($_.Reason)=$($_.Count)" }) -join ','
        $budget.Reason = if ($summaryReasons) { 'no_valid_samples:' + $summaryReasons } else { 'no_valid_samples' }
        return [pscustomobject]$budget
    }
    $marginMultiplier = 1.0 + ($SafetyMarginPercent / 100.0)
    [long]$budgetBytes = [long][Math]::Ceiling([double]$bestPeak * $marginMultiplier)
    $budgetMB = [Math]::Ceiling(($budgetBytes / 1MB) * 10.0) / 10.0
    $budget.Ok = $true
    $budget.ObservedPeakBytes = $bestPeak
    $budget.ObservedPeakMB = [Math]::Round(($bestPeak / 1MB), 3)
    $budget.BudgetPerWorkerBytes = $budgetBytes
    $budget.BudgetPerWorkerMB = [Math]::Round($budgetMB, 1)
    $budget.Reason = ''
    $budget.Formula = "ceil(maxObservedTreePeakBytes=$bestPeak * (1 + $SafetyMarginPercent/100)) = $budgetBytes bytes = $([Math]::Round($budgetMB, 1)) MB"
    $budget.Evidence = [ordered]@{
        Source = [string]$LedgerPath
        Line = [int]$bestLine
        RecordedAt = [string]$bestRecord.RecordedAt
        RunId = [string]$bestRecord.RunId
        TaskId = [string]$bestRecord.TaskId
        Attempt = [int]$bestRecord.Attempt
        WorkerPid = [int]$bestRecord.WorkerPid
        WorkerCreationTicks = [string]$bestRecord.WorkerCreationTicks
        ProcessCount = [int]$bestRecord.ProcessCount
        ClaudeProcessCount = [int]$bestRecord.ClaudeProcessCount
        TreePeakBytes = $bestPeak
        ValidSampleCount = [int]$budget.ValidRecords
        RejectedSampleCount = [int]$budget.RejectedRecords
    }
    return [pscustomobject]$budget
}

function Complete-WorkerMemoryObservation {
    param([object]$Worker, [string]$EndedAt)
    $state = $Worker.MemoryState
    if ($null -eq $state) { return $null }
    $state.EndedAt = $EndedAt
    foreach ($entry in @($state.Processes.Values)) {
        if (!$entry.Exited) { $entry.Exited = $true; $entry.ExitedAt = $EndedAt }
    }
    if ([int]$state.SampleCount -le 0 -or $state.Processes.Count -eq 0) {
        Add-SchedulerEvent 'memory_sample_unavailable' ([string]$Worker.Id) ("attempt=$($Worker.Attempts) pid=$($state.WorkerPid) samples=$($state.SampleCount) errors=" + (@($state.SamplingErrors) -join ';'))
        return $null
    }
    $record = Get-WorkerMemoryRecord $Worker $runId $EndedAt
    if ($null -eq $record) { return $null }
    $structural = Test-MemorySampleValidity $record (Get-Date) 0
    if (!$structural.Valid) {
        Add-SchedulerEvent 'memory_sample_discarded' ([string]$Worker.Id) ("attempt=$($Worker.Attempts) pid=$($state.WorkerPid) samples=$($state.SampleCount) processes=$($record.ProcessCount) treePeakBytes=$($record.TreePeakBytes) reason=$($structural.Reason)")
        return $null
    }
    $ledgerPath = Get-MemorySamplesPath
    $ledgerDir = Split-Path -Path $ledgerPath -Parent
    $writeOk = $false
    $writeError = ''
    try {
        if ($ledgerDir -and !(Test-Path -LiteralPath $ledgerDir)) { New-Item -ItemType Directory -Force -Path $ledgerDir -ErrorAction Stop | Out-Null }
        $ledgerLock = Enter-ExecutionFileLock ($ledgerPath + '.lock') 10
        if ($null -eq $ledgerLock) {
            $writeError = 'ledger_lock_timeout'
        } else {
            try {
                [IO.File]::AppendAllText($ledgerPath, (($record | ConvertTo-Json -Depth 8 -Compress) + "`n"), (New-Object System.Text.UTF8Encoding($false)))
                $writeOk = $true
                $script:memorySamplesWritten += 1
            } finally {
                try { $ledgerLock.Dispose() } catch { }
            }
        }
    } catch {
        $writeError = $_.Exception.Message
    }
    if ($writeOk) {
        Add-SchedulerEvent 'memory_sample_recorded' ([string]$Worker.Id) ("attempt=$($Worker.Attempts) pid=$($state.WorkerPid) samples=$($state.SampleCount) processes=$($record.ProcessCount) claudeProcesses=$($record.ClaudeProcessCount) exitedProcesses=$(@($record.Processes | Where-Object { $_.Exited }).Count) treePeakBytes=$($record.TreePeakBytes) treePeakMB=$($record.TreePeakMB) ledger=$ledgerPath")
    } else {
        Add-SchedulerEvent 'memory_sample_write_failed' ([string]$Worker.Id) ("attempt=$($Worker.Attempts) reason=$writeError")
    }
    return $record
}

function Get-AutoConcurrencyLimit {
    $cpuCount = 0
    $availableMemoryMB = 0.0
    $cpuLimit = 1
    $memoryLimit = 1
    $hardCap = 8
    $reservedMemoryMB = [int]$script:defaultReservedMemoryMB
    $memoryBudgetValid = $false
    $memoryBudget = $null
    $memoryBudgetReason = ''
    $maxAgeHours = $script:defaultMemorySampleMaxAgeHours
    $marginPercent = $script:defaultMemorySafetyMarginPercent
    $ledgerPath = ''
    try {
        if ($env:FUND_BOLL_LEDGER_FORCE_RESOURCE_PROBE_FAILURE) { throw 'forced resource probe failure' }
        $cpuCount = [Environment]::ProcessorCount
        if ($cpuCount -lt 1) { throw "invalid processor count: $cpuCount" }
        $memoryOverrideRaw = [string]$env:FUND_BOLL_LEDGER_AVAILABLE_MEMORY_MB_OVERRIDE
        $memoryOverride = 0.0
        if ($memoryOverrideRaw -and [double]::TryParse($memoryOverrideRaw, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$memoryOverride) -and $memoryOverride -gt 0) {
            $availableMemoryMB = $memoryOverride
        }
        if ($availableMemoryMB -le 0) {
            $memory = $null
            try {
                $memory = Get-CimInstance -ClassName Win32_PerfFormattedData_PerfOS_Memory -ErrorAction Stop | Select-Object -First 1
            } catch { $memory = $null }
            if ($null -ne $memory -and $null -ne $memory.PSObject.Properties['AvailableMBytes']) {
                $availableMemoryMB = [double]$memory.AvailableMBytes
            }
        }
        if ($availableMemoryMB -le 0) {
            $os = Get-CimInstance -ClassName Win32_OperatingSystem -Property FreePhysicalMemory, TotalVisibleMemorySize -ErrorAction Stop | Select-Object -First 1
            if ($null -eq $os) { throw 'operating system memory unavailable' }
            $availableMemoryMB = [double]$os.FreePhysicalMemory / 1024.0
        }
        if ($availableMemoryMB -le 0) { throw "invalid available memory: $availableMemoryMB" }
        $cpuLimit = [Math]::Max(1, [Math]::Min($hardCap, $cpuCount - 1))
        $ledgerPath = Get-MemorySamplesPath
        $maxAgeHours = Get-MemorySampleMaxAgeHours
        $marginPercent = Get-MemorySafetyMarginPercent
        $memoryBudget = Get-MemoryBudgetFromLedger $ledgerPath (Get-Date) $maxAgeHours $marginPercent
        if ($null -ne $memoryBudget -and $memoryBudget.Ok -and $memoryBudget.BudgetPerWorkerMB -gt 0) {
            $memoryBudgetValid = $true
            $usableMemoryMB = $availableMemoryMB - $reservedMemoryMB
            if ($usableMemoryMB -lt 0) { $usableMemoryMB = 0.0 }
            $memoryLimit = [Math]::Max(1, [Math]::Floor($usableMemoryMB / $memoryBudget.BudgetPerWorkerMB))
        } else {
            # Without a valid measured sample, degrade to one worker rather than assuming a fixed per-worker budget.
            $memoryLimit = 1
            $memoryBudgetReason = 'memory_budget_unavailable:' + [string]$memoryBudget.Reason
        }
        $limit = [Math]::Max(1, [Math]::Min($hardCap, [Math]::Min($cpuLimit, $memoryLimit)))
        return [pscustomobject]@{
            Ok = $true
            Limit = [int]$limit
            CpuCount = [int]$cpuCount
            CpuLimit = [int]$cpuLimit
            AvailableMemoryMB = [Math]::Round($availableMemoryMB, 1)
            MemoryLimit = [int]$memoryLimit
            HardCap = [int]$hardCap
            ReservedMemoryMB = [int]$reservedMemoryMB
            Fallback = [bool](!$memoryBudgetValid)
            MemoryBudgetValid = [bool]$memoryBudgetValid
            MemoryBudgetPerWorkerMB = $(if ($null -ne $memoryBudget) { [double]$memoryBudget.BudgetPerWorkerMB } else { 0.0 })
            ObservedPeakMemoryBytes = $(if ($null -ne $memoryBudget) { [long]$memoryBudget.ObservedPeakBytes } else { [long]0 })
            ObservedPeakMemoryMB = $(if ($null -ne $memoryBudget) { [double]$memoryBudget.ObservedPeakMB } else { 0.0 })
            MemorySafetyMarginPercent = [double]$marginPercent
            MemorySampleMaxAgeHours = [double]$maxAgeHours
            MemorySampleLedger = [string]$ledgerPath
            MemorySampleValidCount = $(if ($null -ne $memoryBudget) { [int]$memoryBudget.ValidRecords } else { 0 })
            MemorySampleRejectedCount = $(if ($null -ne $memoryBudget) { [int]$memoryBudget.RejectedRecords } else { 0 })
            MemorySampleRejectSummary = @($memoryBudget.RejectionSummary)
            MemoryBudgetEvidence = $memoryBudget.Evidence
            MemoryBudgetFormula = $(if ($memoryBudgetValid) { [string]$memoryBudget.Formula } else { '' })
            Reason = $(if ($memoryBudgetValid) { '' } else { $memoryBudgetReason })
        }
    } catch {
        # Detection failure must never fall back to unbounded concurrency.
        return [pscustomobject]@{
            Ok = $false
            Limit = 1
            CpuCount = [int]$cpuCount
            CpuLimit = [int]$cpuLimit
            AvailableMemoryMB = [Math]::Round($availableMemoryMB, 1)
            MemoryLimit = 1
            HardCap = [int]$hardCap
            ReservedMemoryMB = [int]$reservedMemoryMB
            Fallback = $true
            MemoryBudgetValid = $false
            MemoryBudgetPerWorkerMB = 0.0
            ObservedPeakMemoryBytes = [long]0
            ObservedPeakMemoryMB = 0.0
            MemorySafetyMarginPercent = 0.0
            MemorySampleMaxAgeHours = 0.0
            MemorySampleLedger = ''
            MemorySampleValidCount = 0
            MemorySampleRejectedCount = 0
            MemorySampleRejectSummary = @()
            MemoryBudgetEvidence = $null
            MemoryBudgetFormula = ''
            Reason = $_.Exception.Message
        }
    }
}

function Invoke-MemorySamplingProbe {
    param([string]$ProbeFile)
    if (!(Test-Path -LiteralPath $ProbeFile)) { throw "memory sampling probe file not found: $ProbeFile" }
    $spec = [IO.File]::ReadAllText($ProbeFile, [Text.Encoding]::UTF8) | ConvertFrom-Json
    $workers = @()
    foreach ($workerSpec in @($spec.Workers)) {
        $worker = [pscustomobject]@{
            Id = [string]$workerSpec.TaskId
            Attempts = [int]$workerSpec.Attempt
            WorkerPid = [int]$workerSpec.WorkerPid
            WorkerCreationTicks = [string]$workerSpec.WorkerCreationTicks
            TrackedDescendants = @{}
            MemoryState = $null
        }
        if ($workerSpec.PSObject.Properties['TrackedDescendants'] -and $null -ne $workerSpec.TrackedDescendants) {
            foreach ($prop in $workerSpec.TrackedDescendants.PSObject.Properties) {
                $trackedPid = 0
                if ([int]::TryParse([string]$prop.Name, [ref]$trackedPid) -and $trackedPid -gt 0) { $worker.TrackedDescendants[$trackedPid] = [string]$prop.Value }
            }
        }
        $worker.MemoryState = New-WorkerMemoryState $worker.WorkerPid $worker.WorkerCreationTicks
        $workers += $worker
    }
    $framesOut = @()
    foreach ($frame in @($spec.Frames)) {
        $sampleTime = [string]$frame.Time
        $snapshot = $null
        $snapshotAvailable = $true
        if ($frame.PSObject.Properties['SnapshotAvailable'] -and $frame.SnapshotAvailable -eq $false) { $snapshotAvailable = $false }
        elseif ($null -eq $frame.Snapshot) { $snapshotAvailable = $false }
        else { $snapshot = @($frame.Snapshot) }
        $outcome = Invoke-WorkerMemorySampleFrame $workers $(if ($snapshotAvailable) { $snapshot } else { $null }) $sampleTime
        $framesOut += [ordered]@{
            Time = $sampleTime
            SnapshotAvailable = [bool]$snapshotAvailable
            ObservedWorkers = [int]$outcome.ObservedWorkers
            ObservedProcesses = [int]$outcome.ObservedProcesses
            Errors = @($outcome.Errors)
            IdentityMismatches = @($outcome.IdentityMismatches)
            DuplicateExcluded = @($outcome.DuplicateExcluded)
        }
    }
    $endedAt = [string]$spec.EndedAt
    if (!$endedAt) { $endedAt = (Get-Date).ToString('o') }
    $workerResults = @()
    foreach ($worker in $workers) {
        $record = Get-WorkerMemoryRecord $worker $runId $endedAt
        $structural = if ($null -ne $record) { Test-MemorySampleValidity $record (Get-Date) 0 } else { [pscustomobject]@{ Valid = $false; Reason = 'no_record'; TreePeakBytes = [long]0 } }
        $completed = Complete-WorkerMemoryObservation $worker $endedAt
        $workerResults += [ordered]@{
            TaskId = [string]$worker.Id
            SampleCount = [int]$worker.MemoryState.SampleCount
            SamplingErrors = @($worker.MemoryState.SamplingErrors)
            IdentityMismatches = @($worker.MemoryState.IdentityMismatches)
            DuplicateExcludedPids = @($worker.MemoryState.DuplicateExcludedPids)
            TreePeakBytes = [long]$worker.MemoryState.TreePeakBytes
            Record = $record
            StructuralValidity = $structural
            Written = ($null -ne $completed)
        }
    }
    return [ordered]@{
        LedgerPath = (Get-MemorySamplesPath)
        Workers = $workerResults
        Frames = $framesOut
    }
}

# Walk a single Win32_Process snapshot from the given roots plus still-alive recorded intermediaries.
# Returns @{ Pid = CreationTicks } for every process reachable below the roots.
function Get-DescendantMap([object[]]$Snapshot, [int[]]$RootPids, [hashtable]$KnownDescendants = $null) {
    $info = @{}
    $children = @{}
    foreach ($p in @($Snapshot)) {
        $procId = 0
        if (![int]::TryParse([string]$p.ProcessId, [ref]$procId) -or $procId -le 0) { continue }
        $parentId = 0
        [void][int]::TryParse([string]$p.ParentProcessId, [ref]$parentId)
        $info[$procId] = [string](ConvertTo-ProcessCreationTicks $p.CreationDate)
        if (!$children.ContainsKey($parentId)) { $children[$parentId] = New-Object System.Collections.ArrayList }
        [void]$children[$parentId].Add($procId)
    }
    $result = @{}
    $queue = New-Object System.Collections.Generic.Queue[int]
    $visited = @{}
    foreach ($rootPid in @($RootPids)) {
        if ($rootPid -gt 0 -and !$visited.ContainsKey([int]$rootPid)) {
            $visited[[int]$rootPid] = $true
            $queue.Enqueue([int]$rootPid)
        }
    }
    if ($null -ne $KnownDescendants) {
        foreach ($knownKey in @($KnownDescendants.Keys)) {
            $knownId = 0
            if ([int]::TryParse([string]$knownKey, [ref]$knownId) -and $knownId -gt 0 -and $info.ContainsKey($knownId) -and !$visited.ContainsKey($knownId)) {
                $visited[$knownId] = $true
                $queue.Enqueue($knownId)
            }
        }
    }
    while ($queue.Count -gt 0) {
        $current = $queue.Dequeue()
        if (!$children.ContainsKey($current)) { continue }
        foreach ($childId in $children[$current]) {
            if ($visited.ContainsKey($childId)) { continue }
            $visited[$childId] = $true
            if ($childId -ne $PID) { $result[$childId] = [string]$info[$childId] }
            $queue.Enqueue($childId)
        }
    }
    return $result
}

function Stop-DescendantPids([hashtable]$Candidates) {
    $killed = @()
    $remaining = @()
    $ordered = @($Candidates.Keys | ForEach-Object { [int]$_ } | Sort-Object -Descending)
    foreach ($procId in $ordered) {
        if ($procId -le 0 -or $procId -eq $PID) { continue }
        if (!(Get-Process -Id $procId -ErrorAction SilentlyContinue)) { continue }
        $expectedTicks = [string]$Candidates[$procId]
        $actualTicks = $null
        try { $actualTicks = (Get-Process -Id $procId -ErrorAction Stop).StartTime.ToUniversalTime().Ticks.ToString() } catch { $actualTicks = $null }
        if (!(Test-ProcessCreationMatch $expectedTicks $actualTicks)) { continue }
        try { & taskkill.exe /F /T /PID ([string]$procId) 2>$null | Out-Null } catch { }
        Start-Sleep -Milliseconds 30
        if (Get-Process -Id $procId -ErrorAction SilentlyContinue) { $remaining += $procId } else { $killed += $procId }
    }
    return [pscustomobject]@{ Killed = @($killed); Remaining = @($remaining) }
}

# Reap descendants left behind by an already-exited worker root. taskkill /T only walks live
# descendants, and a dead intermediate breaks the parent chain, so use the tracked map too.
function Stop-OrphanedWorkerProcesses([object]$Task, [int]$WorkerPid) {
    $candidates = @{}
    $rootPids = @()
    if ($WorkerPid -gt 0) { $rootPids += $WorkerPid }
    if ($Task.ClaudePid -and [int]$Task.ClaudePid -gt 0) { $rootPids += [int]$Task.ClaudePid }
    if ($null -eq $Task.TrackedDescendants) { $Task.TrackedDescendants = @{} }
    $snapshot = Get-ProcessSnapshot
    if ($null -ne $snapshot -and $rootPids.Count -gt 0) {
        $found = Get-DescendantMap $snapshot $rootPids $Task.TrackedDescendants
        foreach ($key in @($found.Keys)) { $candidates[[int]$key] = [string]$found[$key] }
    }
    foreach ($key in @($Task.TrackedDescendants.Keys)) {
        $id = [int]$key
        if (!$candidates.ContainsKey($id)) { $candidates[$id] = [string]$Task.TrackedDescendants[$key] }
    }
    if ($candidates.Count -eq 0) { return [pscustomobject]@{ Killed = @(); Remaining = @() } }
    return Stop-DescendantPids $candidates
}

function Stop-ProcessTree([object]$Process, [hashtable]$TrackedDescendants = $null) {
    if ($null -eq $Process) { return [pscustomobject]@{ Signalled = $false; Exited = $true; Pid = $null; Orphans = @() } }
    $pidValue = $null
    try { $pidValue = [int]$Process.Id } catch { $pidValue = $null }
    $alreadyExited = $false
    try {
        $alreadyExited = [bool]$Process.HasExited
    } catch {
        return [pscustomobject]@{ Signalled = $false; Exited = $false; Pid = $pidValue; Orphans = @() }
    }
    if ($alreadyExited -and !$pidValue) {
        return [pscustomobject]@{ Signalled = $false; Exited = $true; Pid = $null; Orphans = @() }
    }
    $signalled = $false
    $exited = $alreadyExited
    if (!$alreadyExited -and $pidValue) {
        $signalled = $true
        try { & taskkill.exe /F /T /PID ([string]$pidValue) 2>$null | Out-Null } catch { }
        try { $exited = $Process.WaitForExit(5000) } catch { $exited = $false }
        if (!$exited) {
            try { if (!$Process.HasExited) { $Process.Kill() } } catch { }
            try { $exited = $Process.WaitForExit(2000) } catch { $exited = $false }
        }
    }
    $orphans = @()
    if ($exited -and $pidValue) {
        $candidates = @{}
        $snapshot = Get-ProcessSnapshot
        if ($null -ne $snapshot) {
            $found = Get-DescendantMap $snapshot @($pidValue) $TrackedDescendants
            foreach ($key in @($found.Keys)) { $candidates[[int]$key] = [string]$found[$key] }
        }
        if ($null -ne $TrackedDescendants) {
            foreach ($key in @($TrackedDescendants.Keys)) {
                $id = [int]$key
                if (!$candidates.ContainsKey($id)) { $candidates[$id] = [string]$TrackedDescendants[$key] }
            }
        }
        if ($candidates.Count -gt 0) {
            $reap = Stop-DescendantPids $candidates
            $orphans = @($reap.Killed) + @($reap.Remaining)
        }
    }
    return [pscustomobject]@{ Signalled = $signalled; Exited = [bool]$exited; Pid = $pidValue; Orphans = @($orphans) }
}

function Test-ProductionChangedFile([string]$Path) {
    $normalized = Normalize-RepoPath $Path
    if (!$normalized) { return $false }
    $lower = $normalized.ToLowerInvariant()
    if ($lower.EndsWith('.md')) { return $false }
    if ($lower -match '(^|/)(.*\.(test|spec)\.[^/]+)$') { return $false }
    if ($lower -match '^(docs|\.github|e2e|tests?|__fixtures__)/') { return $false }
    if ($lower -match '(^|/)__fixtures__/') { return $false }
    return $true
}

function Enter-ExecutionFileLock([string]$LockPath, [double]$TimeoutSeconds) {
    $lockDeadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ($true) {
        try {
            return [IO.File]::Open($LockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
        } catch [System.IO.IOException] {
            if ((Get-Date) -ge $lockDeadline) { return $null }
            Start-Sleep -Milliseconds 50
        } catch [System.UnauthorizedAccessException] {
            if ((Get-Date) -ge $lockDeadline) { return $null }
            Start-Sleep -Milliseconds 50
        }
    }
}

function Get-TextSha256([string]$Text) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes([string]$Text)
        return (($sha.ComputeHash($bytes) | ForEach-Object { $_.ToString('x2') }) -join '')
    } finally {
        $sha.Dispose()
    }
}

function Get-VerificationPlanDigest([object]$Task) {
    $plan = @(
        'build=' + ([string]$Task.BuildCommand).Trim(),
        'test=' + ([string]$Task.TestCommand).Trim(),
        'ci=' + ([string]$Task.CiWaitCommand).Trim()
    ) -join "`n"
    return Get-TextSha256 $plan
}

function Get-DependencyFingerprint([object]$Task) {
    $parts = New-Object System.Collections.ArrayList
    foreach ($depId in @($Task.DependsOn | Sort-Object)) {
        $dep = $script:taskById[$depId]
        if ($null -eq $dep) { [void]$parts.Add([string]$depId + ':missing'); continue }
        [void]$parts.Add([string]$depId + ':' + [string]$dep.CommitSha + ':' + (Get-VerificationPlanDigest $dep))
    }
    return ((@($parts)) -join ';')
}

function Get-VerificationCacheKey([object]$Task, [string]$Kind, [string]$CommandText) {
    $material = @(
        'schema=1',
        'repo=' + $script:repoRoot,
        'kind=' + $Kind,
        'commit=' + [string]$Task.CommitSha,
        'command=' + (Get-TextSha256 ([string]$CommandText).Trim()),
        'plan=' + (Get-VerificationPlanDigest $Task),
        'dependencies=' + (Get-DependencyFingerprint $Task)
    ) -join "`n"
    return Get-TextSha256 $material
}

function Get-VerificationCacheLookup([object]$Task, [string]$Kind, [string]$CommandText) {
    if (!$Task.CommitSha -or [string]::IsNullOrWhiteSpace($CommandText)) {
        return [pscustomobject]@{ Hit = $false; Key = ''; Record = $null }
    }
    $key = Get-VerificationCacheKey $Task $Kind $CommandText
    $script:verifyCacheStats.Lookups += 1
    $cachePath = Join-Path $script:verifyCacheDir ($key + '.json')
    if (!(Test-Path -LiteralPath $cachePath)) {
        $script:verifyCacheStats.Misses += 1
        return [pscustomobject]@{ Hit = $false; Key = $key; Record = $null }
    }
    try {
        $record = [IO.File]::ReadAllText($cachePath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    } catch {
        $script:verifyCacheStats.Misses += 1
        return [pscustomobject]@{ Hit = $false; Key = $key; Record = $null }
    }
    if ($null -ne $record -and [string]$record.Key -eq $key -and [int]$record.ExitCode -eq 0 -and [string]$record.Kind -eq $Kind -and [string]$record.CommitSha -eq [string]$Task.CommitSha) {
        $script:verifyCacheStats.Hits += 1
        return [pscustomobject]@{ Hit = $true; Key = $key; Record = $record }
    }
    $script:verifyCacheStats.Misses += 1
    return [pscustomobject]@{ Hit = $false; Key = $key; Record = $null }
}

function Save-VerificationCacheRecord([object]$Task, [string]$Kind, [string]$CommandText, [int]$ExitCode) {
    if ($ExitCode -ne 0 -or !$Task.CommitSha -or [string]::IsNullOrWhiteSpace($CommandText)) { return }
    $key = Get-VerificationCacheKey $Task $Kind $CommandText
    try {
        if (!(Test-Path -LiteralPath $script:verifyCacheDir)) {
            New-Item -ItemType Directory -Force -Path $script:verifyCacheDir -ErrorAction Stop | Out-Null
        }
        $lock = Enter-ExecutionFileLock $script:verifyCacheLockPath 15
        if ($null -eq $lock) {
            Add-SchedulerEvent 'verify_cache_write_skipped' $Task.Id ("kind=$Kind reason=cache_lock_timeout")
            return
        }
        try {
            $tmpPath = Join-Path $script:verifyCacheDir ($key + '.tmp.' + $PID + '.' + [guid]::NewGuid().ToString('N').Substring(0, 8))
            $record = [ordered]@{
                SchemaVersion = 1
                Key = $key
                Kind = $Kind
                Repo = $script:repoRoot
                CommitSha = $Task.CommitSha
                CommandSha256 = (Get-TextSha256 ([string]$CommandText).Trim())
                PlanDigest = (Get-VerificationPlanDigest $Task)
                DependencyFingerprint = (Get-DependencyFingerprint $Task)
                ExitCode = 0
                VerifiedAt = (Get-Date).ToString('o')
                TaskId = $Task.Id
                Branch = $Task.Branch
            }
            Write-JsonFile $tmpPath $record
            Move-Item -LiteralPath $tmpPath -Destination (Join-Path $script:verifyCacheDir ($key + '.json')) -Force -ErrorAction Stop
            $script:verifyCacheStats.Writes += 1
        } finally {
            $lock.Dispose()
        }
    } catch {
        Add-SchedulerEvent 'verify_cache_write_failed' $Task.Id ("kind=$Kind error=" + $_.Exception.Message)
    }
}

function Get-ProcessCapture([string]$FilePath, [string]$Arguments, [string]$WorkingDirectory) {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $FilePath
    $psi.Arguments = $Arguments
    $psi.WorkingDirectory = $WorkingDirectory
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $process = [System.Diagnostics.Process]::Start($psi)
    $outTask = $process.StandardOutput.ReadToEndAsync()
    $errTask = $process.StandardError.ReadToEndAsync()
    return [pscustomobject]@{
        Process = $process
        OutTask = $outTask
        ErrTask = $errTask
        StdOut = ''
        StdErr = ''
    }
}

function Complete-CapturedProcess([object]$State, [string]$StdOutPath, [string]$StdErrPath) {
    if ($null -eq $State -or $null -eq $State.Process) { return $null }
    try {
        if (!$State.Process.HasExited) { return $null }
        $State.Process.WaitForExit()
        $exitCode = $State.Process.ExitCode
    } catch {
        return [pscustomobject]@{ ExitCode = 1; Error = $_.Exception.Message }
    }
    $stdout = ''
    $stderr = ''
    try { if ($State.OutTask) { $stdout = [string]$State.OutTask.Result } } catch { $stdout = "stdout read failed: $($_.Exception.Message)" }
    try { if ($State.ErrTask) { $stderr = [string]$State.ErrTask.Result } } catch { $stderr = "stderr read failed: $($_.Exception.Message)" }
    try { [IO.File]::WriteAllText($StdOutPath, $stdout, (New-Object System.Text.UTF8Encoding($false))) } catch { }
    try { [IO.File]::WriteAllText($StdErrPath, $stderr, (New-Object System.Text.UTF8Encoding($false))) } catch { }
    return [pscustomobject]@{ ExitCode = [int]$exitCode; StdOut = $stdout; StdErr = $stderr; Error = '' }
}

function Read-TextTail([string]$Path, [int]$MaxChars = 16000) {
    if (!$Path -or !(Test-Path -LiteralPath $Path)) { return '' }
    try {
        $text = [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8)
        if ($text.Length -gt $MaxChars) { return $text.Substring($text.Length - $MaxChars) }
        return $text
    } catch { return '' }
}

function Get-ClaudeFailureText([string]$StdOut, [string]$StdErr) {
    $lines = New-Object System.Collections.ArrayList
    $insideClaude = $false
    foreach ($line in @([string]$StdOut -split "`r?`n")) {
        if ($line -match '^Launching Claude Code') { $insideClaude = $true; continue }
        if ($line -match '^JOB_FINISHED') { $insideClaude = $false; continue }
        if ($insideClaude) { $null = $lines.Add($line) }
    }
    $text = ($lines -join "`n")
    if ($StdErr) { $text = $text + "`n" + $StdErr }
    return $text
}

function Test-RetryableText([string]$Text) {
    if ([string]::IsNullOrWhiteSpace($Text)) { return $false }
    # Context-bound transient failure patterns only: bare numbers such as line 403
    # in a compiler error must not trigger retries. Callers pass only Claude output,
    # not finish-task audit lists that may contain unrelated task names like retry-429.
    $patterns = @(
        'API Error', 'HTTP\s+(?:403|429|5\d\d)\b', '(?:status|code)[\s:=]+(?:403|429|5\d\d)\b',
        '(?:error|exception)[\s:=-]+(?:403|429|5\d\d)\b',
        'rate[ _-]?limit', 'too many requests', 'temporarily unavailable',
        'service unavailable', '\bECONNRESET\b', 'connection reset', 'overloaded',
        'fetch failed', 'timed out', 'request timeout'
    )
    foreach ($pattern in $patterns) {
        if ($Text -match $pattern) { return $true }
    }
    return $false
}

function Resolve-GhPath([string]$ExplicitPath) {
    if ($ExplicitPath) {
        if (Test-Path -LiteralPath $ExplicitPath) { return (Resolve-Path -LiteralPath $ExplicitPath).Path }
        $explicitCmd = Get-Command $ExplicitPath -ErrorAction SilentlyContinue
        if ($explicitCmd) { return [string]$explicitCmd.Source }
        return ''
    }
    $ghCmd = Get-Command gh -ErrorAction SilentlyContinue
    if ($ghCmd) { return [string]$ghCmd.Source }
    return ''
}

function Invoke-GhPrList([string]$GhPath, [string]$Slug, [int]$Limit, [double]$TimeoutSeconds) {
    $prArgs = 'pr list --repo "' + $Slug + '" --state open --limit ' + $Limit + ' --json headRefName,headRefOid,number'
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    if ($GhPath -match '\.ps1$') {
        $psi.FileName = $script:powershellExe
        $psi.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $GhPath + '" ' + $prArgs
    } elseif ($GhPath -match '\.(cmd|bat)$') {
        $psi.FileName = $env:ComSpec
        $psi.Arguments = '/d /s /c "' + ('"' + $GhPath + '" ' + $prArgs) + '"'
    } else {
        $psi.FileName = $GhPath
        $psi.Arguments = $prArgs
    }
    $psi.WorkingDirectory = $repoRoot
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    try {
        $psi.EnvironmentVariables['GH_PROMPT_DISABLED'] = '1'
        $psi.EnvironmentVariables['GIT_TERMINAL_PROMPT'] = '0'
        $process = [System.Diagnostics.Process]::Start($psi)
    } catch {
        return [pscustomobject]@{ Ok = $false; StdOut = ''; StdErr = ''; Reason = 'gh_start_failed:' + $_.Exception.Message }
    }
    $outTask = $process.StandardOutput.ReadToEndAsync()
    $errTask = $process.StandardError.ReadToEndAsync()
    $timeoutMs = [int]([Math]::Max(1, [Math]::Round($TimeoutSeconds * 1000)))
    $exited = $false
    try { $exited = $process.WaitForExit($timeoutMs) } catch { $exited = $false }
    if (!$exited) {
        $kill = Stop-ProcessTree $process
        return [pscustomobject]@{ Ok = $false; StdOut = ''; StdErr = ''; Reason = "gh_timeout:$TimeoutSeconds"; KillExited = $kill.Exited }
    }
    $stdout = ''
    $stderr = ''
    try { $stdout = [string]$outTask.Result } catch { $stdout = '' }
    try { $stderr = [string]$errTask.Result } catch { $stderr = '' }
    if ($process.ExitCode -ne 0) {
        return [pscustomobject]@{ Ok = $false; StdOut = $stdout; StdErr = $stderr; Reason = "gh_exit_$($process.ExitCode)" }
    }
    return [pscustomobject]@{ Ok = $true; StdOut = $stdout; StdErr = $stderr; Reason = '' }
}

function Convert-GhPrListOutput([string]$Text, [int]$Limit) {
    $result = [ordered]@{
        Status = 'unknown'
        Ok = $false
        Reason = ''
        Count = 0
        Truncated = $false
        Branches = @{}
    }
    $trim = ''
    if ($null -ne $Text) { $trim = $Text.Trim() }
    if ([string]::IsNullOrWhiteSpace($trim)) { $result.Reason = 'invalid_json:empty_output'; return [pscustomobject]$result }
    if ($trim[0] -ne '[' -or $trim[$trim.Length - 1] -ne ']') { $result.Reason = 'invalid_json:root_not_array'; return [pscustomobject]$result }
    if ($trim -match '^\[\s*\]$') {
        $result.Status = 'ok'; $result.Ok = $true; $result.Count = 0
        return [pscustomobject]$result
    }
    try {
        $parsed = $trim | ConvertFrom-Json -ErrorAction Stop
    } catch {
        $result.Reason = 'invalid_json:parse_failed'
        return [pscustomobject]$result
    }
    if ($null -eq $parsed -or $parsed -isnot [System.Array]) {
        $result.Reason = 'invalid_json:root_not_array'
        return [pscustomobject]$result
    }
    $items = @($parsed)
    $result.Count = $items.Count
    if ($items.Count -ge $Limit) {
        $result.Reason = "truncated_limit_reached:$($items.Count)>=$Limit"
        $result.Truncated = $true
        return [pscustomobject]$result
    }
    $branches = @{}
    foreach ($item in $items) {
        if ($null -eq $item -or $item -isnot [System.Management.Automation.PSCustomObject]) {
            $result.Reason = 'invalid_item:not_object'
            return [pscustomobject]$result
        }
        foreach ($field in @('headRefName', 'headRefOid', 'number')) {
            if (!$item.PSObject.Properties[$field]) {
                $result.Reason = "invalid_item:missing_$field"
                return [pscustomobject]$result
            }
        }
        $nameValue = $item.PSObject.Properties['headRefName'].Value
        $oidValue = $item.PSObject.Properties['headRefOid'].Value
        $numberValue = $item.PSObject.Properties['number'].Value
        if ($nameValue -isnot [string] -or [string]::IsNullOrWhiteSpace([string]$nameValue) -or ([string]$nameValue) -match '\s') {
            $result.Reason = 'invalid_item:headRefName'
            return [pscustomobject]$result
        }
        if ($oidValue -isnot [string] -or ([string]$oidValue) -notmatch '^[0-9a-fA-F]{40}$') {
            $result.Reason = 'invalid_item:headRefOid'
            return [pscustomobject]$result
        }
        $numberInt = 0
        if (($numberValue -is [int] -or $numberValue -is [long]) -and [int]::TryParse([string]$numberValue, [ref]$numberInt) -and $numberInt -gt 0) {
            # valid
        } else {
            $result.Reason = 'invalid_item:number'
            return [pscustomobject]$result
        }
        $name = [string]$nameValue
        $branches[$name] = [ordered]@{ Number = $numberInt; Head = [string]$oidValue }
    }
    $result.Status = 'ok'
    $result.Ok = $true
    $result.Reason = ''
    $result.Branches = $branches
    return [pscustomobject]$result
}

function Get-OpenPrQuery([string]$Slug, [string]$GhPath, [int]$Limit, [double]$TimeoutSeconds) {
    $query = [ordered]@{
        Applicable = [bool]$Slug
        Status = 'unknown'
        Ok = $false
        Reason = ''
        Limit = $Limit
        Count = 0
        Truncated = $false
        Branches = @{}
    }
    if (!$Slug) {
        $query.Status = 'not_applicable'
        $query.Reason = 'origin is not a GitHub remote'
        return [pscustomobject]$query
    }
    if ($Slug -notmatch '^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$') {
        $query.Reason = 'invalid_repo_slug'
        return [pscustomobject]$query
    }
    if (!$GhPath) {
        $query.Reason = 'gh_unavailable'
        return [pscustomobject]$query
    }
    $run = Invoke-GhPrList $GhPath $Slug $Limit $TimeoutSeconds
    if (!$run.Ok) {
        $query.Reason = $run.Reason
        return [pscustomobject]$query
    }
    $parsed = Convert-GhPrListOutput $run.StdOut $Limit
    $query.Status = $parsed.Status
    $query.Ok = [bool]$parsed.Ok
    $query.Reason = $parsed.Reason
    $query.Count = [int]$parsed.Count
    $query.Truncated = [bool]$parsed.Truncated
    $query.Branches = $parsed.Branches
    return [pscustomobject]$query
}

foreach ($pair in @(@($Repo, 'Repo'), @($WorktreeRoot, 'WorktreeRoot'), @($DataRoot, 'DataRoot'))) {
    if (!(Test-Path -LiteralPath $pair[0])) { throw "$($pair[1]) does not exist: $($pair[0])" }
    Assert-OnD ((Resolve-Path -LiteralPath $pair[0]).Path) $pair[1]
}
if (!(Test-Path -LiteralPath $TasksPath)) { throw "Task queue not found: $TasksPath" }
$repoRoot = (Resolve-Path -LiteralPath $Repo).Path.TrimEnd('\')
$wtRoot = (Resolve-Path -LiteralPath $WorktreeRoot).Path.TrimEnd('\')
$dataRoot = (Resolve-Path -LiteralPath $DataRoot).Path.TrimEnd('\')
$worktreeInitLockPath = Join-Path $dataRoot 'worktree-init.lock'
$script:repoRoot = $repoRoot
$script:verifyCacheDir = Join-Path $dataRoot 'parallel-delivery\cache\verify'
$script:verifyCacheLockPath = Join-Path $dataRoot 'parallel-delivery\cache\verify.lock'
$script:verifyCacheStats = [ordered]@{ Lookups = 0; Hits = 0; Misses = 0; Writes = 0 }
$script:taskById = @{}

$mainSha = ((& git -C $repoRoot rev-parse main 2>$null) -join '').Trim()
$originMainSha = ((& git -C $repoRoot rev-parse origin/main 2>$null) -join '').Trim()
if ($LASTEXITCODE -ne 0 -or !$mainSha -or !$originMainSha) { throw 'Cannot resolve main/origin/main' }
if ($mainSha -ne $originMainSha) { throw "Local main ($mainSha) differs from origin/main ($originMainSha)" }
if ($ExpectedMainSha -and $mainSha -ne $ExpectedMainSha) { throw "Baseline mismatch: expected $ExpectedMainSha, actual $mainSha" }
$runId = (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + ([guid]::NewGuid().ToString('N').Substring(0, 6))
$runShort = $runId.Substring($runId.Length - 6)
$runDir = Join-Path $dataRoot ('parallel-delivery\' + $runId)
$promptDir = Join-Path $runDir 'prompts'
$logDir = Join-Path $runDir 'logs'
New-Item -ItemType Directory -Force -Path $runDir, $promptDir, $logDir | Out-Null
$schedulerLog = Join-Path $runDir 'scheduler.log'
$events = New-Object System.Collections.ArrayList

function Add-SchedulerEvent([string]$Type, [string]$TaskId, [string]$Message) {
    $entry = [ordered]@{
        Time = (Get-Date).ToString('o')
        Type = $Type
        TaskId = $TaskId
        Message = $Message
    }
    if ($null -ne $events) { $null = $events.Add($entry) }
    try {
        if ($schedulerLog) {
            [IO.File]::AppendAllText($schedulerLog, ($entry.Time + ' ' + $Type + ' ' + $TaskId + ' ' + $Message + "`r`n"), (New-Object System.Text.UTF8Encoding($false)))
        }
    } catch { }
}

if ($ConcurrencyProbe) {
    $probeResult = Get-AutoConcurrencyLimit
    Write-Output ($probeResult | ConvertTo-Json -Depth 10)
    exit 0
}
if ($MemorySamplingProbeFile) {
    $probeResult = Invoke-MemorySamplingProbe -ProbeFile $MemorySamplingProbeFile
    Write-Output ($probeResult | ConvertTo-Json -Depth 12)
    exit 0
}

function Fail-Task([object]$Task, [string]$Reason) {
    if ($Task.Status -in @('Pass', 'Fail')) { return }
    $endTime = (Get-Date).ToString('o')
    $Task.Status = 'Fail'
    $Task.Error = $Reason
    $Task.EndedAt = $endTime
    if ($Task.CurrentAttempt -and $Task.CurrentAttempt.Outcome -in @('running', 'worker_ok', 'verifying')) {
        $Task.CurrentAttempt.Outcome = 'fail'
        $Task.CurrentAttempt.Error = $Reason
        if ([string]::IsNullOrWhiteSpace([string]$Task.CurrentAttempt.EndedAt)) { $Task.CurrentAttempt.EndedAt = $endTime }
    }
    Add-SchedulerEvent 'task_fail' $Task.Id $Reason
}

Add-SchedulerEvent 'scheduler_start' '' "runId=$runId main=$mainSha tasks=$TasksPath"

# Shared scheduler batch context: workers started by this scheduler validate this file and
# defer their per-worker C: guard baseline scan and batch-wide audits to the scheduler.
$executionContextVersion = 1
$executionContextPath = Join-Path $runDir 'execution-context.json'
$executionContextWritten = $false
$executionContextError = ''
try {
    $executionContextTmp = $executionContextPath + '.tmp'
    Write-JsonFile $executionContextTmp ([ordered]@{
        contextVersion = $executionContextVersion
        runId = $runId
        Repo = $repoRoot
        MainSha = $mainSha
        CreatedAt = (Get-Date).ToString('o')
        SchedulerPid = $PID
    })
    Move-Item -LiteralPath $executionContextTmp -Destination $executionContextPath -Force -ErrorAction Stop
    $executionContextWritten = $true
    Add-SchedulerEvent 'execution_context_written' '' ("path=$executionContextPath runId=$runId main=$mainSha pid=$PID")
} catch {
    $executionContextError = $_.Exception.Message
    Add-SchedulerEvent 'execution_context_write_failed' '' $executionContextError
}

# Capture the C: guard baseline once per batch (before any worker starts) instead of once per worker.
$cDriveBefore = $null
$cDriveBeforeError = ''
try {
    $cDriveBefore = Get-CDriveGuardSnapshot
    Add-SchedulerEvent 'c_drive_guard_before' '' ("status=$($cDriveBefore.Status) capturedAt=$($cDriveBefore.CapturedAt)")
} catch {
    $cDriveBeforeError = $_.Exception.Message
    Add-SchedulerEvent 'c_drive_guard_before_failed' '' $cDriveBeforeError
}

$script:powershellExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$prQueryLimit = 200
$repoSlug = ''
$remoteUrl = ((& git -C $repoRoot remote get-url origin 2>$null) -join '').Trim()
if ($remoteUrl -match 'github\.com[:/](.+?)(?:\.git)?$') { $repoSlug = $Matches[1].Trim() }
if ($RepoSlug) { $repoSlug = $RepoSlug.Trim() }
$ghPath = Resolve-GhPath $GhExecutable
$openPrQuery = Get-OpenPrQuery $repoSlug $ghPath $prQueryLimit $PrQueryTimeoutSeconds
Add-SchedulerEvent 'open_pr_query' '' ("applicable=$($openPrQuery.Applicable) status=$($openPrQuery.Status) reason=$($openPrQuery.Reason) count=$($openPrQuery.Count) truncated=$($openPrQuery.Truncated)")

$localBranches = @(& git -C $repoRoot for-each-ref refs/heads --format='%(refname:short)' 2>$null)
$worktreeMap = @{}
$wtCurrent = ''
foreach ($line in @(& git -C $repoRoot worktree list --porcelain 2>$null)) {
    if ($line -like 'worktree *') { $wtCurrent = ($line.Substring(9).Trim() -replace '/', '\') }
    elseif ($line -like 'branch *' -and $wtCurrent) {
        $worktreeMap[$wtCurrent] = $line.Substring(7).Trim() -replace '^refs/heads/', ''
        $wtCurrent = ''
    }
}

$queueText = [IO.File]::ReadAllText($TasksPath, [Text.Encoding]::UTF8)
$queueParsed = $queueText | ConvertFrom-Json
$taskInputs = @()
if ($queueParsed -is [System.Array]) { $taskInputs = @($queueParsed) }
elseif ($queueParsed.PSObject.Properties['tasks']) { $taskInputs = @($queueParsed.tasks) }
else { $taskInputs = @($queueParsed) }
if ($taskInputs.Count -eq 0) { throw 'Task queue contains no tasks' }

$tasks = New-Object System.Collections.ArrayList
$idSeen = @{}
$fileOwners = @{}
foreach ($inputTask in $taskInputs) {
    $id = [string](Get-TaskValue $inputTask @('id', 'Id') '')
    $title = [string](Get-TaskValue $inputTask @('title', 'Title', 'task', 'Task') $id)
    $prompt = [string](Get-TaskValue $inputTask @('prompt', 'Prompt') '')
    $promptFileInput = [string](Get-TaskValue $inputTask @('promptFile', 'PromptFile') '')
    if (!$prompt -and $promptFileInput -and (Test-Path -LiteralPath $promptFileInput)) { $prompt = [IO.File]::ReadAllText($promptFileInput, [Text.Encoding]::UTF8) }
    $branch = [string](Get-TaskValue $inputTask @('branch', 'Branch') ("worker/" + $id))
    $worktreeInput = [string](Get-TaskValue $inputTask @('worktree', 'Worktree') '')
    $worktree = if ($worktreeInput) { $worktreeInput } else { Join-Path $wtRoot ('parallel-' + $id) }
    $plannedFiles = @(Get-StringArray (Get-TaskValue $inputTask @('plannedFiles', 'PlannedFiles') @()) | ForEach-Object { Normalize-RepoPath $_ })
    $dependsOn = @(Get-StringArray (Get-TaskValue $inputTask @('dependsOn', 'DependsOn') @()))
    $maxAttemptsRaw = Get-TaskValue $inputTask @('maxAttempts', 'MaxAttempts') $DefaultMaxAttempts
    $taskMaxAttempts = 1
    [void][int]::TryParse([string]$maxAttemptsRaw, [ref]$taskMaxAttempts)
    if ($taskMaxAttempts -lt 1) { $taskMaxAttempts = 1 }
    if ($taskMaxAttempts -gt 20) { $taskMaxAttempts = 20 }
    $taskRetryBase = $RetryBaseDelaySeconds
    $taskRetryBaseRaw = Get-TaskValue $inputTask @('retryBaseDelaySeconds', 'RetryBaseDelaySeconds') $null
    if ($null -ne $taskRetryBaseRaw) {
        $parsedDelay = 0.0
        if ([double]::TryParse([string]$taskRetryBaseRaw, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$parsedDelay) -and $parsedDelay -ge 0) { $taskRetryBase = $parsedDelay }
    }
    $task = [pscustomobject][ordered]@{
        Id = $id
        Title = $title
        Prompt = $prompt
        Branch = $branch
        Worktree = $worktree
        BaseSha = [string](Get-TaskValue $inputTask @('baseSha', 'BaseSha') $mainSha)
        PlannedFiles = $plannedFiles
        DependsOn = $dependsOn
        BuildCommand = [string](Get-TaskValue $inputTask @('buildCommand', 'BuildCommand') '')
        TestCommand = [string](Get-TaskValue $inputTask @('testCommand', 'TestCommand') '')
        CiWaitCommand = [string](Get-TaskValue $inputTask @('ciWaitCommand', 'CiWaitCommand') '')
        AllowDirty = [bool](Get-TaskValue $inputTask @('allowDirty', 'AllowDirty') $false)
        ReuseExistingWorktree = [bool](Get-TaskValue $inputTask @('reuseExistingWorktree', 'ReuseExistingWorktree') $false)
        ResumeVerificationOnly = [bool](Get-TaskValue $inputTask @('resumeVerificationOnly', 'ResumeVerificationOnly') $false)
        ResumeCommitSha = ([string](Get-TaskValue $inputTask @('resumeCommitSha', 'ResumeCommitSha') '')).Trim().ToLowerInvariant()
        ResumedVerification = $false
        AllowExistingOpenPr = [bool](Get-TaskValue $inputTask @('allowExistingOpenPr', 'AllowExistingOpenPr') $false)
        MaxAttempts = $taskMaxAttempts
        RetryBaseDelaySeconds = $taskRetryBase
        ValidationError = ''
        Status = 'Pending'
        Attempts = 0
        Retries = @()
        CommitSha = $null
        ChangedFiles = @()
        ProductionFiles = @()
        DirtyFiles = @()
        WorkerExitCode = $null
        ManifestStatus = $null
        BuildExitCode = $null
        TestExitCode = $null
        CiExitCode = $null
        BuildCacheHit = $false
        TestCacheHit = $false
        CiCacheHit = $false
        BuildVerifiedSha = $null
        TestVerifiedSha = $null
        CiVerifiedSha = $null
        AttemptStartHead = $null
        CiAttempts = 0
        FailureClass = ''
        RepairNode = ''
        LastRepairContext = $null
        RepairRecords = @()
        Error = ''
        BaseHead = $null
        WorktreeReady = $false
        CurrentJobId = $null
        WorkerLog = $null
        WorkerErrLog = $null
        RunState = $null
        VerifyState = $null
        NextRetryAt = $null
        StartedAt = $null
        EndedAt = $null
        WorkerPid = $null
        WorkerEndedAt = $null
        ClaudePid = $null
        CurrentAttempt = $null
        AttemptHistory = @()
        TrackedDescendants = @{}
        WorkerCreationTicks = ''
        MemoryState = $null
        MemoryRecord = $null
    }
    $null = $tasks.Add($task)
}

$taskById = @{}
foreach ($task in $tasks) {
    if ($task.Id -and !$taskById.ContainsKey($task.Id)) { $taskById[$task.Id] = $task }
}
$script:taskById = $taskById

foreach ($task in $tasks) {
    if (!$task.Id -or $task.Id -notmatch '^[A-Za-z0-9._-]+$') {
        $task.ValidationError = 'invalid_task_id'
        Fail-Task $task $task.ValidationError
        continue
    }
    if ($idSeen.ContainsKey($task.Id)) {
        $task.ValidationError = 'duplicate_task_id'
        Fail-Task $task $task.ValidationError
        continue
    }
    $idSeen[$task.Id] = $true
    if (!$task.ResumeVerificationOnly -and !$task.Prompt.Trim()) {
        $task.ValidationError = 'missing_prompt'
        Fail-Task $task $task.ValidationError
        continue
    }
    if ($task.ResumeVerificationOnly) {
        if (!$task.ReuseExistingWorktree) {
            $task.ValidationError = 'resume_verification_requires_reuseExistingWorktree'
            Fail-Task $task $task.ValidationError
            continue
        }
        if ($task.ResumeCommitSha -notmatch '^[0-9a-f]{40}$') {
            $task.ValidationError = 'resume_verification_invalid_commit_sha'
            Fail-Task $task $task.ValidationError
            continue
        }
        if (!$task.BuildCommand -and !$task.TestCommand -and !$task.CiWaitCommand) {
            $task.ValidationError = 'resume_verification_requires_command'
            Fail-Task $task $task.ValidationError
            continue
        }
    }
    $fullWt = ''
    try { $fullWt = [IO.Path]::GetFullPath($task.Worktree).TrimEnd('\') } catch { }
    if (!$fullWt -or !$fullWt.StartsWith($wtRoot + '\', [StringComparison]::OrdinalIgnoreCase)) {
        $task.ValidationError = 'worktree_outside_worktree_root'
        Fail-Task $task $task.ValidationError
        continue
    }
    $task.Worktree = $fullWt
    if ($task.Branch -notmatch '^[A-Za-z0-9._/-]+$' -or $task.Branch.EndsWith('/') -or $task.Branch.Contains('..') -or $task.Branch.StartsWith('-')) {
        $task.ValidationError = 'invalid_branch_name'
        Fail-Task $task $task.ValidationError
    }
}
$validTasks = @($tasks | Where-Object { !$_.ValidationError })
foreach ($task in $validTasks) {
    foreach ($dep in $task.DependsOn) {
        if (!$idSeen.ContainsKey($dep) -or $dep -eq $task.Id) {
            $task.ValidationError = "invalid_dependency:$dep"
            Fail-Task $task $task.ValidationError
            break
        }
    }
    foreach ($file in $task.PlannedFiles) {
        if (!$fileOwners.ContainsKey($file)) { $fileOwners[$file] = New-Object System.Collections.ArrayList }
        $null = $fileOwners[$file].Add($task.Id)
    }
}
foreach ($file in $fileOwners.Keys) {
    $owners = @($fileOwners[$file] | Select-Object -Unique)
    if ($owners.Count -gt 1) {
        foreach ($ownerId in $owners) {
            $ownerTask = $tasks | Where-Object { $_.Id -eq $ownerId } | Select-Object -First 1
            if ($ownerTask -and !$ownerTask.ValidationError) {
                $ownerTask.ValidationError = "file_ownership_conflict:$file ($($owners -join ','))"
                Fail-Task $ownerTask $ownerTask.ValidationError
            }
        }
    }
}
$branchOwners = @{}
$worktreeOwners = @{}
foreach ($task in @($tasks | Where-Object { !$_.ValidationError })) {
    if (!$branchOwners.ContainsKey($task.Branch)) { $branchOwners[$task.Branch] = New-Object System.Collections.ArrayList }
    $null = $branchOwners[$task.Branch].Add($task.Id)
    if (!$worktreeOwners.ContainsKey($task.Worktree)) { $worktreeOwners[$task.Worktree] = New-Object System.Collections.ArrayList }
    $null = $worktreeOwners[$task.Worktree].Add($task.Id)
}
foreach ($branchKey in @($branchOwners.Keys)) {
    $owners = @($branchOwners[$branchKey] | Select-Object -Unique)
    if ($owners.Count -gt 1) {
        foreach ($ownerId in $owners) {
            $ownerTask = $tasks | Where-Object { $_.Id -eq $ownerId } | Select-Object -First 1
            if ($ownerTask -and !$ownerTask.ValidationError) {
                $ownerTask.ValidationError = "duplicate_task_branch:$branchKey ($($owners -join ','))"
                Fail-Task $ownerTask $ownerTask.ValidationError
            }
        }
    }
}
foreach ($worktreeKey in @($worktreeOwners.Keys)) {
    $owners = @($worktreeOwners[$worktreeKey] | Select-Object -Unique)
    if ($owners.Count -gt 1) {
        foreach ($ownerId in $owners) {
            $ownerTask = $tasks | Where-Object { $_.Id -eq $ownerId } | Select-Object -First 1
            if ($ownerTask -and !$ownerTask.ValidationError) {
                $ownerTask.ValidationError = "duplicate_task_worktree:$worktreeKey ($($owners -join ','))"
                Fail-Task $ownerTask $ownerTask.ValidationError
            }
        }
    }
}
foreach ($task in @($tasks | Where-Object { !$_.ValidationError })) {
    if (!$task.ReuseExistingWorktree) {
        if ($localBranches -contains $task.Branch) {
            $task.ValidationError = "local_branch_exists:$($task.Branch)"
            Fail-Task $task $task.ValidationError
            continue
        }
        if ($worktreeMap.ContainsKey($task.Worktree)) {
            $task.ValidationError = "worktree_already_registered:$($task.Worktree)"
            Fail-Task $task $task.ValidationError
            continue
        }
        if (Test-Path -LiteralPath $task.Worktree) {
            $task.ValidationError = "worktree_path_exists:$($task.Worktree)"
            Fail-Task $task $task.ValidationError
            continue
        }
    }
}
foreach ($task in @($tasks)) {
    if ($task.ValidationError -and $task.Status -eq 'Pending') { Fail-Task $task $task.ValidationError }
    if ($openPrQuery.Status -eq 'ok' -and $openPrQuery.Branches.ContainsKey($task.Branch) -and !$task.AllowExistingOpenPr -and !$task.ValidationError -and $task.Status -eq 'Pending') {
        $task.ValidationError = "branch_has_open_pr:$($task.Branch)"
        Fail-Task $task $task.ValidationError
    }
}
if ($openPrQuery.Applicable -and $openPrQuery.Status -ne 'ok') {
    if ($AllowUnknownOpenPr) {
        Add-SchedulerEvent 'open_pr_query_override' '' ("status=$($openPrQuery.Status) reason=$($openPrQuery.Reason) override=AllowUnknownOpenPr")
    } else {
        $blockReason = "open_pr_query_unknown:$($openPrQuery.Reason)"
        foreach ($task in @($tasks)) {
            if ($task.Status -eq 'Pending') {
                if (!$task.ValidationError) { $task.ValidationError = $blockReason }
                Fail-Task $task $blockReason
            }
        }
        Add-SchedulerEvent 'open_pr_block' '' ("status=$($openPrQuery.Status) reason=$($openPrQuery.Reason) blocked=" + @($tasks | Where-Object { ([string]$_.Error) -like 'open_pr_query_unknown:*' }).Count)
    }
}
$graphTasks = @($tasks | Where-Object { $_.Status -eq 'Pending' })
$graphTaskIds = @{}
foreach ($graphTask in $graphTasks) { $graphTaskIds[$graphTask.Id] = $true }
$graphIndegree = @{}
$graphDependents = @{}
$graphEdgeCount = 0
foreach ($graphTask in $graphTasks) {
    $graphIndegree[$graphTask.Id] = 0
    $graphDependents[$graphTask.Id] = New-Object System.Collections.ArrayList
}
foreach ($graphTask in $graphTasks) {
    foreach ($depId in $graphTask.DependsOn) {
        if ($graphTaskIds.ContainsKey([string]$depId)) {
            $graphIndegree[$graphTask.Id] += 1
            $graphEdgeCount += 1
            $null = $graphDependents[[string]$depId].Add($graphTask.Id)
        }
    }
}
$graphQueue = New-Object System.Collections.Generic.Queue[string]
foreach ($graphTask in $graphTasks) {
    if ($graphIndegree[$graphTask.Id] -eq 0) { $graphQueue.Enqueue([string]$graphTask.Id) }
}
$topologicalOrder = New-Object System.Collections.ArrayList
while ($graphQueue.Count -gt 0) {
    $currentId = $graphQueue.Dequeue()
    [void]$topologicalOrder.Add($currentId)
    foreach ($childId in @($graphDependents[$currentId])) {
        $graphIndegree[$childId] -= 1
        if ($graphIndegree[$childId] -eq 0) { $graphQueue.Enqueue([string]$childId) }
    }
}
$cycleNodes = @()
$remainingCycleCandidates = @($graphTasks | Where-Object { $graphIndegree[$_.Id] -gt 0 } | ForEach-Object { [string]$_.Id })
if ($remainingCycleCandidates.Count -gt 0) {
    $remainingSet = @{}
    foreach ($remainingId in $remainingCycleCandidates) { $remainingSet[$remainingId] = $true }
    $cycleSet = @{}
    foreach ($candidateId in $remainingCycleCandidates) {
        $stack = New-Object System.Collections.Generic.Stack[string]
        foreach ($depId in $taskById[$candidateId].DependsOn) {
            if ($remainingSet.ContainsKey([string]$depId)) { $stack.Push([string]$depId) }
        }
        $visited = @{}
        while ($stack.Count -gt 0) {
            $currentId = $stack.Pop()
            if ($currentId -eq $candidateId) { $cycleSet[$candidateId] = $true; break }
            if ($visited.ContainsKey($currentId)) { continue }
            $visited[$currentId] = $true
            foreach ($nextDepId in $taskById[$currentId].DependsOn) {
                if ($remainingSet.ContainsKey([string]$nextDepId)) { $stack.Push([string]$nextDepId) }
            }
        }
    }
    $cycleNodes = @($cycleSet.Keys | Sort-Object)
    if ($cycleNodes.Count -eq 0) { $cycleNodes = @($remainingCycleCandidates | Sort-Object) }
}
if ($cycleNodes.Count -gt 0) {
    $cycleMessage = 'dependency_cycle:' + (@($cycleNodes | Sort-Object) -join ',')
    foreach ($cycleId in $cycleNodes) {
        $cycleTask = $taskById[$cycleId]
        if ($cycleTask -and $cycleTask.Status -eq 'Pending') {
            $cycleTask.ValidationError = $cycleMessage
            Fail-Task $cycleTask $cycleMessage
        }
    }
    Add-SchedulerEvent 'dependency_cycle_rejected' '' ("tasks=" + (@($cycleNodes | Sort-Object) -join ','))
}
$dependencyGraph = [ordered]@{
    Policy = $(if ($MaxConcurrency -eq 0) { 'dependency_graph' } else { 'capped' })
    Semantics = 'depends_on_is_scheduling_wait_only;no_upstream_commit_inheritance'
    NodeCount = @($graphTasks).Count
    EdgeCount = $graphEdgeCount
    TopologicalOrder = @($topologicalOrder)
    CycleNodes = @($cycleNodes | Sort-Object)
}
Add-SchedulerEvent 'queue_loaded' '' ("tasks=" + $tasks.Count + " valid=" + @($tasks | Where-Object { $_.Status -eq 'Pending' }).Count + " graphNodes=" + $dependencyGraph.NodeCount + " graphEdges=" + $dependencyGraph.EdgeCount + " cycleNodes=" + @($dependencyGraph.CycleNodes).Count + " policy=" + $dependencyGraph.Policy)

$deadline = (Get-Date).AddSeconds($TotalTimeoutSeconds)
# Reservation marker: protects every scheduled worktree/branch from concurrent finish-task recycling
# even before the worker's own job manifest exists.
$reservationPath = Join-Path $runDir 'reservation.json'
$reservationTasks = @($tasks | Where-Object { $_.Worktree -and $_.Branch } | ForEach-Object {
    [ordered]@{ TaskId = $_.Id; Worktree = $_.Worktree; Branch = $_.Branch }
})
try {
    $reservationTmp = $reservationPath + '.tmp'
    Write-JsonFile $reservationTmp ([ordered]@{
        RunId = $runId
        CreatedAt = (Get-Date).ToString('o')
        OwnerPid = $PID
        Tasks = $reservationTasks
    })
    Move-Item -LiteralPath $reservationTmp -Destination $reservationPath -Force -ErrorAction Stop
    Add-SchedulerEvent 'reservation_written' '' ("path=$reservationPath tasks=$($reservationTasks.Count)")
} catch {
    $reservationPath = $null
    Add-SchedulerEvent 'reservation_write_failed' '' $_.Exception.Message
}

function Start-WorkerAttempt([object]$Task) {
    if ((Get-Date) -gt $deadline) { Fail-Task $Task 'total_timeout'; return }
    $isRetry = ($Task.Attempts -gt 0)
    if (!$Task.WorktreeReady) {
        if ($Task.ReuseExistingWorktree) {
            if (!(Test-Path -LiteralPath $Task.Worktree) -or !(Test-Path -LiteralPath $Task.Worktree -PathType Container)) {
                Fail-Task $Task 'reuse_worktree_missing'; return
            }
            $curBranch = ((& git -C $Task.Worktree branch --show-current 2>$null) -join '').Trim()
            if ($curBranch -ne $Task.Branch) { Fail-Task $Task "reuse_worktree_branch_mismatch:$curBranch"; return }
            $dirtyCheck = @(& git -C $Task.Worktree status --porcelain 2>$null)
            if ($dirtyCheck.Count -gt 0 -and !$Task.AllowDirty) { Fail-Task $Task 'reuse_worktree_dirty'; return }
            $baseHead = ((& git -C $Task.Worktree rev-parse HEAD 2>$null) -join '').Trim()
            if (!$baseHead) { Fail-Task $Task 'reuse_worktree_no_head'; return }
            $Task.BaseHead = $baseHead
            $Task.WorktreeReady = $true
        } else {
            if ($localBranches -contains $Task.Branch) { Fail-Task $Task "local_branch_exists:$($Task.Branch)"; return }
            if ($worktreeMap.ContainsKey($Task.Worktree)) { Fail-Task $Task "worktree_already_registered:$($Task.Worktree)"; return }
            if (Test-Path -LiteralPath $Task.Worktree) { Fail-Task $Task "worktree_path_exists:$($Task.Worktree)"; return }
            $exists = @(& git -C $repoRoot cat-file -e ($Task.BaseSha + '^{commit}') 2>$null)
            if ($LASTEXITCODE -ne 0) { Fail-Task $Task "base_sha_invalid:$($Task.BaseSha)"; return }
            # Hold a cross-process lock while git registers and checks out the new worktree, so a
            # concurrent start-task scan never observes a half-checked-out worktree as dirty.
            $initLock = Enter-ExecutionFileLock $worktreeInitLockPath 120
            if ($null -eq $initLock) { Fail-Task $Task 'worktree_init_lock_timeout'; return }
            $addOut = @()
            $addExit = 1
            try {
                $addOut = @(& git -C $repoRoot worktree add -b $Task.Branch $Task.Worktree $Task.BaseSha 2>&1)
                $addExit = $LASTEXITCODE
            } finally {
                try { $initLock.Dispose() } catch { }
            }
            if ($addExit -ne 0 -or !(Test-Path -LiteralPath $Task.Worktree)) {
                Fail-Task $Task ("worktree_create_failed:" + (($addOut | ForEach-Object { [string]$_ }) -join ' ')); return
            }
            $baseHead = ((& git -C $Task.Worktree rev-parse HEAD 2>$null) -join '').Trim()
            if (!$baseHead) { Fail-Task $Task 'worktree_no_head'; return }
            $Task.BaseHead = $baseHead
            $Task.WorktreeReady = $true
            $worktreeMap[$Task.Worktree] = $Task.Branch
            $localBranches += $Task.Branch
        }
    }
    if ($isRetry) {
        $rawRetryDirty = @(& git -C $Task.Worktree status --porcelain 2>$null)
        if ($LASTEXITCODE -ne 0) { Fail-Task $Task 'retry_worktree_status_failed'; return }
        $retryDirty = @($rawRetryDirty | Where-Object { [string]$_ })
        if ($retryDirty.Count -gt 0 -and !$Task.AllowDirty) {
            Fail-Task $Task ('retry_worktree_dirty:' + (($retryDirty | Select-Object -First 5) -join '; '))
            return
        }
    }
    $Task.Attempts += 1
    $Task.AttemptStartHead = ((& git -C $Task.Worktree rev-parse --verify HEAD 2>$null) -join '').Trim()
    if (!$Task.AttemptStartHead) { Fail-Task $Task 'attempt_head_unresolved'; return }
    $safeId = ($Task.Id -replace '[^A-Za-z0-9._-]', '_')
    if ($safeId.Length -gt 48) { $safeId = $safeId.Substring(0, 48) }
    $jobId = "pd-$safeId-$runShort-a$($Task.Attempts)"
    if ($jobId.Length -gt 100) { $jobId = $jobId.Substring(0, 100) }
    $promptFile = Join-Path $promptDir ("task-$safeId-attempt-$($Task.Attempts).md")
    $metaFile = $promptFile + '.json'
    $repairBlockText = ''
    if ($isRetry -and $null -ne $Task.LastRepairContext) {
        $repairBlockText = @(
            '',
            '',
            'Repair context (failure classified; return to the repair node without rerunning unrelated completed stages):',
            ('FailureClass: ' + [string]$Task.LastRepairContext.FailureClass),
            ('RepairNode: ' + [string]$Task.LastRepairContext.RepairNode),
            ('FailedStage: ' + [string]$Task.LastRepairContext.Stage),
            ('ExitCode: ' + [string]$Task.LastRepairContext.ExitCode),
            ('Log: ' + [string]$Task.LastRepairContext.LogPath),
            ('Existing commit: ' + [string]$Task.CommitSha),
            'Make the minimal fix in the assigned worktree, create a new production-code commit, and report verification.'
        ) -join "`r`n"
    }
    $promptText = @(
        "Worker task: $($Task.Title)",
        "TaskId: $($Task.Id)",
        "Worktree: $($Task.Worktree)",
        "Branch: $($Task.Branch)",
        "PlannedFiles: $($Task.PlannedFiles -join ', ')",
        '',
        'Hard constraints:',
        '- Work only inside the assigned worktree; do not modify files outside PlannedFiles without reporting.',
        '- Do not run git reset --hard, git clean, git branch -D, force push, or merge main.',
        '- Modify production implementation code and create a commit on the task branch.',
        '- Run the task tests and report results.',
        '',
        'Task instructions:',
        $Task.Prompt
    ) -join "`r`n"
    $promptText += $repairBlockText
    [IO.File]::WriteAllText($promptFile, $promptText, (New-Object System.Text.UTF8Encoding($false)))
    Write-JsonFile $metaFile ([ordered]@{
        TaskId = $Task.Id
        Title = $Task.Title
        Attempt = $Task.Attempts
        MaxAttempts = $Task.MaxAttempts
        RunId = $runId
        Worktree = $Task.Worktree
        Branch = $Task.Branch
        PlannedFiles = @($Task.PlannedFiles)
        PromptFile = $promptFile
    })
    $launcherPath = Join-Path $promptDir ("launch-$safeId-a$($Task.Attempts).ps1")
    $allowDirtyNow = [bool]$Task.AllowDirty
    $plannedLiteral = @($Task.PlannedFiles | ForEach-Object { ConvertTo-PsSingleQuoted $_ }) -join ', '
    # Process-scoped env vars for the scheduler-started start-task child only (never user/global env).
    $contextEnvLines = @()
    if ($executionContextWritten) {
        $contextEnvLines = @(
            ('$env:FUND_BOLL_LEDGER_PARALLEL_CONTEXT = ' + (ConvertTo-PsSingleQuoted $executionContextPath)),
            ('$env:FUND_BOLL_LEDGER_PARALLEL_RUN_ID = ' + (ConvertTo-PsSingleQuoted $runId))
        )
    }
    $launcherHead = @(
        ('$startTask = ' + (ConvertTo-PsSingleQuoted $startTaskPath)),
        '$argMap = @{',
        ('  Task = ' + (ConvertTo-PsSingleQuoted ("Parallel:" + $Task.Id))),
        ('  ExpectedMainSha = ' + (ConvertTo-PsSingleQuoted $mainSha)),
        ('  Repo = ' + (ConvertTo-PsSingleQuoted $repoRoot)),
        ('  WorktreeRoot = ' + (ConvertTo-PsSingleQuoted $wtRoot)),
        ('  DataRoot = ' + (ConvertTo-PsSingleQuoted $dataRoot)),
        ('  JobId = ' + (ConvertTo-PsSingleQuoted $jobId)),
        ('  PlannedFiles = @(' + $plannedLiteral + ')'),
        '  InteractiveClaude = $true',
        ('  ClaudePromptFile = ' + (ConvertTo-PsSingleQuoted $promptFile)),
        ('  AllowDirty = $' + $allowDirtyNow.ToString().ToLowerInvariant()),
        '  PreserveWorktreeOnFinish = $true',
        '}',
        $(if ($ClaudeExecutable) { ('  $argMap.ClaudeCommand = ' + (ConvertTo-PsSingleQuoted $ClaudeExecutable)) } else { '# default claude command' })
    )
    $launcherTail = @(
        '& $startTask @argMap',
        '$code = if ($null -eq $LASTEXITCODE) { 0 } else { [int]$LASTEXITCODE }',
        'exit $code'
    )
    $launcherLines = @($launcherHead) + @($contextEnvLines) + @($launcherTail)
    [IO.File]::WriteAllText($launcherPath, ($launcherLines -join "`r`n") + "`r`n", (New-Object System.Text.UTF8Encoding($false)))
    $workerLog = Join-Path $logDir ("worker-$safeId-a$($Task.Attempts).out.log")
    $workerErrLog = Join-Path $logDir ("worker-$safeId-a$($Task.Attempts).err.log")
    $argString = '-NoProfile -ExecutionPolicy Bypass -File "' + $launcherPath + '"'
    $Task.CurrentJobId = $jobId
    $Task.WorkerLog = $workerLog
    $Task.WorkerErrLog = $workerErrLog
    $attemptStartedAt = (Get-Date).ToString('o')
    $Task.StartedAt = $attemptStartedAt
    $Task.WorkerPid = $null
    $Task.ClaudePid = $null
    $Task.TrackedDescendants = @{}
    try {
        $capture = Get-ProcessCapture $script:powershellExe $argString $Task.Worktree
    } catch {
        Fail-Task $Task ("worker_launch_failed:" + $_.Exception.Message); return
    }
    $workerPid = $null
    try { $workerPid = [int]$capture.Process.Id } catch { $workerPid = $null }
    $workerCreationTicks = ''
    try {
        if ($null -ne $capture.Process -and $null -ne $capture.Process.StartTime) {
            $workerCreationTicks = $capture.Process.StartTime.ToUniversalTime().Ticks.ToString()
        }
    } catch { $workerCreationTicks = '' }
    $Task.WorkerCreationTicks = $workerCreationTicks
    $Task.MemoryState = New-WorkerMemoryState ([int]$workerPid) $workerCreationTicks
    $Task.MemoryRecord = $null
    $attemptRecord = [pscustomobject][ordered]@{
        Attempt = $Task.Attempts
        Pid = $workerPid
        StartedAt = $attemptStartedAt
        EndedAt = $null
        ExitCode = $null
        ManifestStatus = $null
        ClaudePid = $null
        CommitSha = $null
        ChangedFiles = 0
        DirtyFiles = 0
        Outcome = 'running'
        Error = ''
        OrphanedPids = @()
        OrphanedPidsRemaining = @()
    }
    $Task.CurrentAttempt = $attemptRecord
    $Task.AttemptHistory = @($Task.AttemptHistory) + @($attemptRecord)
    $Task.WorkerPid = $workerPid
    $Task.RunState = $capture
    $Task.Status = 'Running'
    $Task.Error = ''
    $Task.NextRetryAt = $null
    Add-SchedulerEvent 'worker_start' $Task.Id ("attempt=$($Task.Attempts) jobId=$jobId pid=$workerPid worktree=$($Task.Worktree)")
}

function Start-Verification([object]$Task, [string]$Kind, [string]$CommandText) {
    $scriptPath = Join-Path $logDir ("verify-" + ($Task.Id -replace '[^A-Za-z0-9._-]', '_') + "-" + $Kind + "-a$($Task.Attempts).ps1")
    [IO.File]::WriteAllText($scriptPath, $CommandText + "`r`n", (New-Object System.Text.UTF8Encoding($false)))
    $outPath = Join-Path $logDir ("verify-" + ($Task.Id -replace '[^A-Za-z0-9._-]', '_') + "-" + $Kind + "-a$($Task.Attempts).out.log")
    $errPath = Join-Path $logDir ("verify-" + ($Task.Id -replace '[^A-Za-z0-9._-]', '_') + "-" + $Kind + "-a$($Task.Attempts).err.log")
    $argString = '-NoProfile -ExecutionPolicy Bypass -File "' + $scriptPath + '"'
    $capture = Get-ProcessCapture $script:powershellExe $argString $Task.Worktree
    $Task.VerifyState = [pscustomobject]@{
        Kind = $Kind
        Script = $scriptPath
        OutPath = $outPath
        ErrPath = $errPath
        Capture = $capture
    }
    $Task.Status = 'Verifying'
    if ($Task.CurrentAttempt) { $Task.CurrentAttempt.Outcome = 'verifying' }
    if ($Kind -eq 'ciwait') { $Task.CiAttempts += 1 }
    Add-SchedulerEvent 'verify_start' $Task.Id ("kind=$Kind attempt=$($Task.Attempts)")
}

function Get-RetryDelaySeconds([object]$Task, [int]$CompletedAttempts) {
    $delay = $Task.RetryBaseDelaySeconds * [Math]::Pow(2, [Math]::Max(0, $CompletedAttempts - 1))
    if ($delay -gt $RetryMaxDelaySeconds) { $delay = $RetryMaxDelaySeconds }
    if ($delay -lt 0) { $delay = 0 }
    return $delay
}

function Finish-TaskPass([object]$Task) {
    if ($Task.Status -in @('Pass', 'Fail')) { return }
    $Task.Status = 'Pass'
    $Task.RepairNode = ''
    $Task.FailureClass = ''
    $Task.EndedAt = (Get-Date).ToString('o')
    if ($Task.CurrentAttempt -and $Task.CurrentAttempt.Outcome -in @('running', 'worker_ok', 'verifying', 'repair')) {
        $Task.CurrentAttempt.Outcome = 'pass'
    }
    Add-SchedulerEvent 'task_pass' $Task.Id ("commit=$($Task.CommitSha) changed=$($Task.ChangedFiles.Count)")
}

function Handle-VerificationFailure([object]$Task, [string]$Kind, [int]$ExitCode, [string]$LogPath) {
    if ($Kind -eq 'ciwait') {
        $Task.CiExitCode = $ExitCode
        $Task.FailureClass = 'ci_wait_failed'
        $Task.RepairNode = 'ci'
        if ($Task.CiAttempts -lt $Task.MaxAttempts) {
            $delay = Get-RetryDelaySeconds $Task $Task.CiAttempts
            $nextRetryAt = (Get-Date).AddSeconds($delay)
            $repairRecord = [ordered]@{
                Attempt = $Task.Attempts
                Node = 'ci'
                Stage = 'ciwait'
                ExitCode = $ExitCode
                DelaySeconds = $delay
                Reason = 'ci_wait_failed'
                NextRetryAt = $nextRetryAt.ToString('o')
                Log = $LogPath
            }
            $Task.RepairRecords += [pscustomobject]$repairRecord
            $Task.LastRepairContext = [pscustomobject]@{ FailureClass = 'ci_wait_failed'; RepairNode = 'ci'; Stage = 'ciwait'; ExitCode = $ExitCode; LogPath = $LogPath }
            $Task.NextRetryAt = $nextRetryAt
            $Task.Status = 'Retrying'
            if ($Task.CurrentAttempt) { $Task.CurrentAttempt.Outcome = 'repair'; $Task.CurrentAttempt.Error = "repair_scheduled:ci_wait_failed:exit=$ExitCode" }
            Add-SchedulerEvent 'repair_scheduled' $Task.Id ("node=ci stage=ciwait ciAttempt=$($Task.CiAttempts) delay=$delay exit=$ExitCode")
            return
        }
        Fail-Task $Task "ci_wait_failed:exit=$ExitCode"
        return
    }
    $failureClass = if ($Kind -eq 'build') { 'build_failed' } else { 'test_failed' }
    if ($Kind -eq 'build') { $Task.BuildExitCode = $ExitCode } else { $Task.TestExitCode = $ExitCode }
    $Task.FailureClass = $failureClass
    $Task.RepairNode = 'worker'
    if ($Task.ResumeVerificationOnly) {
        Fail-Task $Task "${failureClass}:exit=$ExitCode"
        return
    }
    if ($Task.Attempts -lt $Task.MaxAttempts) {
        $delay = Get-RetryDelaySeconds $Task $Task.Attempts
        $nextRetryAt = (Get-Date).AddSeconds($delay)
        $repairRecord = [ordered]@{
            Attempt = $Task.Attempts
            Node = 'worker'
            Stage = $Kind
            ExitCode = $ExitCode
            DelaySeconds = $delay
            Reason = $failureClass
            NextRetryAt = $nextRetryAt.ToString('o')
            Log = $LogPath
        }
        $Task.RepairRecords += [pscustomobject]$repairRecord
        $Task.LastRepairContext = [pscustomobject]@{ FailureClass = $failureClass; RepairNode = 'worker'; Stage = $Kind; ExitCode = $ExitCode; LogPath = $LogPath }
        $Task.NextRetryAt = $nextRetryAt
        $Task.Status = 'Retrying'
        if ($Task.CurrentAttempt) { $Task.CurrentAttempt.Outcome = 'repair'; $Task.CurrentAttempt.Error = "repair_scheduled:${failureClass}:exit=$ExitCode" }
        Add-SchedulerEvent 'repair_scheduled' $Task.Id ("node=worker stage=$Kind attempt=$($Task.Attempts) delay=$delay exit=$ExitCode")
        return
    }
    Fail-Task $Task "${failureClass}:exit=$ExitCode"
}

function Advance-VerificationStage([object]$Task) {
    if ($Task.Status -in @('Pass', 'Fail')) { return }
    $commitSha = [string]$Task.CommitSha
    if ($Task.BuildCommand -and $Task.BuildVerifiedSha -ne $commitSha) {
        $lookup = Get-VerificationCacheLookup $Task 'build' $Task.BuildCommand
        if ($lookup.Hit) {
            $Task.BuildExitCode = 0
            $Task.BuildCacheHit = $true
            $Task.BuildVerifiedSha = $commitSha
            Add-SchedulerEvent 'verify_cache_hit' $Task.Id ("kind=build commit=$commitSha key=$($lookup.Key)")
            Advance-VerificationStage $Task
            return
        }
        Start-Verification $Task 'build' $Task.BuildCommand
        return
    }
    if ($Task.TestCommand -and $Task.TestVerifiedSha -ne $commitSha) {
        $lookup = Get-VerificationCacheLookup $Task 'test' $Task.TestCommand
        if ($lookup.Hit) {
            $Task.TestExitCode = 0
            $Task.TestCacheHit = $true
            $Task.TestVerifiedSha = $commitSha
            Add-SchedulerEvent 'verify_cache_hit' $Task.Id ("kind=test commit=$commitSha key=$($lookup.Key)")
            Advance-VerificationStage $Task
            return
        }
        Start-Verification $Task 'test' $Task.TestCommand
        return
    }
    if ($Task.CiWaitCommand -and $Task.CiVerifiedSha -ne $commitSha) {
        $lookup = Get-VerificationCacheLookup $Task 'ciwait' $Task.CiWaitCommand
        if ($lookup.Hit) {
            $Task.CiExitCode = 0
            $Task.CiCacheHit = $true
            $Task.CiVerifiedSha = $commitSha
            Add-SchedulerEvent 'verify_cache_hit' $Task.Id ("kind=ciwait commit=$commitSha key=$($lookup.Key)")
            Finish-TaskPass $Task
            return
        }
        Start-Verification $Task 'ciwait' $Task.CiWaitCommand
        return
    }
    Finish-TaskPass $Task
}

function Complete-WorkerAttempt([object]$Task) {
    $capture = $Task.RunState
    if ($null -eq $capture -or $null -eq $capture.Process) { return }
    $result = $null
    $exited = $false
    try {
        if (!$capture.Process.HasExited) { return }
        $capture.Process.WaitForExit()
        $exited = $true
    } catch {
        $exited = $true
    }
    if (!$exited) { return }
    $workerPid = $Task.WorkerPid
    $manifestPath = Join-Path $dataRoot ('jobs\' + $Task.CurrentJobId + '\manifest.json')
    $manifestStatus = $null
    $claudePid = $null
    if (Test-Path -LiteralPath $manifestPath) {
        try {
            $manifest = [IO.File]::ReadAllText($manifestPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
            $manifestStatus = [string]$manifest.Status
            if ($manifest.PSObject.Properties['ClaudePid'] -and $null -ne $manifest.ClaudePid) { $claudePid = [int]$manifest.ClaudePid }
        } catch { }
    }
    $Task.ManifestStatus = $manifestStatus
    $Task.ClaudePid = $claudePid
    # Capture one last lightweight frame for lingering tracked descendants, before reaping them.
    # Uses Get-Process only (no slow WMI snapshot) so worker completion stays responsive.
    try {
        if ($null -ne $Task.MemoryState) {
            $finalSnapshot = @()
            foreach ($trackedKey in @($Task.TrackedDescendants.Keys)) {
                $trackedPid = 0
                if (![int]::TryParse([string]$trackedKey, [ref]$trackedPid) -or $trackedPid -le 0) { continue }
                $gp = $null
                try { $gp = Get-Process -Id $trackedPid -ErrorAction Stop } catch { $gp = $null }
                if ($null -eq $gp) { continue }
                $liveTicks = ''
                [long]$working = 0
                [long]$peak = 0
                try { $liveTicks = $gp.StartTime.ToUniversalTime().Ticks.ToString() } catch { $liveTicks = '' }
                try { $working = [long]$gp.WorkingSet64 } catch { $working = 0 }
                try { $peak = [long]$gp.PeakWorkingSet64 } catch { $peak = 0 }
                $finalSnapshot += [pscustomobject]@{
                    ProcessId = $trackedPid
                    ParentProcessId = 0
                    CreationDate = $liveTicks
                    Name = [string]$gp.ProcessName
                    WorkingSetSize = $working
                    PeakWorkingSetBytes = $peak
                }
            }
            $null = Invoke-WorkerMemorySampleFrame @($Task) $finalSnapshot (Get-Date).ToString('o')
        }
    } catch {
        Add-SchedulerEvent 'memory_sample_failed' $Task.Id ("attempt=$($Task.Attempts) phase=completion reason=" + $_.Exception.Message)
    }
    # Reap descendants before draining the redirected streams: a lingering child can hold the
    # inherited stdout/stderr pipe open and would otherwise block ReadToEnd indefinitely.
    $reap = Stop-OrphanedWorkerProcesses $Task $workerPid
    $memoryRecord = $null
    try {
        $memoryRecord = Complete-WorkerMemoryObservation $Task (Get-Date).ToString('o')
    } catch {
        Add-SchedulerEvent 'memory_sample_failed' $Task.Id ("attempt=$($Task.Attempts) phase=record reason=" + $_.Exception.Message)
    }
    $Task.MemoryRecord = $memoryRecord
    try {
        $exitCode = [int]$capture.Process.ExitCode
        $stdout = ''
        $stderr = ''
        try { if ($capture.OutTask) { if ($capture.OutTask.Wait(5000)) { $stdout = [string]$capture.OutTask.Result } } } catch { }
        try { if ($capture.ErrTask) { if ($capture.ErrTask.Wait(5000)) { $stderr = [string]$capture.ErrTask.Result } } } catch { }
        try { [IO.File]::WriteAllText($Task.WorkerLog, $stdout, (New-Object System.Text.UTF8Encoding($false))) } catch { }
        try { [IO.File]::WriteAllText($Task.WorkerErrLog, $stderr, (New-Object System.Text.UTF8Encoding($false))) } catch { }
        $result = [pscustomobject]@{ ExitCode = $exitCode; StdOut = $stdout; StdErr = $stderr }
    } catch {
        $result = [pscustomobject]@{ ExitCode = 1; StdOut = ''; StdErr = $_.Exception.Message }
    }
    $Task.RunState = $null
    $Task.WorkerExitCode = $result.ExitCode
    $workerEndedAt = (Get-Date).ToString('o')
    $Task.WorkerEndedAt = $workerEndedAt
    $head = ((& git -C $Task.Worktree rev-parse --verify HEAD 2>$null) -join '').Trim()
    $changed = @()
    if ($head -and $head -ne $Task.BaseHead) {
        $changed = @(& git -C $Task.Worktree diff --name-only ($Task.BaseHead + '..HEAD') 2>$null | Where-Object { $_ } | ForEach-Object { Normalize-RepoPath ([string]$_) })
    }
    $attemptStartHead = [string]$Task.AttemptStartHead
    $attemptChanged = @()
    if ($head -and $attemptStartHead -and $head -ne $attemptStartHead) {
        $attemptChanged = @(& git -C $Task.Worktree diff --name-only ($attemptStartHead + '..HEAD') 2>$null | Where-Object { $_ } | ForEach-Object { Normalize-RepoPath ([string]$_) })
    }
    $attemptProductionFiles = @($attemptChanged | Where-Object { Test-ProductionChangedFile $_ })
    $dirtyLines = @(& git -C $Task.Worktree status --porcelain 2>$null | Where-Object { $_ } | ForEach-Object { [string]$_ })
    $productionFiles = @($changed | Where-Object { Test-ProductionChangedFile $_ })
    $Task.ChangedFiles = $changed
    $Task.ProductionFiles = $productionFiles
    $Task.DirtyFiles = $dirtyLines
    $newCommit = [bool]($head -and $head -ne $Task.BaseHead)
    $attemptNewCommit = [bool]($head -and $attemptStartHead -and $head -ne $attemptStartHead)
    if ($newCommit) { $Task.CommitSha = $head }
    $durationSeconds = $null
    $attempt = $Task.CurrentAttempt
    if ($attempt -and $attempt.StartedAt) {
        try { $durationSeconds = [Math]::Round(((Get-Date) - [datetimeoffset]::Parse([string]$attempt.StartedAt)).TotalSeconds, 3) } catch { $durationSeconds = $null }
    }
    if ($attempt) {
        $attempt.EndedAt = $workerEndedAt
        $attempt.ExitCode = $Task.WorkerExitCode
        $attempt.ManifestStatus = $manifestStatus
        $attempt.ClaudePid = $claudePid
        $attempt.CommitSha = if ($attemptNewCommit) { $head } else { $null }
        $attempt.ChangedFiles = @($attemptChanged).Count
        $attempt.DirtyFiles = @($dirtyLines).Count
        $attempt.OrphanedPids = @($reap.Killed)
        $attempt.OrphanedPidsRemaining = @($reap.Remaining)
        $attempt.Outcome = 'worker_ok'
        if ($null -ne $memoryRecord) {
            $attempt | Add-Member -NotePropertyName MemoryTreePeakBytes -NotePropertyValue ([long]$memoryRecord.TreePeakBytes) -Force
            $attempt | Add-Member -NotePropertyName MemoryProcessCount -NotePropertyValue ([int]$memoryRecord.ProcessCount) -Force
        }
    }
    Add-SchedulerEvent 'worker_exit' $Task.Id ("attempt=$($Task.Attempts) pid=$workerPid claudePid=$claudePid exit=$($Task.WorkerExitCode) manifest=$manifestStatus head=$head changed=$($changed.Count) production=$($productionFiles.Count) dirty=$($dirtyLines.Count) orphansKilled=$(@($reap.Killed).Count) orphansRemaining=$(@($reap.Remaining).Count) durationSeconds=$durationSeconds")

    $claudeFailureText = Get-ClaudeFailureText $result.StdOut $result.StdErr
    $attemptFailed = ($Task.WorkerExitCode -ne 0) -or ($manifestStatus -and $manifestStatus -notin @('finished')) -or !$attemptNewCommit -or ($attemptProductionFiles.Count -eq 0) -or ($dirtyLines.Count -gt 0)
    $retryable = ($Task.WorkerExitCode -ne 0 -or ($manifestStatus -and $manifestStatus -notin @('finished'))) -and (Test-RetryableText $claudeFailureText)
    if ($attemptFailed -and $retryable -and !$attemptNewCommit -and ($dirtyLines.Count -eq 0) -and $Task.Attempts -lt $Task.MaxAttempts) {
        $delay = Get-RetryDelaySeconds $Task $Task.Attempts
        $retryRecord = [ordered]@{
            Attempt = $Task.Attempts
            ExitCode = $Task.WorkerExitCode
            ManifestStatus = $manifestStatus
            DelaySeconds = $delay
            Reason = 'transient_api_or_worker_failure'
            NextRetryAt = (Get-Date).AddSeconds($delay).ToString('o')
        }
        $Task.Retries += [pscustomobject]$retryRecord
        $Task.FailureClass = 'transient_api'
        $Task.RepairNode = 'worker'
        $Task.LastRepairContext = [pscustomobject]@{ FailureClass = 'transient_api'; RepairNode = 'worker'; Stage = 'worker'; ExitCode = $Task.WorkerExitCode; LogPath = $Task.WorkerLog }
        $Task.NextRetryAt = (Get-Date).AddSeconds($delay)
        if ($attempt) {
            $attempt.Outcome = 'retry'
            $attempt.Error = "transient_api_or_worker_failure:exit=$($Task.WorkerExitCode)"
        }
        $Task.Status = 'Retrying'
        Add-SchedulerEvent 'retry_scheduled' $Task.Id ("after_attempt=$($Task.Attempts) delay=$delay exit=$($Task.WorkerExitCode)")
        return
    }
    if ($attemptFailed) {
        if ($dirtyLines.Count -gt 0) {
            $Task.FailureClass = 'dirty_worktree'
            Fail-Task $Task ('uncommitted_changes:' + ($dirtyLines -join ';'))
        } elseif ($Task.WorkerExitCode -ne 0 -or ($manifestStatus -and $manifestStatus -notin @('finished'))) {
            $Task.FailureClass = 'worker_failed'
            Fail-Task $Task ("worker_failed:exit=$($Task.WorkerExitCode);manifest=$manifestStatus")
        } elseif (!$attemptNewCommit) {
            $Task.FailureClass = 'missing_production_commit'
            Fail-Task $Task 'no_production_commit:no_new_commit'
        } elseif ($attemptProductionFiles.Count -eq 0) {
            $Task.FailureClass = 'missing_production_commit'
            Fail-Task $Task ('no_production_commit:changed=' + ($attemptChanged -join ','))
        } else {
            $Task.FailureClass = 'dirty_worktree'
            Fail-Task $Task ('uncommitted_changes:' + ($dirtyLines -join ';'))
        }
        return
    }
    $Task.LastRepairContext = $null
    $Task.BuildExitCode = $null
    $Task.TestExitCode = $null
    $Task.CiExitCode = $null
    $Task.BuildCacheHit = $false
    $Task.TestCacheHit = $false
    $Task.CiCacheHit = $false
    $Task.BuildVerifiedSha = $null
    $Task.TestVerifiedSha = $null
    $Task.CiVerifiedSha = $null
    $Task.CiAttempts = 0
    Advance-VerificationStage $Task
}

function Poll-Verification([object]$Task) {
    $verify = $Task.VerifyState
    if ($null -eq $verify -or $null -eq $verify.Capture) { return }
    $capture = $verify.Capture
    try {
        if (!$capture.Process.HasExited) { return }
        $capture.Process.WaitForExit()
        $exitCode = [int]$capture.Process.ExitCode
        try { if ($capture.OutTask) { [IO.File]::WriteAllText($verify.OutPath, [string]$capture.OutTask.Result, (New-Object System.Text.UTF8Encoding($false))) } } catch { }
        try { if ($capture.ErrTask) { [IO.File]::WriteAllText($verify.ErrPath, [string]$capture.ErrTask.Result, (New-Object System.Text.UTF8Encoding($false))) } } catch { }
    } catch {
        $exitCode = 1
    }
    $kind = $verify.Kind
    $logPath = [string]$verify.OutPath
    $Task.VerifyState = $null
    if ($kind -eq 'build') {
        $Task.BuildExitCode = $exitCode
        Add-SchedulerEvent 'verify_exit' $Task.Id ("kind=build exit=$exitCode")
        if ($exitCode -ne 0) { Handle-VerificationFailure $Task 'build' $exitCode $logPath; return }
        Save-VerificationCacheRecord $Task 'build' $Task.BuildCommand $exitCode
        $Task.BuildVerifiedSha = [string]$Task.CommitSha
        Advance-VerificationStage $Task
        return
    }
    if ($kind -eq 'test') {
        $Task.TestExitCode = $exitCode
        Add-SchedulerEvent 'verify_exit' $Task.Id ("kind=test exit=$exitCode")
        if ($exitCode -ne 0) { Handle-VerificationFailure $Task 'test' $exitCode $logPath; return }
        Save-VerificationCacheRecord $Task 'test' $Task.TestCommand $exitCode
        $Task.TestVerifiedSha = [string]$Task.CommitSha
        Advance-VerificationStage $Task
        return
    }
    $Task.CiExitCode = $exitCode
    Add-SchedulerEvent 'verify_exit' $Task.Id ("kind=ciwait exit=$exitCode")
    if ($exitCode -ne 0) { Handle-VerificationFailure $Task 'ciwait' $exitCode $logPath; return }
    Save-VerificationCacheRecord $Task 'ciwait' $Task.CiWaitCommand $exitCode
    $Task.CiVerifiedSha = [string]$Task.CommitSha
    Finish-TaskPass $Task
}

function Get-RunningWorkerCount {
    return @($tasks | Where-Object { $_.Status -eq 'Running' }).Count
}

# DependsOn is a scheduling barrier only: a task becomes startable once every dependency
# reaches Pass. It never inherits an upstream CommitSha, branch, or worktree change.
function Get-StartableTaskCount {
    $count = 0
    $now = Get-Date
    foreach ($task in $tasks) {
        if ($task.Status -eq 'Retrying') {
            if ($task.RepairNode -eq 'ci' -and $task.CiWaitCommand) { continue }
            if ($task.NextRetryAt -and $now -ge $task.NextRetryAt) { $count += 1 }
            continue
        }
        if ($task.Status -ne 'Pending') { continue }
        $depsOk = $true
        foreach ($depId in $task.DependsOn) {
            $dep = $taskById[[string]$depId]
            if (!$dep -or $dep.Status -ne 'Pass') { $depsOk = $false; break }
        }
        if ($depsOk) { $count += 1 }
    }
    return $count
}

$script:concurrencyDiagnostics = [ordered]@{
    Mode = $(if ($MaxConcurrency -eq 0) { 'auto' } else { 'capped' })
    RequestedMaxConcurrency = $MaxConcurrency
    EffectiveLimit = 0
    ResourceProbeOk = $null
    Fallback = $false
    ResourceLimit = 0
    CpuCount = 0
    CpuLimit = 0
    AvailableMemoryMB = 0
    MemoryLimit = 0
    HardCap = 0
    ReservedMemoryMB = 0
    MemoryBudgetValid = $false
    MemoryBudgetPerWorkerMB = 0
    ObservedPeakMemoryBytes = 0
    ObservedPeakMemoryMB = 0
    MemorySafetyMarginPercent = 0
    MemorySampleMaxAgeHours = 0
    MemorySampleLedger = ''
    MemorySampleValidCount = 0
    MemorySampleRejectedCount = 0
    MemorySampleRejectSummary = @()
    MemoryBudgetEvidence = $null
    MemoryBudgetFormula = ''
    InitialReadyTaskCount = 0
    Reason = ''
}
if ($MaxConcurrency -eq 0) {
    $autoProbe = Get-AutoConcurrencyLimit
    $script:effectiveConcurrencyLimit = [int]$autoProbe.Limit
    $script:concurrencyDiagnostics.ResourceProbeOk = [bool]$autoProbe.Ok
    $script:concurrencyDiagnostics.Fallback = [bool]$autoProbe.Fallback
    $script:concurrencyDiagnostics.ResourceLimit = [int]$autoProbe.Limit
    $script:concurrencyDiagnostics.CpuCount = [int]$autoProbe.CpuCount
    $script:concurrencyDiagnostics.CpuLimit = [int]$autoProbe.CpuLimit
    $script:concurrencyDiagnostics.AvailableMemoryMB = $autoProbe.AvailableMemoryMB
    $script:concurrencyDiagnostics.MemoryLimit = [int]$autoProbe.MemoryLimit
    $script:concurrencyDiagnostics.HardCap = [int]$autoProbe.HardCap
    $script:concurrencyDiagnostics.ReservedMemoryMB = [int]$autoProbe.ReservedMemoryMB
    $script:concurrencyDiagnostics.MemoryBudgetValid = [bool]$autoProbe.MemoryBudgetValid
    $script:concurrencyDiagnostics.MemoryBudgetPerWorkerMB = [double]$autoProbe.MemoryBudgetPerWorkerMB
    $script:concurrencyDiagnostics.ObservedPeakMemoryBytes = [long]$autoProbe.ObservedPeakMemoryBytes
    $script:concurrencyDiagnostics.ObservedPeakMemoryMB = [double]$autoProbe.ObservedPeakMemoryMB
    $script:concurrencyDiagnostics.MemorySafetyMarginPercent = [double]$autoProbe.MemorySafetyMarginPercent
    $script:concurrencyDiagnostics.MemorySampleMaxAgeHours = [double]$autoProbe.MemorySampleMaxAgeHours
    $script:concurrencyDiagnostics.MemorySampleLedger = [string]$autoProbe.MemorySampleLedger
    $script:concurrencyDiagnostics.MemorySampleValidCount = [int]$autoProbe.MemorySampleValidCount
    $script:concurrencyDiagnostics.MemorySampleRejectedCount = [int]$autoProbe.MemorySampleRejectedCount
    $script:concurrencyDiagnostics.MemorySampleRejectSummary = @($autoProbe.MemorySampleRejectSummary)
    $script:concurrencyDiagnostics.MemoryBudgetEvidence = $autoProbe.MemoryBudgetEvidence
    $script:concurrencyDiagnostics.MemoryBudgetFormula = [string]$autoProbe.MemoryBudgetFormula
    $script:concurrencyDiagnostics.InitialReadyTaskCount = [int](Get-StartableTaskCount)
    $script:concurrencyDiagnostics.Reason = [string]$autoProbe.Reason
    if ($autoProbe.MemoryBudgetValid) {
        Add-SchedulerEvent 'memory_budget' '' ("valid=True ledger=$($autoProbe.MemorySampleLedger) validSamples=$($autoProbe.MemorySampleValidCount) rejectedSamples=$($autoProbe.MemorySampleRejectedCount) observedPeakBytes=$($autoProbe.ObservedPeakMemoryBytes) observedPeakMB=$($autoProbe.ObservedPeakMemoryMB) safetyMarginPercent=$($autoProbe.MemorySafetyMarginPercent) budgetPerWorkerMB=$($autoProbe.MemoryBudgetPerWorkerMB) availableMB=$($autoProbe.AvailableMemoryMB) reservedMB=$($autoProbe.ReservedMemoryMB) memoryLimit=$($autoProbe.MemoryLimit) formula=$($autoProbe.MemoryBudgetFormula)")
    } else {
        Add-SchedulerEvent 'memory_budget' '' ("valid=False ledger=$($autoProbe.MemorySampleLedger) validSamples=$($autoProbe.MemorySampleValidCount) rejectedSamples=$($autoProbe.MemorySampleRejectedCount) reason=$($autoProbe.Reason)")
    }
} else {
    $script:effectiveConcurrencyLimit = [int]$MaxConcurrency
    $script:concurrencyDiagnostics.Reason = 'capped_by_request'
}
$script:concurrencyDiagnostics.EffectiveLimit = [int]$script:effectiveConcurrencyLimit
Add-SchedulerEvent 'concurrency_limit' '' ("mode=$($script:concurrencyDiagnostics.Mode) requested=$MaxConcurrency effective=$($script:effectiveConcurrencyLimit) resourceLimit=$($script:concurrencyDiagnostics.ResourceLimit) probeOk=$($script:concurrencyDiagnostics.ResourceProbeOk) fallback=$($script:concurrencyDiagnostics.Fallback) cpu=$($script:concurrencyDiagnostics.CpuCount) cpuLimit=$($script:concurrencyDiagnostics.CpuLimit) availableMemoryMB=$($script:concurrencyDiagnostics.AvailableMemoryMB) memoryLimit=$($script:concurrencyDiagnostics.MemoryLimit) memoryBudgetValid=$($script:concurrencyDiagnostics.MemoryBudgetValid) memoryBudgetPerWorkerMB=$($script:concurrencyDiagnostics.MemoryBudgetPerWorkerMB) observedPeakMemoryBytes=$($script:concurrencyDiagnostics.ObservedPeakMemoryBytes) safetyMarginPercent=$($script:concurrencyDiagnostics.MemorySafetyMarginPercent) memorySamples=$($script:concurrencyDiagnostics.MemorySampleValidCount) hardCap=$($script:concurrencyDiagnostics.HardCap) readyTasks=$($script:concurrencyDiagnostics.InitialReadyTaskCount) reason=$($script:concurrencyDiagnostics.Reason)")

function Test-CanStartMoreWorkers {
    $limit = [int]$script:effectiveConcurrencyLimit
    if ($limit -le 0) { $limit = 1 }
    if ((Get-RunningWorkerCount) -ge $limit) { return $false }
    # Auto mode never starts more workers than tasks that are actually ready right now.
    if ($script:concurrencyDiagnostics.Mode -eq 'auto' -and (Get-StartableTaskCount) -le 0) { return $false }
    return $true
}

# Resume only the verification node for an existing exact commit/worktree after a Worker already
# produced its production commit. This never launches a Worker and never replays unrelated stages.
function Start-ResumedVerification([object]$Task) {
    if ($Task.Status -ne 'Pending') { return }
    if (!$Task.ReuseExistingWorktree -or !$Task.ResumeVerificationOnly) { Fail-Task $Task 'resume_invalid_task'; return }
    if (!(Test-Path -LiteralPath $Task.Worktree) -or !(Test-Path -LiteralPath $Task.Worktree -PathType Container)) { Fail-Task $Task 'reuse_worktree_missing'; return }
    $curBranch = ((& git -C $Task.Worktree branch --show-current 2>$null) -join '').Trim()
    if ($curBranch -ne $Task.Branch) { Fail-Task $Task "reuse_worktree_branch_mismatch:$curBranch"; return }
    $dirtyCheck = @(& git -C $Task.Worktree status --porcelain 2>$null | Where-Object { [string]$_ })
    if ($dirtyCheck.Count -gt 0) { Fail-Task $Task ('reuse_worktree_dirty:' + (($dirtyCheck | Select-Object -First 5) -join '; ')); return }
    $baseSha = [string]$Task.BaseSha
    $exists = @(& git -C $repoRoot cat-file -e ($baseSha + '^{commit}') 2>$null)
    if ($LASTEXITCODE -ne 0) { Fail-Task $Task "base_sha_invalid:$baseSha"; return }
    $headSha = ((& git -C $Task.Worktree rev-parse --verify HEAD 2>$null) -join '').Trim()
    if ($headSha -ne $Task.ResumeCommitSha) { Fail-Task $Task "resume_commit_mismatch:head=$headSha expected=$($Task.ResumeCommitSha)"; return }
    $changed = @()
    if ($headSha -ne $baseSha) {
        $null = & git -C $Task.Worktree merge-base --is-ancestor $baseSha $headSha 2>$null
        if ($LASTEXITCODE -ne 0) { Fail-Task $Task "resume_base_not_ancestor:base=$baseSha commit=$headSha"; return }
        $changed = @(& git -C $Task.Worktree diff --name-only ($baseSha + '..HEAD') 2>$null | Where-Object { $_ } | ForEach-Object { Normalize-RepoPath ([string]$_) })
    }
    $productionFiles = @($changed | Where-Object { Test-ProductionChangedFile $_ })
    if ($changed.Count -eq 0 -or $productionFiles.Count -eq 0) { Fail-Task $Task ('no_production_commit:changed=' + ($changed -join ',')); return }
    $Task.BaseHead = $baseSha
    $Task.CommitSha = $headSha
    $Task.ChangedFiles = $changed
    $Task.ProductionFiles = $productionFiles
    $Task.DirtyFiles = @()
    $Task.WorkerExitCode = 0
    $Task.ManifestStatus = 'resumed'
    $Task.ResumedVerification = $true
    $Task.EndedAt = $null
    $Task.BuildExitCode = $null
    $Task.TestExitCode = $null
    $Task.CiExitCode = $null
    $Task.BuildCacheHit = $false
    $Task.TestCacheHit = $false
    $Task.CiCacheHit = $false
    $Task.BuildVerifiedSha = $null
    $Task.TestVerifiedSha = $null
    $Task.CiVerifiedSha = $null
    $Task.CiAttempts = 0
    Add-SchedulerEvent 'resume_verification_start' $Task.Id ("commit=$headSha base=$baseSha worktree=$($Task.Worktree) changed=$($changed.Count) production=$($productionFiles.Count)")
    Advance-VerificationStage $Task
}

$script:nextDescendantScanAt = Get-Date
$script:nextMemoryFailureLogAt = [datetime]::MinValue
$script:loggedMemorySamplingMessages = @{}
function Update-TrackedWorkerDescendants {
    $running = @($tasks | Where-Object { $_.Status -eq 'Running' -and $_.WorkerPid })
    if ($running.Count -eq 0) { return }
    $now = Get-Date
    if ($now -lt $script:nextDescendantScanAt) { return }
    $script:nextDescendantScanAt = $now.AddMilliseconds(500)
    $snapshot = Get-ProcessSnapshot
    $sampleTime = $now.ToString('o')
    if ($null -eq $snapshot) {
        $null = Invoke-WorkerMemorySampleFrame $running $null $sampleTime
        if ($now -ge $script:nextMemoryFailureLogAt) {
            $script:nextMemoryFailureLogAt = $now.AddSeconds(5)
            Add-SchedulerEvent 'memory_sample_failed' '' ("phase=scan reason=snapshot_unavailable workers=" + (@($running | ForEach-Object { $_.Id }) -join ','))
        }
        return
    }
    foreach ($task in $running) {
        try {
            $found = Get-DescendantMap $snapshot @([int]$task.WorkerPid) $task.TrackedDescendants
            foreach ($key in @($found.Keys)) {
                if (!$task.TrackedDescendants.ContainsKey([int]$key)) { $task.TrackedDescendants[[int]$key] = [string]$found[$key] }
            }
        } catch { }
    }
    $memoryWorkers = @($running | Where-Object { $null -ne $_.MemoryState })
    if ($memoryWorkers.Count -eq 0) { return }
    $frame = Invoke-WorkerMemorySampleFrame $memoryWorkers $snapshot $sampleTime
    foreach ($message in @($frame.IdentityMismatches)) {
        $logKey = 'identity:' + $message
        if (!$script:loggedMemorySamplingMessages.ContainsKey($logKey)) {
            $script:loggedMemorySamplingMessages[$logKey] = $true
            Add-SchedulerEvent 'memory_identity_mismatch' '' $message
        }
    }
    foreach ($message in @($frame.DuplicateExcluded)) {
        $logKey = 'duplicate:' + $message
        if (!$script:loggedMemorySamplingMessages.ContainsKey($logKey)) {
            $script:loggedMemorySamplingMessages[$logKey] = $true
            Add-SchedulerEvent 'memory_duplicate_excluded' '' $message
        }
    }
    foreach ($message in @($frame.Errors)) {
        $logKey = 'error:' + $message
        if (!$script:loggedMemorySamplingMessages.ContainsKey($logKey)) {
            $script:loggedMemorySamplingMessages[$logKey] = $true
            Add-SchedulerEvent 'memory_sample_failed' '' ("phase=scan " + $message)
        }
    }
}

# DependsOn is a scheduling wait only: wait until dependencies Pass, then start this task
# from its own BaseSha. No upstream CommitSha or worktree change is inherited.
function Step-Dependencies {
    foreach ($task in $tasks) {
        if ($task.Status -ne 'Pending') { continue }
        $blockedFail = $null
        $waiting = $false
        foreach ($depId in $task.DependsOn) {
            $dep = $taskById[[string]$depId]
            if (!$dep) { $blockedFail = "dependency_missing:$depId"; break }
            if ($dep.Status -eq 'Fail') { $blockedFail = "dependency_failed:$depId"; break }
            if ($dep.Status -ne 'Pass') { $waiting = $true }
        }
        if ($blockedFail) { Fail-Task $task $blockedFail }
    }
}

try {
    while ($true) {
        $now = Get-Date
        if ($now -gt $deadline) {
            foreach ($task in $tasks) {
                if ($task.Status -in @('Pending', 'Retrying', 'Running', 'Verifying')) {
                    if ($task.Status -eq 'Running' -and $task.RunState -and $task.RunState.Process) {
                        $kill = Stop-ProcessTree $task.RunState.Process $task.TrackedDescendants
                        Add-SchedulerEvent 'timeout_kill' $task.Id ("role=worker pid=$($kill.Pid) signalled=$($kill.Signalled) exited=$($kill.Exited) orphans=$(@($kill.Orphans).Count)")
                        $task.RunState = $null
                    }
                    if ($task.Status -eq 'Verifying' -and $task.VerifyState -and $task.VerifyState.Capture -and $task.VerifyState.Capture.Process) {
                        $kill = Stop-ProcessTree $task.VerifyState.Capture.Process
                        Add-SchedulerEvent 'timeout_kill' $task.Id ("role=verify pid=$($kill.Pid) signalled=$($kill.Signalled) exited=$($kill.Exited)")
                        $task.VerifyState = $null
                    }
                    Fail-Task $task 'total_timeout'
                }
            }
            break
        }
        Update-TrackedWorkerDescendants
        foreach ($task in $tasks) {
            try {
                if ($task.Status -eq 'Running') { Complete-WorkerAttempt $task }
                elseif ($task.Status -eq 'Verifying') { Poll-Verification $task }
            } catch {
                $taskError = $_.Exception.Message
                Add-SchedulerEvent 'task_exception' $task.Id $taskError
                if ($task.RunState -and $task.RunState.Process) {
                    $kill = Stop-ProcessTree $task.RunState.Process $task.TrackedDescendants
                    Add-SchedulerEvent 'task_exception_kill' $task.Id ("role=worker pid=$($kill.Pid) exited=$($kill.Exited) orphans=$(@($kill.Orphans).Count)")
                    $task.RunState = $null
                }
                if ($task.VerifyState -and $task.VerifyState.Capture -and $task.VerifyState.Capture.Process) {
                    $kill = Stop-ProcessTree $task.VerifyState.Capture.Process
                    Add-SchedulerEvent 'task_exception_kill' $task.Id ("role=verify pid=$($kill.Pid) exited=$($kill.Exited)")
                    $task.VerifyState = $null
                }
                Fail-Task $task ("task_exception:" + $taskError)
            }
        }
        Step-Dependencies
        foreach ($task in $tasks) {
            if ($task.Status -eq 'Retrying' -and $task.NextRetryAt -and (Get-Date) -ge $task.NextRetryAt) {
                if ($task.RepairNode -eq 'ci' -and $task.CiWaitCommand) {
                    try {
                        Add-SchedulerEvent 'repair_start' $task.Id ("node=ci stage=ciwait ciAttempt=" + ($task.CiAttempts + 1))
                        Start-Verification $task 'ciwait' $task.CiWaitCommand
                    } catch {
                        $taskError = $_.Exception.Message
                        Add-SchedulerEvent 'task_start_exception' $task.Id $taskError
                        Fail-Task $task ("ci_repair_exception:" + $taskError)
                    }
                } elseif (Test-CanStartMoreWorkers) {
                    Add-SchedulerEvent 'retry_start' $task.Id ("attempt=" + ($task.Attempts + 1) + " node=worker")
                    try {
                        Start-WorkerAttempt $task
                    } catch {
                        $taskError = $_.Exception.Message
                        Add-SchedulerEvent 'task_start_exception' $task.Id $taskError
                        if ($task.RunState -and $task.RunState.Process) {
                            $kill = Stop-ProcessTree $task.RunState.Process $task.TrackedDescendants
                            Add-SchedulerEvent 'task_exception_kill' $task.Id ("role=worker pid=$($kill.Pid) exited=$($kill.Exited)")
                            $task.RunState = $null
                        }
                        Fail-Task $task ("worker_start_exception:" + $taskError)
                    }
                }
            }
        }
        $dispatched = $true
        while ($dispatched) {
            $dispatched = $false
            if (!(Test-CanStartMoreWorkers)) { break }
            foreach ($task in $tasks) {
                if ($task.Status -ne 'Pending') { continue }
                $depsOk = $true
                foreach ($depId in $task.DependsOn) {
                    $dep = $taskById[[string]$depId]
                    if (!$dep -or $dep.Status -ne 'Pass') { $depsOk = $false; break }
                }
                if (!$depsOk) { continue }
                if ($task.ResumeVerificationOnly) {
                    try {
                        Start-ResumedVerification $task
                    } catch {
                        $taskError = $_.Exception.Message
                        Add-SchedulerEvent 'task_start_exception' $task.Id $taskError
                        Fail-Task $task ("resume_verification_exception:" + $taskError)
                    }
                    $dispatched = $true
                    break
                }
                try {
                    Start-WorkerAttempt $task
                } catch {
                    $taskError = $_.Exception.Message
                    Add-SchedulerEvent 'task_start_exception' $task.Id $taskError
                    if ($task.RunState -and $task.RunState.Process) {
                        $kill = Stop-ProcessTree $task.RunState.Process $task.TrackedDescendants
                        Add-SchedulerEvent 'task_exception_kill' $task.Id ("role=worker pid=$($kill.Pid) exited=$($kill.Exited)")
                        $task.RunState = $null
                    }
                    Fail-Task $task ("worker_start_exception:" + $taskError)
                }
                $dispatched = $true
                break
            }
        }
        $active = @($tasks | Where-Object { $_.Status -in @('Pending', 'Retrying', 'Running', 'Verifying') })
        if ($active.Count -eq 0) { break }
        Start-Sleep -Milliseconds 120
    }
} catch {
    $schedulerError = $_.Exception.Message
    foreach ($task in $tasks) {
        if ($task.Status -in @('Pending', 'Retrying', 'Running', 'Verifying')) {
            if ($task.Status -eq 'Running' -and $task.RunState -and $task.RunState.Process) {
                $kill = Stop-ProcessTree $task.RunState.Process $task.TrackedDescendants
                Add-SchedulerEvent 'exception_kill' $task.Id ("role=worker pid=$($kill.Pid) exited=$($kill.Exited) orphans=$(@($kill.Orphans).Count)")
                $task.RunState = $null
            }
            if ($task.Status -eq 'Verifying' -and $task.VerifyState -and $task.VerifyState.Capture -and $task.VerifyState.Capture.Process) {
                $kill = Stop-ProcessTree $task.VerifyState.Capture.Process
                Add-SchedulerEvent 'exception_kill' $task.Id ("role=verify pid=$($kill.Pid) exited=$($kill.Exited)")
                $task.VerifyState = $null
            }
            Fail-Task $task ("scheduler_exception:" + $schedulerError)
        }
    }
    Add-SchedulerEvent 'scheduler_exception' '' $schedulerError
}

if ($reservationPath -and (Test-Path -LiteralPath $reservationPath)) {
    try { Remove-Item -LiteralPath $reservationPath -Force -ErrorAction Stop } catch { Add-SchedulerEvent 'reservation_cleanup_failed' '' $_.Exception.Message }
}

# Capture the C: guard after state once per batch and compare with the batch baseline.
$cDriveAfter = $null
$cDriveAfterError = ''
$cDriveComparison = $null
try {
    $cDriveAfter = Get-CDriveGuardSnapshot
    Add-SchedulerEvent 'c_drive_guard_after' '' ("status=$($cDriveAfter.Status) capturedAt=$($cDriveAfter.CapturedAt)")
} catch {
    $cDriveAfterError = $_.Exception.Message
    Add-SchedulerEvent 'c_drive_guard_after_failed' '' $cDriveAfterError
}
if ($cDriveAfterError) {
    $cDriveComparison = [pscustomobject][ordered]@{
        Status = 'unknown'
        ChangedPaths = @()
        UnreadablePaths = @()
        Reason = "C: guard after snapshot failed: $cDriveAfterError"
    }
} else {
    try {
        $cDriveComparison = Compare-CDriveGuardSnapshots -Before $cDriveBefore -After $cDriveAfter
        if ($cDriveBeforeError -and $null -eq $cDriveBefore -and $null -ne $cDriveAfter) {
            $cDriveComparison = [pscustomobject][ordered]@{
                Status = 'unknown'
                ChangedPaths = @()
                UnreadablePaths = @($cDriveComparison.UnreadablePaths)
                Reason = "C: guard baseline snapshot failed: $cDriveBeforeError"
            }
        }
    } catch {
        $cDriveComparison = [pscustomobject][ordered]@{
            Status = 'unknown'
            ChangedPaths = @()
            UnreadablePaths = @()
            Reason = "C: guard comparison failed: $($_.Exception.Message)"
        }
    }
}
Add-SchedulerEvent 'c_drive_guard_compare' '' ("status=$($cDriveComparison.Status) changed=$( @($cDriveComparison.ChangedPaths).Count ) unreadable=$( @($cDriveComparison.UnreadablePaths).Count )")

function Get-ConcurrencyEvidence([object[]]$AllTasks) {
    $intervals = New-Object System.Collections.ArrayList
    foreach ($task in $AllTasks) {
        foreach ($attempt in @($task.AttemptHistory)) {
            if ($null -eq $attempt) { continue }
            if ([string]::IsNullOrWhiteSpace([string]$attempt.StartedAt) -or [string]::IsNullOrWhiteSpace([string]$attempt.EndedAt)) { continue }
            $startTime = [datetime]::MinValue
            $endTime = [datetime]::MinValue
            try {
                $startTime = [datetimeoffset]::Parse([string]$attempt.StartedAt).UtcDateTime
                $endTime = [datetimeoffset]::Parse([string]$attempt.EndedAt).UtcDateTime
            } catch { continue }
            [void]$intervals.Add([pscustomobject]@{ TaskId = [string]$task.Id; Attempt = [int]$attempt.Attempt; Pid = $attempt.Pid; Start = $startTime; End = $endTime })
        }
    }
    $maxConcurrent = 0
    foreach ($interval in $intervals) {
        $overlapCount = @($intervals | Where-Object { $_.Start -le $interval.Start -and $_.End -gt $interval.Start }).Count
        if ($overlapCount -gt $maxConcurrent) { $maxConcurrent = $overlapCount }
    }
    $pairs = New-Object System.Collections.ArrayList
    for ($i = 0; $i -lt $intervals.Count; $i++) {
        for ($j = $i + 1; $j -lt $intervals.Count; $j++) {
            $a = $intervals[$i]
            $b = $intervals[$j]
            $overlapStart = if ($a.Start -gt $b.Start) { $a.Start } else { $b.Start }
            $overlapEnd = if ($a.End -lt $b.End) { $a.End } else { $b.End }
            if ($overlapStart -lt $overlapEnd) {
                [void]$pairs.Add([ordered]@{
                    TaskA = $a.TaskId
                    AttemptA = $a.Attempt
                    PidA = $a.Pid
                    TaskB = $b.TaskId
                    AttemptB = $b.Attempt
                    PidB = $b.Pid
                    OverlapStart = $overlapStart.ToString('o')
                    OverlapEnd = $overlapEnd.ToString('o')
                    OverlapSeconds = [Math]::Round(($overlapEnd - $overlapStart).TotalSeconds, 3)
                })
            }
        }
    }
    return [ordered]@{
        WorkerAttemptIntervals = @($intervals).Count
        MaxConcurrentWorkers = $maxConcurrent
        OverlappingWorkerPairs = @($pairs)
    }
}

$finishedAt = (Get-Date).ToString('o')
$allPass = (@($tasks | Where-Object { $_.Status -ne 'Pass' }).Count -eq 0)
$summary = [ordered]@{
    RunId = $runId
    StartedAt = $events[0].Time
    FinishedAt = $finishedAt
    Repo = $repoRoot
    WorktreeRoot = $wtRoot
    DataRoot = $dataRoot
    MainSha = $mainSha
    TasksPath = $TasksPath
    MaxConcurrency = $MaxConcurrency
    ConcurrencyPolicy = $dependencyGraph.Policy
    AutoConcurrency = $script:concurrencyDiagnostics
    DependencyGraph = $dependencyGraph
    VerifyCache = [ordered]@{
        Directory = $script:verifyCacheDir
        Lookups = $script:verifyCacheStats.Lookups
        Hits = $script:verifyCacheStats.Hits
        Misses = $script:verifyCacheStats.Misses
        Writes = $script:verifyCacheStats.Writes
    }
    OpenPrQuery = $openPrQuery
    AllowUnknownOpenPr = [bool]$AllowUnknownOpenPr
    ExecutionContext = [ordered]@{
        ContextVersion = $executionContextVersion
        RunId = $runId
        Path = $executionContextPath
        Written = [bool]$executionContextWritten
        Error = $executionContextError
    }
    CDriveGuard = [ordered]@{
        Scope = 'scheduler_batch'
        BaselineCapturedAt = $(if ($null -ne $cDriveBefore) { $cDriveBefore.CapturedAt } else { $null })
        AfterCapturedAt = $(if ($null -ne $cDriveAfter) { $cDriveAfter.CapturedAt } else { $null })
        Before = $cDriveBefore
        After = $cDriveAfter
        Comparison = $cDriveComparison
        BaselineError = $cDriveBeforeError
        AfterError = $cDriveAfterError
    }
    AllPass = $allPass
    Concurrency = (Get-ConcurrencyEvidence @($tasks))
    Tasks = @($tasks | ForEach-Object {
        [ordered]@{
            Id = $_.Id
            Title = $_.Title
            Status = $_.Status
            Branch = $_.Branch
            Worktree = $_.Worktree
            Attempts = $_.Attempts
            MaxAttempts = $_.MaxAttempts
            JobId = $_.CurrentJobId
            CommitSha = $_.CommitSha
            BaseHead = $_.BaseHead
            ChangedFiles = @($_.ChangedFiles)
            ProductionFiles = @($_.ProductionFiles)
            DirtyFiles = @($_.DirtyFiles)
            WorkerExitCode = $_.WorkerExitCode
            ManifestStatus = $_.ManifestStatus
            BuildExitCode = $_.BuildExitCode
            TestExitCode = $_.TestExitCode
            CiExitCode = $_.CiExitCode
            BuildCacheHit = [bool]$_.BuildCacheHit
            TestCacheHit = [bool]$_.TestCacheHit
            CiCacheHit = [bool]$_.CiCacheHit
            CiAttempts = [int]$_.CiAttempts
            FailureClass = [string]$_.FailureClass
            RepairNode = [string]$_.RepairNode
            RepairRecords = @($_.RepairRecords)
            ResumedVerification = [bool]$_.ResumedVerification
            ResumeCommitSha = [string]$_.ResumeCommitSha
            Retries = @($_.Retries)
            Error = $_.Error
            StartedAt = $_.StartedAt
            EndedAt = $_.EndedAt
            WorkerPid = $_.WorkerPid
            WorkerEndedAt = $_.WorkerEndedAt
            ClaudePid = $_.ClaudePid
            AttemptHistory = @($_.AttemptHistory)
        }
    })
    Events = @($events)
}
$summaryPath = Join-Path $runDir 'summary.json'
Write-JsonFile $summaryPath $summary
Add-SchedulerEvent 'scheduler_done' '' ("allPass=$allPass summary=$summaryPath")
$summaryJson = $summary | ConvertTo-Json -Depth 12
Write-Output $summaryJson
if ($allPass) { exit 0 } else { exit 1 }
