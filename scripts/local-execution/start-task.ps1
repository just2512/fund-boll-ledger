[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Task,
    [string]$ExpectedMainSha = '',
    [string]$AndroidSdk = '',
    [string]$Repo = 'D:\fund-boll-ledger',
    [string]$WorktreeRoot = 'D:\fund-boll-ledger-worktrees',
    [string]$DataRoot = 'D:\fund-boll-ledger-data',
    [string]$JobId = '',
    [string[]]$PlannedFiles = @(),
    [string]$Command = '',
    [switch]$InteractiveClaude,
    [string[]]$ClaudeArgs = @(),
    [string]$ClaudeCommand = '',
    [string]$ClaudePromptFile = '',
    [switch]$AllowDirty,
    [switch]$PreserveWorktreeOnFinish
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'storage-guard.ps1')
if ($InteractiveClaude -and $Command) { throw 'Use -InteractiveClaude or -Command, not both.' }

function Assert-OnD([string]$Path, [string]$Label) {
    if ([IO.Path]::GetPathRoot($Path) -ne 'D:\') {
        throw "$Label must be on D: $Path"
    }
}

function Write-JsonFile([string]$Path, $Value) {
    $json = $Value | ConvertTo-Json -Depth 10
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [IO.File]::WriteAllText($Path, $json + "`r`n", $utf8NoBom)
}

function Append-LifecycleLog([string]$Path, [string]$Message) {
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [IO.File]::AppendAllText($Path, (Get-Date).ToString('o') + ' ' + $Message + "`r`n", $utf8NoBom)
}

function Invoke-JobFinish([string]$FinishScript, [string]$JobId, [string]$RepoRoot, [string]$WorktreeRoot, [string]$DataRoot, [object]$Manifest, [string]$ManifestPath, [string]$Result = '') {
    $finishFailed = $false
    $finishError = $null
    $finalManifest = $Manifest
    $finishArgs = @{
        JobId = $JobId
        Repo = $RepoRoot
        WorktreeRoot = $WorktreeRoot
        DataRoot = $DataRoot
        CleanBuildOutputs = $true
    }
    if ($Result) { $finishArgs.Result = $Result }
    try {
        $null = & $FinishScript @finishArgs
    } catch {
        $finishFailed = $true
        $finishError = $_.Exception.Message
    }
    try { $finalManifest = [IO.File]::ReadAllText($ManifestPath) | ConvertFrom-Json } catch { $finalManifest = $Manifest }
    if ($finishFailed) {
        if ($finalManifest -is [System.Collections.IDictionary]) {
            $finalManifest['FinishError'] = $finishError
            $finalManifest['Status'] = 'finish_failed'
            if (!$finalManifest.Contains('EndedAt') -or [string]::IsNullOrWhiteSpace([string]$finalManifest['EndedAt'])) {
                $finalManifest['EndedAt'] = (Get-Date).ToString('o')
            }
        } else {
            $finalManifest | Add-Member -NotePropertyName FinishError -NotePropertyValue $finishError -Force
            $finalManifest | Add-Member -NotePropertyName Status -NotePropertyValue 'finish_failed' -Force
            $ended = $null
            if ($finalManifest.PSObject.Properties['EndedAt']) { $ended = $finalManifest.EndedAt }
            if ([string]::IsNullOrWhiteSpace([string]$ended)) {
                $finalManifest | Add-Member -NotePropertyName EndedAt -NotePropertyValue (Get-Date).ToString('o') -Force
            }
        }
        try { Write-JsonFile $ManifestPath $finalManifest } catch { }
    }
    return [pscustomobject]@{ Failed = $finishFailed; Error = $finishError; FinalManifest = $finalManifest }
}

function Get-CommandPath([string]$Name) {
    $command = Get-Command $Name -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
    return $null
}

function Get-ProcessIdentity([object]$ProcessId) {
    $id = 0
    if ($null -eq $ProcessId -or ![int]::TryParse([string]$ProcessId, [ref]$id) -or $id -le 0) { return $null }
    try {
        $process = Get-Process -Id $id -ErrorAction Stop
        $startTicks = $null
        try { $startTicks = $process.StartTime.ToUniversalTime().Ticks.ToString() } catch { $startTicks = $null }
        $exePath = $null
        try { if ($process.Path) { $exePath = [string]$process.Path } } catch { $exePath = $null }
        $processName = $null
        try { if ($process.ProcessName) { $processName = [string]$process.ProcessName } } catch { $processName = $null }
        if (!$exePath -or !$processName -or !$startTicks) {
            try {
                $cim = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $id" -ErrorAction Stop
                if ($cim) {
                    if (!$exePath -and $cim.ExecutablePath) { $exePath = [string]$cim.ExecutablePath }
                    if (!$processName -and $cim.Name) { $processName = [IO.Path]::GetFileNameWithoutExtension([string]$cim.Name) }
                    if (!$startTicks -and $cim.CreationDate) {
                        try {
                            if ($cim.CreationDate -is [datetime]) { $startTicks = ([datetime]$cim.CreationDate).ToUniversalTime().Ticks.ToString() }
                            else { $startTicks = ([Management.ManagementDateTimeConverter]::ToDateTime([string]$cim.CreationDate)).ToUniversalTime().Ticks.ToString() }
                        } catch { }
                    }
                }
            } catch { }
        }
        return [ordered]@{
            Pid = $id
            CreationTimeUtcTicks = $startTicks
            ProcessName = $processName
            ExecutablePath = $exePath
        }
    } catch { return $null }
}

function Get-BranchStorageSlug([string]$BranchName) {
    $readable = ($BranchName -replace '[^A-Za-z0-9._-]', '_')
    if (!$readable) { $readable = 'branch' }
    if ($readable.Length -gt 64) { $readable = $readable.Substring(0, 64) }
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $digest = (($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($BranchName)) | ForEach-Object { $_.ToString('x2') }) -join '').Substring(0, 12)
    } finally {
        $sha.Dispose()
    }
    return "$readable-$digest"
}

function Resolve-VerifiedAndroidSdk([string]$ExplicitPath) {
    $originalHome = $env:ANDROID_HOME
    $originalSdkRoot = $env:ANDROID_SDK_ROOT
    $originalUserHome = $env:ANDROID_USER_HOME
    $candidates = @()
    if ($ExplicitPath) { $candidates += [pscustomobject]@{ Path = $ExplicitPath; Source = '-AndroidSdk' } }
    if ($originalHome) { $candidates += [pscustomobject]@{ Path = $originalHome; Source = 'ANDROID_HOME' } }
    if ($originalSdkRoot) { $candidates += [pscustomobject]@{ Path = $originalSdkRoot; Source = 'ANDROID_SDK_ROOT' } }
    $checks = @()
    $verified = $null
    foreach ($candidate in $candidates) {
        $entry = [ordered]@{
            Source = $candidate.Source
            Path = $candidate.Path
            Exists = $false
            Adb = $false
            AdbVersion = $null
            Platforms = $false
            BuildTools = $false
            SdkManager = $false
            OnD = $false
            Valid = $false
        }
        if ($candidate.Path -and (Test-Path -LiteralPath $candidate.Path)) {
            $resolved = (Resolve-Path -LiteralPath $candidate.Path).Path
            $entry.Path = $resolved
            $entry.Exists = $true
            $entry.OnD = ([IO.Path]::GetPathRoot($resolved) -eq 'D:\')
            $adbPath = Join-Path $resolved 'platform-tools\adb.exe'
            if (!(Test-Path -LiteralPath $adbPath)) { $adbPath = Join-Path $resolved 'platform-tools\adb' }
            if (Test-Path -LiteralPath $adbPath) {
                $entry.Adb = $true
                $adbOutput = @(& $adbPath version 2>$null)
                if ($LASTEXITCODE -eq 0 -and (($adbOutput -join ' ') -match 'Android Debug Bridge')) {
                    $entry.AdbVersion = (($adbOutput | Select-Object -First 1) -join '').Trim()
                }
            }
            $platformsPath = Join-Path $resolved 'platforms'
            if (Test-Path -LiteralPath $platformsPath) {
                $entry.Platforms = @(Get-ChildItem -LiteralPath $platformsPath -Directory -ErrorAction SilentlyContinue).Count -gt 0
            }
            $buildToolsPath = Join-Path $resolved 'build-tools'
            if (Test-Path -LiteralPath $buildToolsPath) {
                $entry.BuildTools = @(Get-ChildItem -LiteralPath $buildToolsPath -Directory -ErrorAction SilentlyContinue).Count -gt 0
            }
            $sdkManagerCandidates = @(
                (Join-Path $resolved 'cmdline-tools\latest\bin\sdkmanager.bat'),
                (Join-Path $resolved 'cmdline-tools\bin\sdkmanager.bat'),
                (Join-Path $resolved 'tools\bin\sdkmanager.bat'),
                (Join-Path $resolved 'cmdline-tools\latest\bin\sdkmanager')
            )
            $entry.SdkManager = @($sdkManagerCandidates | Where-Object { Test-Path -LiteralPath $_ }).Count -gt 0
            $entry.Valid = [bool]($entry.Exists -and $entry.OnD -and $entry.Adb -and $entry.AdbVersion -and $entry.Platforms -and $entry.BuildTools)
            if ($entry.Valid -and !$verified) { $verified = $entry }
        }
        $checks += [pscustomobject]$entry
    }
    return [pscustomobject]@{
        OriginalAndroidHome = $originalHome
        OriginalAndroidSdkRoot = $originalSdkRoot
        OriginalAndroidUserHome = $originalUserHome
        Verified = $verified
        Checks = $checks
    }
}

# Validate a scheduler-provided shared batch execution context. Accepted only when every binding
# matches the current repo/main; any missing field or mismatch rejects the context so the caller
# falls back to the original full C: guard scan.
function Resolve-ParallelExecutionContext([string]$ContextPathEnv, [string]$RunIdEnv, [string]$RepoRoot, [string]$MainSha) {
    $result = [ordered]@{
        Accepted = $false
        Reason = ''
        ContextVersion = $null
        RunId = ''
        SharedContextFile = [string]$ContextPathEnv
        Repo = ''
        MainSha = ''
        CreatedAt = $null
        SchedulerPid = $null
    }
    if ([string]::IsNullOrWhiteSpace($ContextPathEnv)) { $result.Reason = 'missing FUND_BOLL_LEDGER_PARALLEL_CONTEXT'; return [pscustomobject]$result }
    if ([string]::IsNullOrWhiteSpace($RunIdEnv)) { $result.Reason = 'missing FUND_BOLL_LEDGER_PARALLEL_RUN_ID'; return [pscustomobject]$result }
    if (![IO.Path]::IsPathRooted($ContextPathEnv)) { $result.Reason = "context path is not absolute: $ContextPathEnv"; return [pscustomobject]$result }
    $fullPath = ''
    try { $fullPath = [IO.Path]::GetFullPath($ContextPathEnv) } catch { $result.Reason = "context path invalid: $($_.Exception.Message)"; return [pscustomobject]$result }
    $result.SharedContextFile = $fullPath
    if ([IO.Path]::GetPathRoot($fullPath) -ne 'D:\') { $result.Reason = "context path must be on D: $fullPath"; return [pscustomobject]$result }
    if (!(Test-Path -LiteralPath $fullPath -PathType Leaf)) { $result.Reason = "context file missing: $fullPath"; return [pscustomobject]$result }
    $context = $null
    try { $context = [IO.File]::ReadAllText($fullPath, [Text.Encoding]::UTF8) | ConvertFrom-Json } catch { $result.Reason = "context JSON unreadable: $($_.Exception.Message)"; return [pscustomobject]$result }
    if ($null -eq $context -or $context -isnot [pscustomobject]) { $result.Reason = 'context JSON is not an object'; return [pscustomobject]$result }
    $missing = @()
    foreach ($field in @('contextVersion', 'runId', 'Repo', 'MainSha', 'CreatedAt', 'SchedulerPid')) {
        $prop = $context.PSObject.Properties[$field]
        if (!$prop -or $null -eq $prop.Value -or [string]::IsNullOrWhiteSpace([string]$prop.Value)) { $missing += $field }
    }
    if ($missing.Count -gt 0) { $result.Reason = "context missing fields: $($missing -join ',')"; return [pscustomobject]$result }
    $result.ContextVersion = $context.contextVersion
    $result.RunId = [string]$context.runId
    $result.Repo = [string]$context.Repo
    $result.MainSha = [string]$context.MainSha
    $result.CreatedAt = $context.CreatedAt
    $result.SchedulerPid = $context.SchedulerPid
    if ([string]$context.contextVersion -ne '1') { $result.Reason = "contextVersion mismatch: $($context.contextVersion)"; return [pscustomobject]$result }
    if ([string]$context.runId -ne $RunIdEnv) { $result.Reason = "runId mismatch: context=$($context.runId) env=$RunIdEnv"; return [pscustomobject]$result }
    $contextRepoFull = [string]$context.Repo
    try { $contextRepoFull = [IO.Path]::GetFullPath([string]$context.Repo).TrimEnd('\') } catch { $contextRepoFull = [string]$context.Repo }
    if ($contextRepoFull -ine $RepoRoot) { $result.Reason = "repo mismatch: context=$contextRepoFull current=$RepoRoot"; return [pscustomobject]$result }
    if ([string]$context.MainSha -ne $MainSha) { $result.Reason = "MainSha mismatch: context=$($context.MainSha) current=$MainSha"; return [pscustomobject]$result }
    $schedulerPidValue = 0
    if (![int]::TryParse([string]$context.SchedulerPid, [ref]$schedulerPidValue) -or $schedulerPidValue -le 0) { $result.Reason = "invalid SchedulerPid: $($context.SchedulerPid)"; return [pscustomobject]$result }
    $createdAtValid = $false
    try { $null = [datetimeoffset]::Parse([string]$context.CreatedAt); $createdAtValid = $true } catch { $createdAtValid = $false }
    if (!$createdAtValid) { $result.Reason = "invalid CreatedAt: $($context.CreatedAt)"; return [pscustomobject]$result }
    $result.Accepted = $true
    return [pscustomobject]$result
}

foreach ($pair in @(@($Repo, 'Repo'), @($WorktreeRoot, 'WorktreeRoot'), @($DataRoot, 'DataRoot'))) {
    if (!(Test-Path -LiteralPath $pair[0])) { throw "$($pair[1]) does not exist: $($pair[0])" }
    Assert-OnD ((Resolve-Path -LiteralPath $pair[0]).Path) $pair[1]
}

$repoRoot = (Resolve-Path -LiteralPath $Repo).Path.TrimEnd('\')
$wtRoot = (Resolve-Path -LiteralPath $WorktreeRoot).Path.TrimEnd('\')
$dataRoot = (Resolve-Path -LiteralPath $DataRoot).Path.TrimEnd('\')

$loc = (Get-Location).Path
$topOutput = @(& git -C $loc rev-parse --show-toplevel 2>$null)
if ($LASTEXITCODE -ne 0 -or $topOutput.Count -eq 0) { throw "Current directory is not a git worktree: $loc" }
$worktree = (Resolve-Path -LiteralPath $topOutput[0].Trim()).Path.TrimEnd('\')
Assert-OnD $worktree 'Worktree'
if ($worktree -ne $repoRoot -and !$worktree.StartsWith($wtRoot + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw "Worktree must be repo root or under $wtRoot : $worktree"
}

$branch = (@(& git -C $worktree branch --show-current 2>$null) -join '').Trim()
if ($LASTEXITCODE -ne 0 -or !$branch) { throw "Detached or invalid branch in $worktree" }

$mainSha = (@(& git -C $repoRoot rev-parse main 2>$null) -join '').Trim()
$originMainSha = (@(& git -C $repoRoot rev-parse origin/main 2>$null) -join '').Trim()
if ($LASTEXITCODE -ne 0 -or !$mainSha -or !$originMainSha) { throw "Cannot resolve main/origin/main in $repoRoot" }
if ($mainSha -ne $originMainSha) { throw "Local main ($mainSha) differs from origin/main ($originMainSha)" }
if ($ExpectedMainSha -and $mainSha -ne $ExpectedMainSha) {
    throw "Baseline mismatch: expected $ExpectedMainSha, actual $mainSha"
}

$headSha = (@(& git -C $worktree rev-parse HEAD 2>$null) -join '').Trim()
$statusLines = @(& git -C $worktree status --porcelain)
if ($statusLines.Count -gt 0 -and !$AllowDirty) {
    throw ("Worktree has unexpected modifications:`r`n" + ($statusLines -join "`r`n"))
}

# Refuse a second active job on the same worktree/branch, shared Cargo target, or overlapping files.
$jobsRoot = Join-Path $dataRoot 'jobs'
Assert-OnD $jobsRoot 'JobsRoot'
$safeBranch = Get-BranchStorageSlug $branch
$cargoTarget = Join-Path $dataRoot ('cargo-target\' + $safeBranch)
$cargoTargetNorm = [IO.Path]::GetFullPath($cargoTarget).TrimEnd('\')
$normalizedPlanned = @($PlannedFiles | ForEach-Object { ($_ -replace '\\', '/').Trim() } | Where-Object { $_ })
if (Test-Path -LiteralPath $jobsRoot) {
foreach ($jobEntry in @(Get-ChildItem -LiteralPath $jobsRoot -Directory -ErrorAction SilentlyContinue)) {
    $manifestPath = Join-Path $jobEntry.FullName 'manifest.json'
    if (!(Test-Path -LiteralPath $manifestPath)) {
        throw "Other job manifest missing (UNKNOWN): $($jobEntry.FullName)"
    }
    try { $other = [IO.File]::ReadAllText($manifestPath) | ConvertFrom-Json } catch {
        throw "Other job manifest unreadable (UNKNOWN): $($jobEntry.FullName) ($($_.Exception.Message))"
    }
    if ($null -eq $other -or $other -isnot [pscustomobject]) {
        throw "Other job manifest invalid object (UNKNOWN): $($jobEntry.FullName)"
    }
    $missingFields = @()
    foreach ($field in @('JobId', 'Status', 'Worktree', 'Branch')) {
        $prop = $other.PSObject.Properties[$field]
        if (!$prop -or [string]::IsNullOrWhiteSpace([string]$prop.Value)) { $missingFields += $field }
    }
    $otherCargo = ''
    if ($other.PSObject.Properties['Environment'] -and $other.Environment -and $other.Environment.PSObject.Properties['CARGO_TARGET_DIR']) {
        $otherCargo = [string]$other.Environment.CARGO_TARGET_DIR
    }
    if ([string]::IsNullOrWhiteSpace($otherCargo)) { $missingFields += 'Environment.CARGO_TARGET_DIR' }
    if ($missingFields.Count -gt 0) {
        throw "Other job manifest incomplete (UNKNOWN): $($jobEntry.FullName) missing=$($missingFields -join ',')"
    }
    if ($other.Status -ne 'active') {
        if ($other.Status -notin @('finished', 'cleanup_failed', 'finish_failed')) {
            throw "Other job manifest status unknown (UNKNOWN): $($jobEntry.FullName) status=$($other.Status)"
        }
        continue
    }
    if ($other.Worktree -ieq $worktree) { throw "Active job already exists for this worktree: $($other.JobId)" }
    if ($other.Branch -ieq $branch) { throw "Active job already exists for this branch: $($other.JobId)" }
    if ($otherCargo) {
        try { $otherCargoNorm = [IO.Path]::GetFullPath($otherCargo).TrimEnd('\') } catch { $otherCargoNorm = $otherCargo }
        if ($otherCargoNorm -ieq $cargoTargetNorm) { throw "Cargo target collision with active job $($other.JobId): $otherCargoNorm" }
    }
    $otherFiles = @($other.PlannedFiles | ForEach-Object { ($_ -replace '\\', '/').Trim() } | Where-Object { $_ })
    foreach ($file in $normalizedPlanned) {
        if ($otherFiles -contains $file) { throw "Planned file overlaps active job $($other.JobId): $file" }
    }
}
}

# Detect dirty files in other worktrees that overlap planned files.
# Coordinate with the scheduler's `git worktree add`: until that process finishes its checkout, the
# new worktree is already registered but reports all tracked files as deleted, which is not a real
# dirty change. The lock is an exclusive file handle, so it is released automatically on crash.
$worktreeInitLockPath = Join-Path $dataRoot 'worktree-init.lock'
$worktreeInitLockDeadline = (Get-Date).AddSeconds(120)
$worktreeInitLock = $null
while ($true) {
    try {
        $worktreeInitLock = [IO.File]::Open($worktreeInitLockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
        break
    } catch [System.IO.IOException] {
        if ((Get-Date) -ge $worktreeInitLockDeadline) { throw "Timed out waiting for worktree initialization lock: $worktreeInitLockPath" }
        Start-Sleep -Milliseconds 50
    } catch [System.UnauthorizedAccessException] {
        if ((Get-Date) -ge $worktreeInitLockDeadline) { throw "Timed out waiting for worktree initialization lock: $worktreeInitLockPath" }
        Start-Sleep -Milliseconds 50
    }
}
try {
    $wtOutput = @(& git -C $repoRoot worktree list --porcelain)
    $currentPath = ''
    foreach ($line in $wtOutput) {
        if ($line -like 'worktree *') { $currentPath = ($line.Substring(9).Trim() -replace '/', '\') }
        elseif ($line -like 'branch *' -and $currentPath -and $currentPath -ine $worktree) {
            $otherStatus = @(& git -C $currentPath status --porcelain 2>$null)
            foreach ($statusLine in $otherStatus) {
                if ($statusLine.Length -lt 4) { continue }
                $changed = ($statusLine.Substring(3).Trim() -replace '\\', '/')
                if ($changed -match ' -> ') { $changed = ($changed -split ' -> ')[-1] }
                foreach ($file in $normalizedPlanned) {
                    if ($changed -ieq $file) { throw "Planned file conflicts with dirty worktree $currentPath : $file" }
                }
            }
        }
    }
} finally {
    try { $worktreeInitLock.Dispose() } catch { }
}

if (!$JobId) { $JobId = (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + $safeBranch }
if ($JobId -notmatch '^[A-Za-z0-9._-]+$') { throw "Invalid JobId: $JobId" }
$jobDir = Join-Path $jobsRoot $JobId
if (Test-Path -LiteralPath $jobDir) { throw "Job directory already exists: $jobDir" }

$npmCache = Join-Path $dataRoot 'cache\npm'
$playwrightBrowsers = Join-Path $dataRoot 'cache\ms-playwright'
$cargoHome = 'D:\ProgramData\cargo'
$rustupHome = 'D:\ProgramData\rustup'
$androidUser = Join-Path $dataRoot 'android\user'
$gradleHome = Join-Path $dataRoot 'android\gradle'

# All read-only preflight checks run before any job/tmp/log directory is created.
foreach ($required in @($npmCache, $playwrightBrowsers, $cargoHome, $rustupHome)) {
    if (!(Test-Path -LiteralPath $required)) { throw "Required D drive location missing: $required" }
    Assert-OnD $required 'EnvironmentPath'
}
foreach ($existingEnvironmentPath in @($cargoTarget, $androidUser, $gradleHome)) {
    if (Test-Path -LiteralPath $existingEnvironmentPath) {
        Assert-OnD (Resolve-Path -LiteralPath $existingEnvironmentPath).Path 'EnvironmentPath'
    }
}
$androidSdkResolution = Resolve-VerifiedAndroidSdk $AndroidSdk
if ($androidSdkResolution.Verified) {
    $resolvedAndroidHome = $androidSdkResolution.Verified.Path
    $resolvedAndroidSdkRoot = $androidSdkResolution.Verified.Path
    $androidSdkStatus = 'VERIFIED'
} else {
    $resolvedAndroidHome = $null
    $resolvedAndroidSdkRoot = $null
    if (@($androidSdkResolution.Checks).Count -gt 0) { $androidSdkStatus = 'MISSING_INVALID_ENV' }
    else { $androidSdkStatus = 'MISSING' }
}
$androidAdbPath = Get-CommandPath 'adb.exe'
if (!$androidAdbPath) { $androidAdbPath = Get-CommandPath 'adb' }
$androidSdkManagerPath = Get-CommandPath 'sdkmanager.bat'
if (!$androidSdkManagerPath) { $androidSdkManagerPath = Get-CommandPath 'sdkmanager' }
$gradleCommandPath = Get-CommandPath 'gradle.bat'
if (!$gradleCommandPath) { $gradleCommandPath = Get-CommandPath 'gradle' }
$ownerProcess = Get-ProcessIdentity -ProcessId $PID

$tmpDir = Join-Path $jobDir 'tmp'
$logDir = Join-Path $jobDir 'logs'
$manifestPath = Join-Path $jobDir 'manifest.json'

# Verify every write-scope environment path lands on D before creating any job files.
# C: critical paths are snapshotted from the real file system as before/after evidence,
# not inferred from configuration; unreadable paths remain UNKNOWN.
$writeScopeAudit = @()
$writeScopeWarnings = @()
$writeScopeCandidates = @(
    [pscustomobject]@{ Name = 'TEMP'; Value = $tmpDir },
    [pscustomobject]@{ Name = 'TMP'; Value = $tmpDir },
    [pscustomobject]@{ Name = 'CLAUDE_CODE_TMPDIR'; Value = $tmpDir },
    [pscustomobject]@{ Name = 'npm_config_cache'; Value = $npmCache },
    [pscustomobject]@{ Name = 'PLAYWRIGHT_BROWSERS_PATH'; Value = $playwrightBrowsers },
    [pscustomobject]@{ Name = 'CARGO_HOME'; Value = $cargoHome },
    [pscustomobject]@{ Name = 'RUSTUP_HOME'; Value = $rustupHome },
    [pscustomobject]@{ Name = 'CARGO_TARGET_DIR'; Value = $cargoTarget },
    [pscustomobject]@{ Name = 'ANDROID_USER_HOME'; Value = $androidUser },
    [pscustomobject]@{ Name = 'GRADLE_USER_HOME'; Value = $gradleHome },
    [pscustomobject]@{ Name = 'GRADLE_OPTS'; Value = ('-Djava.io.tmpdir=' + $tmpDir) }
)
if ($resolvedAndroidHome) {
    $writeScopeCandidates += [pscustomobject]@{ Name = 'ANDROID_HOME'; Value = $resolvedAndroidHome }
    $writeScopeCandidates += [pscustomobject]@{ Name = 'ANDROID_SDK_ROOT'; Value = $resolvedAndroidSdkRoot }
}
foreach ($candidate in $writeScopeCandidates) {
    if ($candidate.Name -eq 'GRADLE_OPTS') {
        if (!$candidate.Value.StartsWith('-Djava.io.tmpdir=D:\', [StringComparison]::OrdinalIgnoreCase)) {
            throw "Write-scope path for GRADLE_OPTS must be on D: $($candidate.Value)"
        }
        $writeScopeAudit += [ordered]@{ Name = $candidate.Name; Value = $candidate.Value; OnD = $true }
        continue
    }
    $normalized = ''
    try { $normalized = [IO.Path]::GetFullPath([string]$candidate.Value) } catch { throw "Invalid write-scope path for $($candidate.Name): $($candidate.Value)" }
    $onD = ([IO.Path]::GetPathRoot($normalized) -eq 'D:\')
    $writeScopeAudit += [ordered]@{ Name = $candidate.Name; Value = $normalized; OnD = $onD }
    if (!$onD) { throw "Write-scope path for $($candidate.Name) must be on D: $normalized" }
}
$claudeConfigDir = [Environment]::GetEnvironmentVariable('CLAUDE_CONFIG_DIR', 'Process')
if ($claudeConfigDir) {
    $normalizedClaudeConfig = ''
    try { $normalizedClaudeConfig = [IO.Path]::GetFullPath($claudeConfigDir) } catch { $normalizedClaudeConfig = $claudeConfigDir }
    $claudeConfigOnD = ([IO.Path]::GetPathRoot($normalizedClaudeConfig) -eq 'D:\')
    $writeScopeAudit += [ordered]@{ Name = 'CLAUDE_CONFIG_DIR'; Value = $normalizedClaudeConfig; OnD = $claudeConfigOnD }
    if (!$claudeConfigOnD) {
        $writeScopeWarnings += "CLAUDE_CONFIG_DIR points outside D: $normalizedClaudeConfig (shared Claude config is excluded from any zero-write-C claim)"
    }
}
# Scheduler batch context reuse: only when the scheduler-provided process env vars are present.
# Verified context => skip this worker's C: guard baseline scan and record an explicit deferred
# marker; missing/invalid context => original full baseline scan path, never a silent bad reuse.
$parallelContextRecord = $null
$cDriveGuardDeferred = $false
$parallelContextEnvPath = [Environment]::GetEnvironmentVariable('FUND_BOLL_LEDGER_PARALLEL_CONTEXT', 'Process')
$parallelContextEnvRunId = [Environment]::GetEnvironmentVariable('FUND_BOLL_LEDGER_PARALLEL_RUN_ID', 'Process')
if (![string]::IsNullOrWhiteSpace($parallelContextEnvPath) -or ![string]::IsNullOrWhiteSpace($parallelContextEnvRunId)) {
    $parallelContextResolution = Resolve-ParallelExecutionContext -ContextPathEnv ([string]$parallelContextEnvPath) -RunIdEnv ([string]$parallelContextEnvRunId) -RepoRoot $repoRoot -MainSha $mainSha
    if ($parallelContextResolution.Accepted) {
        $cDriveGuardDeferred = $true
        $parallelContextRecord = [ordered]@{
            Accepted = $true
            ContextVersion = 1
            RunId = $parallelContextResolution.RunId
            SharedContextFile = $parallelContextResolution.SharedContextFile
            Repo = $parallelContextResolution.Repo
            MainSha = $parallelContextResolution.MainSha
            CreatedAt = $parallelContextResolution.CreatedAt
            SchedulerPid = $parallelContextResolution.SchedulerPid
            CDriveGuardDeferred = $true
            CDriveGuardDeferredReason = 'deferred_to_scheduler_batch_audit: verified scheduler batch context; C: guard baseline/after captured once by run-parallel-delivery.ps1'
        }
    } else {
        $parallelContextRecord = [ordered]@{
            Accepted = $false
            ContextVersion = $parallelContextResolution.ContextVersion
            RunId = $parallelContextResolution.RunId
            SharedContextFile = $parallelContextResolution.SharedContextFile
            CDriveGuardDeferred = $false
            Reason = $parallelContextResolution.Reason
        }
        $writeScopeWarnings += "Parallel context rejected; fell back to full C: guard scan: $($parallelContextResolution.Reason)"
    }
}

$cDriveBaseline = $null
if (!$cDriveGuardDeferred) {
    try { $cDriveBaseline = Get-CDriveGuardSnapshot } catch {
        $writeScopeWarnings += "C: drive baseline snapshot failed: $($_.Exception.Message)"
    }
}
$cDriveBaselineCapturedAt = $null
if ($null -ne $cDriveBaseline) { $cDriveBaselineCapturedAt = $cDriveBaseline.CapturedAt }
$cDriveGuardManifest = [ordered]@{
    BaselineCapturedAt = $cDriveBaselineCapturedAt
    Before = $cDriveBaseline
}
if ($cDriveGuardDeferred) {
    $cDriveGuardManifest['Status'] = 'deferred'
    $cDriveGuardManifest['Deferred'] = $true
    $cDriveGuardManifest['DeferredReason'] = 'deferred_to_scheduler_batch_audit: scheduler batch context captured the batch-level C: guard baseline/after'
    $cDriveGuardManifest['Scope'] = 'scheduler_batch'
}

$createdJobDir = $false
$createdJobDirPath = ''
$initChildProcessStarted = $false
try {
    if (!(Test-Path -LiteralPath $jobsRoot)) { New-Item -ItemType Directory -Force -Path $jobsRoot -ErrorAction Stop | Out-Null }
    $jobsRootResolved = (Resolve-Path -LiteralPath $jobsRoot).Path.TrimEnd('\')
    Assert-OnD $jobsRootResolved 'JobsRoot'
    if (Test-Path -LiteralPath $jobDir) { throw "Job directory already exists: $jobDir" }
    New-Item -ItemType Directory -Path $jobDir -ErrorAction Stop | Out-Null
    $createdJobDir = $true
    $createdJobDirPath = (Resolve-Path -LiteralPath $jobDir).Path.TrimEnd('\')
    $expectedCreatedJobDir = [IO.Path]::GetFullPath((Join-Path $jobsRootResolved $JobId)).TrimEnd('\')
    if ($createdJobDirPath -ine $expectedCreatedJobDir -or !$createdJobDirPath.StartsWith($jobsRootResolved + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw "Job directory path verification failed: $createdJobDirPath (expected $expectedCreatedJobDir)"
    }
    New-Item -ItemType Directory -Force -Path $tmpDir -ErrorAction Stop | Out-Null
    New-Item -ItemType Directory -Force -Path $logDir -ErrorAction Stop | Out-Null
    $tmpDirResolved = (Resolve-Path -LiteralPath $tmpDir).Path.TrimEnd('\')
    Assert-OnD $tmpDirResolved 'JobTemp'

    $env:TEMP = $tmpDirResolved
    $env:TMP = $env:TEMP
    $env:CLAUDE_CODE_TMPDIR = $env:TEMP
    $env:FUND_BOLL_LEDGER_JOB_DIR = $jobDir
    $env:npm_config_cache = $npmCache
    $env:PLAYWRIGHT_BROWSERS_PATH = $playwrightBrowsers
    $env:CARGO_HOME = $cargoHome
    $env:RUSTUP_HOME = $rustupHome
    $env:CARGO_TARGET_DIR = $cargoTarget
    $env:ANDROID_HOME = $resolvedAndroidHome
    $env:ANDROID_SDK_ROOT = $resolvedAndroidSdkRoot
    $env:ANDROID_USER_HOME = $androidUser
    $env:GRADLE_USER_HOME = $gradleHome
    $env:GRADLE_OPTS = '-Djava.io.tmpdir=' + $env:TEMP

    $startedAt = (Get-Date).ToString('o')
    $manifest = [ordered]@{
        Task = $Task
        JobId = $JobId
        Status = 'active'
        OwnerPid = $PID
        OwnerProcess = $ownerProcess
        StartedAt = $startedAt
        EndedAt = $null
        Repo = $repoRoot
        Worktree = $worktree
        Branch = $branch
        HeadSha = $headSha
        BaseMainSha = $mainSha
        PlannedFiles = $normalizedPlanned
        PreserveWorktreeOnFinish = [bool]$PreserveWorktreeOnFinish
        Command = $Command
        CommandExitCode = $null
        ClaudeExitCode = $null
        ClaudeLaunchAttempted = $false
        ClaudePid = $null
        ClaudeProcess = $null
        ClaudeEndedAt = $null
        CommandLaunchAttempted = $false
        CommandPid = $null
        CommandProcess = $null
        FinishError = $null
        LogFile = $null
        TempDir = $env:TEMP
        Environment = [ordered]@{
            TEMP = $env:TEMP
            TMP = $env:TMP
            CLAUDE_CODE_TMPDIR = $env:CLAUDE_CODE_TMPDIR
            npm_config_cache = $env:npm_config_cache
            PLAYWRIGHT_BROWSERS_PATH = $env:PLAYWRIGHT_BROWSERS_PATH
            CARGO_HOME = $env:CARGO_HOME
            RUSTUP_HOME = $env:RUSTUP_HOME
            CARGO_TARGET_DIR = $env:CARGO_TARGET_DIR
            ANDROID_HOME = $env:ANDROID_HOME
            ANDROID_SDK_ROOT = $env:ANDROID_SDK_ROOT
            ANDROID_USER_HOME = $env:ANDROID_USER_HOME
            GRADLE_USER_HOME = $env:GRADLE_USER_HOME
            GRADLE_OPTS = $env:GRADLE_OPTS
        }
        Android = [ordered]@{
            SdkStatus = $androidSdkStatus
            AndroidHome = $env:ANDROID_HOME
            AndroidSdkRoot = $env:ANDROID_SDK_ROOT
            OriginalAndroidHome = $androidSdkResolution.OriginalAndroidHome
            OriginalAndroidSdkRoot = $androidSdkResolution.OriginalAndroidSdkRoot
            OriginalAndroidUserHome = $androidSdkResolution.OriginalAndroidUserHome
            AndroidUserHome = $env:ANDROID_USER_HOME
            GradleUserHome = $env:GRADLE_USER_HOME
            AdbCommandPath = $androidAdbPath
            SdkManagerCommandPath = $androidSdkManagerPath
            GradleCommandPath = $gradleCommandPath
            CandidatesChecked = @($androidSdkResolution.Checks)
            Note = 'Only an explicitly supplied or already configured D: Windows SDK with adb.exe, platforms and build-tools is accepted; C: paths and sdk-linux are rejected as project SDKs.'
        }
        WriteScopeEnv = @($writeScopeAudit)
        WriteScopeWarnings = @($writeScopeWarnings)
        CDriveGuard = $cDriveGuardManifest
        WriteScopeNote = 'Known project temp/build/cache paths are directed to D; shared C tool caches (Tauri NSIS, shared Claude config, global CLI installs) are retained and excluded from any zero-write-C claim.'
    }
    if ($null -ne $parallelContextRecord) { $manifest['ParallelContext'] = $parallelContextRecord }
    Write-JsonFile $manifestPath $manifest

    foreach ($created in @($cargoTarget, $androidUser, $gradleHome)) {
        if (!(Test-Path -LiteralPath $created)) { New-Item -ItemType Directory -Force -Path $created -ErrorAction Stop | Out-Null }
        Assert-OnD (Resolve-Path -LiteralPath $created -ErrorAction Stop).Path 'EnvironmentPath'
    }
} catch {
    $initializationError = $_
    $rollbackStatus = 'kept'
    $rollbackReason = 'jobDir was not created'
    if ($createdJobDir) {
        $rollbackStatus = 'kept'
        $rollbackReason = 'rollback conditions not met'
        try {
            $jobsRootResolved = (Resolve-Path -LiteralPath $jobsRoot).Path.TrimEnd('\')
            $expectedJobDir = [IO.Path]::GetFullPath((Join-Path $jobsRootResolved $JobId)).TrimEnd('\')
            $targetItem = Get-Item -LiteralPath $createdJobDirPath -Force -ErrorAction Stop
            $pathOk = ($createdJobDirPath -ieq $expectedJobDir) -and
                $createdJobDirPath.StartsWith($jobsRootResolved + '\', [StringComparison]::OrdinalIgnoreCase) -and
                ([IO.Path]::GetPathRoot($createdJobDirPath) -eq 'D:\') -and
                ($targetItem -is [IO.DirectoryInfo]) -and
                !($targetItem.Attributes -band [IO.FileAttributes]::ReparsePoint)
            $manifestOk = $false
            $launchOk = $false
            if ($pathOk -and (Test-Path -LiteralPath $manifestPath)) {
                try {
                    $rollbackManifest = [IO.File]::ReadAllText($manifestPath) | ConvertFrom-Json
                    if ($null -ne $rollbackManifest -and $rollbackManifest -is [pscustomobject]) {
                        $manifestOk = ([string]$rollbackManifest.OwnerPid -eq [string]$PID) -and ([string]$rollbackManifest.JobId -eq [string]$JobId)
                        $claudeAttempt = $true
                        $commandAttempt = $true
                        if ($rollbackManifest.PSObject.Properties['ClaudeLaunchAttempted']) { $claudeAttempt = [bool]$rollbackManifest.ClaudeLaunchAttempted }
                        if ($rollbackManifest.PSObject.Properties['CommandLaunchAttempted']) { $commandAttempt = [bool]$rollbackManifest.CommandLaunchAttempted }
                        $claudePidValue = $null
                        if ($rollbackManifest.PSObject.Properties['ClaudePid']) { $claudePidValue = $rollbackManifest.ClaudePid }
                        $commandPidValue = $null
                        if ($rollbackManifest.PSObject.Properties['CommandPid']) { $commandPidValue = $rollbackManifest.CommandPid }
                        $launchOk = (-not $claudeAttempt) -and (-not $commandAttempt) -and ($null -eq $claudePidValue) -and ($null -eq $commandPidValue) -and (-not $initChildProcessStarted)
                    }
                } catch {
                    $manifestOk = $false
                    $launchOk = $false
                }
            }
            if ($pathOk -and $manifestOk -and $launchOk) {
                Remove-Item -LiteralPath $createdJobDirPath -Recurse -Force -ErrorAction Stop
                if (Test-Path -LiteralPath $createdJobDirPath) { throw 'jobDir still exists after rollback removal' }
                $rollbackStatus = 'removed'
                $rollbackReason = 'own new jobDir removed before any launch; preflight/init failed'
            } elseif (!$pathOk) {
                $rollbackReason = 'target path does not strictly match created jobDir under D jobs root'
            } elseif (!$manifestOk) {
                $rollbackReason = 'manifest missing/unreadable or not owned by current process'
            } else {
                $rollbackReason = 'launch attempted or child process state unknown'
            }
        } catch {
            $rollbackStatus = 'kept'
            $rollbackReason = "rollback failed: $($_.Exception.Message)"
        }
    }
    throw (New-Object System.Exception("Initialization failed: $($initializationError.Exception.Message); jobDir rollback=$rollbackStatus ($rollbackReason)", $initializationError.Exception))
}

Write-Host "Job: $JobId"
Write-Host "Task: $Task"
Write-Host "Worktree: $worktree"
Write-Host "Branch: $branch @ $headSha"
Write-Host "Main: $mainSha"
if ($cDriveGuardDeferred) { Write-Host "Parallel context: deferred C: guard (runId=$($parallelContextRecord.RunId))" }
elseif ($null -ne $parallelContextRecord) { Write-Host "Parallel context: rejected, full C: guard scan used ($($parallelContextRecord.Reason))" }
Write-Host "Temp: $($env:TEMP)"
Write-Host "Cargo target: $($env:CARGO_TARGET_DIR)"

if ($Command) {
    $logFile = Join-Path $logDir 'command.log'
    $manifest.LogFile = $logFile
    Write-JsonFile $manifestPath $manifest
    $stdoutFile = Join-Path $logDir 'command.stdout.log'
    $stderrFile = Join-Path $logDir 'command.stderr.log'
    $wrappedCommand = '(' + $Command + ') > "' + $stdoutFile + '" 2> "' + $stderrFile + '"'
    $manifest.CommandLaunchAttempted = $true
    Write-JsonFile $manifestPath $manifest
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $env:ComSpec
    $psi.Arguments = '/d /s /c "' + $wrappedCommand + '"'
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $false
    $commandProcess = $null
    $commandExit = $null
    $launchError = $null
    $logError = $null
    $runError = $null
    $finishResult = $null
    $finishScript = Join-Path $PSScriptRoot 'finish-task.ps1'
    try {
        try {
            $commandProcess = [System.Diagnostics.Process]::Start($psi)
        } catch {
            $launchError = $_.Exception.Message
            $manifest['CommandLaunchError'] = $launchError
            Write-JsonFile $manifestPath $manifest
        }
        if (!$launchError) {
            $manifest['CommandPid'] = $commandProcess.Id
            $manifest['CommandProcess'] = Get-ProcessIdentity -ProcessId $commandProcess.Id
            Write-JsonFile $manifestPath $manifest
            try {
                $commandProcess.WaitForExit()
                $commandExit = $commandProcess.ExitCode
            } catch {
                $runError = $_.Exception.Message
                $manifest['CommandExecutionError'] = $runError
                $commandExit = 1
            }
            $manifest['CommandExitCode'] = $commandExit
            $manifest['CommandEndedAt'] = (Get-Date).ToString('o')
            Write-JsonFile $manifestPath $manifest
            try {
                $parts = @()
                if (Test-Path -LiteralPath $stdoutFile) { $parts += [IO.File]::ReadAllText($stdoutFile, [Text.Encoding]::UTF8) }
                if (Test-Path -LiteralPath $stderrFile) { $parts += [IO.File]::ReadAllText($stderrFile, [Text.Encoding]::UTF8) }
                $logText = ($parts -join "`r`n").TrimEnd()
                $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
                [IO.File]::WriteAllText($logFile, $logText + "`r`n", $utf8NoBom)
                if ($logText) { Write-Host $logText }
            } catch {
                $logError = $_.Exception.Message
                $manifest['CommandLogError'] = $logError
                Write-JsonFile $manifestPath $manifest
            }
        }
    } catch {
        $runError = $_.Exception.Message
        $manifest['CommandExecutionError'] = $runError
        try { Write-JsonFile $manifestPath $manifest } catch { }
    } finally {
        if ($null -eq $commandExit) { $commandExit = 1 }
        $launchResult = ''
        if ($launchError) { $launchResult = 'CommandLaunchError' }
        $finishResult = Invoke-JobFinish -FinishScript $finishScript -JobId $JobId -Repo $repoRoot -WorktreeRoot $wtRoot -DataRoot $dataRoot -Manifest $manifest -ManifestPath $manifestPath -Result $launchResult
    }
    $finishFailed = [bool]$finishResult.Failed
    $finalManifest = $finishResult.FinalManifest
    $finalExit = 0
    if ($commandExit -ne 0) { $finalExit = [int]$commandExit }
    elseif ($launchError -or $logError -or $runError -or $finishFailed -or $finalManifest.Status -ne 'finished') { $finalExit = 1 }
    if ($MyInvocation.InvocationName -eq '.') {
        $global:LASTEXITCODE = $finalExit
        return
    }
    exit $finalExit
}

if ($InteractiveClaude) {
    $lifecycleLog = Join-Path $logDir 'lifecycle.log'
    $manifest.LogFile = $lifecycleLog
    Write-JsonFile $manifestPath $manifest
    Write-Host "JOB_STARTED $JobId"
    $claudeExit = $null
    $launchError = $null
    $finishResult = $null
    $finishScript = Join-Path $PSScriptRoot 'finish-task.ps1'
    try {
        $claudeInfo = $null
        if ($ClaudeCommand) {
            if (Test-Path -LiteralPath $ClaudeCommand) {
                $claudePath = (Resolve-Path -LiteralPath $ClaudeCommand).Path
                $claudeInfo = [pscustomobject]@{ Source = $claudePath }
            } else {
                $claudeInfo = Get-Command $ClaudeCommand -ErrorAction SilentlyContinue
            }
        } else {
            $claudeInfo = Get-Command claude -ErrorAction SilentlyContinue
        }
        if (!$claudeInfo) {
            $claudeExit = 127
            $launchError = 'claude command not found in PATH'
            Append-LifecycleLog $lifecycleLog "Launch failed: $launchError"
        } else {
            $claudePath = [string]$claudeInfo.Source
            $effectiveClaudeArgs = @($ClaudeArgs)
            if ($ClaudePromptFile) {
                if (!(Test-Path -LiteralPath $ClaudePromptFile)) { throw "ClaudePromptFile not found: $ClaudePromptFile" }
                $effectiveClaudeArgs += @('-p', ('Read and execute the task instructions in this file: ' + $ClaudePromptFile))
            }
            $argText = $effectiveClaudeArgs -join ' '
            Append-LifecycleLog $lifecycleLog "Starting Claude Code: $claudePath $argText"
            Write-Host "Launching Claude Code (interactive, inherited terminal): $claudePath"
            $manifest.ClaudeLaunchAttempted = $true
            Write-JsonFile $manifestPath $manifest
            $psi = New-Object System.Diagnostics.ProcessStartInfo
            $psi.UseShellExecute = $false
            $psi.CreateNoWindow = $false
            $quoted = @($effectiveClaudeArgs | ForEach-Object {
                if ($_ -match '\s') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ }
            }) -join ' '
            if ($claudePath -match '\.ps1$') {
                # Run .ps1 wrappers as a real child process so ClaudePid/ClaudeProcess record the
                # actual worker process (inline & kept ClaudePid null in production manifests).
                $psi.FileName = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
                $inner = '-NoProfile -ExecutionPolicy Bypass -File "' + $claudePath + '"' + $(if ($quoted) { ' ' + $quoted } else { '' })
                $psi.Arguments = $inner
            } elseif ($claudePath -match '\.(cmd|bat)$') {
                $psi.FileName = $env:ComSpec
                $inner = '"' + $claudePath + '"' + $(if ($quoted) { ' ' + $quoted } else { '' })
                $psi.Arguments = '/d /s /c "' + $inner + '"'
            } else {
                $psi.FileName = $claudePath
                $psi.Arguments = $quoted
            }
            $process = [System.Diagnostics.Process]::Start($psi)
            $manifest.ClaudePid = $process.Id
            $manifest.ClaudeProcess = Get-ProcessIdentity -ProcessId $process.Id
            Write-JsonFile $manifestPath $manifest
            $process.WaitForExit()
            $claudeExit = $process.ExitCode
        }
    } catch {
        if ($null -eq $claudeExit) { $claudeExit = 1 }
        $launchError = $_.Exception.Message
    } finally {
        if ($null -eq $claudeExit) { $claudeExit = 1 }
        $manifest.ClaudeExitCode = $claudeExit
        $manifest.ClaudeEndedAt = (Get-Date).ToString('o')
        if ($launchError) { $manifest['ClaudeLaunchError'] = $launchError }
        Write-JsonFile $manifestPath $manifest
        Append-LifecycleLog $lifecycleLog ("Claude exit code: $claudeExit" + $(if ($launchError) { "; error: $launchError" } else { '' }))
        try {
            $finishResult = Invoke-JobFinish -FinishScript $finishScript -JobId $JobId -Repo $repoRoot -WorktreeRoot $wtRoot -DataRoot $dataRoot -Manifest $manifest -ManifestPath $manifestPath
        } catch {
            $finishResult = [pscustomobject]@{ Failed = $true; Error = $_.Exception.Message; FinalManifest = $manifest }
        }
        if ($finishResult.Failed) {
            Append-LifecycleLog $lifecycleLog "Finish failed: $($finishResult.Error)"
        } else {
            Append-LifecycleLog $lifecycleLog "Finish completed: Status=$($finishResult.FinalManifest.Status)"
        }
    }
    $finishFailed = [bool]$finishResult.Failed
    $finalManifest = $finishResult.FinalManifest
    $finalExit = 0
    if ($claudeExit -ne 0) { $finalExit = $claudeExit }
    elseif ($finishFailed -or $finalManifest.Status -ne 'finished') { $finalExit = 1 }
    if ($MyInvocation.InvocationName -eq '.') {
        $global:LASTEXITCODE = $finalExit
        return
    }
    exit $finalExit
}

Write-Host "JOB_STARTED $JobId"
