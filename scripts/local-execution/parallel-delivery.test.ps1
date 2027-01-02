$ErrorActionPreference = 'Stop'

$schedulerPath = Join-Path $PSScriptRoot 'run-parallel-delivery.ps1'
if (!(Test-Path -LiteralPath $schedulerPath)) { throw "scheduler missing: $schedulerPath" }
$startTaskPath = Join-Path $PSScriptRoot 'start-task.ps1'
if (!(Test-Path -LiteralPath $startTaskPath)) { throw "start-task missing: $startTaskPath" }

$baseDir = Join-Path 'D:\fund-boll-ledger-data\local-execution-tests' ('parallel-run-' + [guid]::NewGuid().ToString('N'))
$repoDir = Join-Path $baseDir 'repo'
$remoteDir = Join-Path $baseDir 'remotes\github.com\test-owner\test-repo.git'
$plainRemoteDir = Join-Path $baseDir 'plain-remote.git'
$wtRoot = Join-Path $baseDir 'worktrees'
$dataRoot = Join-Path $baseDir 'data'
$fakeDir = Join-Path $baseDir 'fake'
$fakeBinDir = Join-Path $baseDir 'bin'
$traceFile = Join-Path $baseDir 'trace.log'
$ghTraceFile = Join-Path $baseDir 'gh-calls.log'
$realGitPath = (Get-Command git -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$createdGlobalDirs = @()
$savedEnvironment = @{}
$script:checks = [ordered]@{}
$script:failures = @()
$script:runRecords = @()

function Invoke-Checked([string]$FilePath, [string[]]$Arguments) {
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = @(& $FilePath @Arguments 2>&1 | ForEach-Object { [string]$_ })
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previous
    }
    if ($code -ne 0) { throw "$FilePath failed with exit $code`: $($output -join ' ')" }
    return ($output -join "`n").Trim()
}

function Assert-True([bool]$Condition, [string]$Message) {
    if (!$Condition) { throw $Message }
}

function Get-Prop([object]$Object, [string]$Name) {
    if ($null -eq $Object) { return $null }
    $prop = $Object.PSObject.Properties[$Name]
    if ($prop) { return $prop.Value }
    return $null
}

function Check([string]$Name, [bool]$Condition, [string]$Message) {
    $script:checks[$Name] = $Condition
    if (!$Condition) { $script:failures += "$Name`: $Message" }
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

function Get-TraceLines {
    if (!(Test-Path -LiteralPath $traceFile)) { return @() }
    return @(Get-Content -LiteralPath $traceFile | Where-Object { $_.Trim() })
}

function Test-GitRef([string]$BranchName) {
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $null = & git -C $repoDir rev-parse --verify --quiet ("refs/heads/" + $BranchName) 2>$null
        return ($LASTEXITCODE -eq 0)
    } finally {
        $ErrorActionPreference = $previous
    }
}

function Get-BranchHead([string]$BranchName) {
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $out = @(& git -C $repoDir rev-parse --verify --quiet ("refs/heads/" + $BranchName) 2>$null)
        if ($LASTEXITCODE -ne 0) { return '' }
        return (($out -join '') -replace '\s', '')
    } finally {
        $ErrorActionPreference = $previous
    }
}

function Test-CommitExists([string]$Sha) {
    if (!$Sha) { return $false }
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $null = & git -C $repoDir cat-file -e ($Sha + '^{commit}') 2>$null
        return ($LASTEXITCODE -eq 0)
    } finally {
        $ErrorActionPreference = $previous
    }
}

function Invoke-SchedulerRun([string]$Name, [object[]]$Tasks, [string[]]$ExtraArgs = @(), [hashtable]$EnvOverrides = @{}) {
    $tasksPath = Join-Path $baseDir ("tasks-$Name.json")
    $tasksJson = ConvertTo-Json -InputObject @($Tasks) -Depth 8
    [IO.File]::WriteAllText($tasksPath, $tasksJson + "`r`n", (New-Object System.Text.UTF8Encoding($false)))
    $existing = @{}
    foreach ($f in @(Get-ChildItem -LiteralPath (Join-Path $dataRoot 'parallel-delivery') -Recurse -Filter 'summary.json' -File -ErrorAction SilentlyContinue)) {
        $existing[$f.FullName] = $true
    }
    $saved = @{}
    foreach ($key in $EnvOverrides.Keys) {
        $saved[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
        [Environment]::SetEnvironmentVariable($key, [string]$EnvOverrides[$key], 'Process')
    }
    $schedulerArgs = @(
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $schedulerPath,
        '-TasksPath', $tasksPath,
        '-Repo', $repoDir,
        '-WorktreeRoot', $wtRoot,
        '-DataRoot', $dataRoot,
        '-ExpectedMainSha', $script:mainSha,
        '-ClaudeExecutable', $script:fakeClaudePath
    ) + $ExtraArgs
    $startedAt = Get-Date
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = @(& powershell.exe @schedulerArgs 2>&1 | ForEach-Object { [string]$_ })
        $exitCode = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previous
        foreach ($key in $saved.Keys) {
            [Environment]::SetEnvironmentVariable($key, $saved[$key], 'Process')
        }
    }
    $elapsed = ((Get-Date) - $startedAt).TotalSeconds
    $newSummaries = @(Get-ChildItem -LiteralPath (Join-Path $dataRoot 'parallel-delivery') -Recurse -Filter 'summary.json' -File -ErrorAction SilentlyContinue | Where-Object { !$existing.ContainsKey($_.FullName) } | Sort-Object LastWriteTime -Descending)
    if ($newSummaries.Count -eq 0) {
        throw "summary.json missing for run $Name; scheduler exit=$exitCode output=$($output -join ' | ')"
    }
    $summary = [IO.File]::ReadAllText($newSummaries[0].FullName, [Text.Encoding]::UTF8) | ConvertFrom-Json
    $byId = @{}
    foreach ($task in @($summary.Tasks)) { $byId[[string]$task.Id] = $task }
    $record = [ordered]@{
        name = $Name
        exitCode = $exitCode
        elapsedSeconds = [Math]::Round($elapsed, 3)
        summaryPath = $newSummaries[0].FullName
        openPrStatus = [string]$summary.OpenPrQuery.Status
        openPrReason = [string]$summary.OpenPrQuery.Reason
        taskCount = @($summary.Tasks).Count
    }
    $script:runRecords += [pscustomobject]$record
    return [pscustomobject]@{
        Name = $Name
        ExitCode = $exitCode
        Elapsed = $elapsed
        Output = $output
        Summary = $summary
        SummaryPath = $newSummaries[0].FullName
        ById = $byId
    }
}

function Invoke-SchedulerProbe([string[]]$ProbeArgs, [hashtable]$EnvOverrides = @{}) {
    $tasksPath = Join-Path $baseDir 'tasks-probe.json'
    if (!(Test-Path -LiteralPath $tasksPath)) {
        [IO.File]::WriteAllText($tasksPath, "{`"tasks`":[]}`r`n", (New-Object System.Text.UTF8Encoding($false)))
    }
    $saved = @{}
    foreach ($key in $EnvOverrides.Keys) {
        $saved[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
        [Environment]::SetEnvironmentVariable($key, [string]$EnvOverrides[$key], 'Process')
    }
    $probeArgs = @(
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $schedulerPath,
        '-TasksPath', $tasksPath,
        '-Repo', $repoDir,
        '-WorktreeRoot', $wtRoot,
        '-DataRoot', $dataRoot
    ) + $ProbeArgs
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = @(& powershell.exe @probeArgs 2>&1 | ForEach-Object { [string]$_ })
        $exitCode = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previous
        foreach ($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key], 'Process') }
    }
    $text = ($output -join "`n").Trim()
    $parsed = $null
    try { $parsed = $text | ConvertFrom-Json } catch { $parsed = $null }
    return [pscustomobject]@{ ExitCode = $exitCode; Output = $text; Parsed = $parsed }
}

function Invoke-ConcurrencyProbeWithLedger([string]$LedgerPath, [double]$AvailableMemoryMB, [hashtable]$ExtraEnv = @{}) {
    $envMap = @{
        FUND_BOLL_LEDGER_MEMORY_SAMPLES_PATH = $LedgerPath
        FUND_BOLL_LEDGER_AVAILABLE_MEMORY_MB_OVERRIDE = [string]$AvailableMemoryMB
    }
    foreach ($key in $ExtraEnv.Keys) { $envMap[$key] = $ExtraEnv[$key] }
    return Invoke-SchedulerProbe -ProbeArgs @('-ConcurrencyProbe') -EnvOverrides $envMap
}

function New-TestMemoryRecord([datetimeoffset]$RecordedAt, [long]$RootPeakBytes, [long]$ChildPeakBytes, [hashtable]$Overrides = @{}) {
    $rootTicks = '639000000000000100'
    $childTicks = '639000000000000101'
    $stamp = $RecordedAt.ToString('o')
    $processes = @(
        [ordered]@{ Pid = 4100; CreationTicks = $rootTicks; Name = 'powershell.exe'; ParentPid = 1; FirstSeen = $stamp; LastSeen = $stamp; PeakWorkingSetBytes = $RootPeakBytes; MaxObservedWorkingSetBytes = $RootPeakBytes; Exited = $false; ExitedAt = $null },
        [ordered]@{ Pid = 4101; CreationTicks = $childTicks; Name = 'claude.exe'; ParentPid = 4100; FirstSeen = $stamp; LastSeen = $stamp; PeakWorkingSetBytes = $ChildPeakBytes; MaxObservedWorkingSetBytes = $ChildPeakBytes; Exited = $false; ExitedAt = $null }
    )
    $record = [ordered]@{
        SchemaVersion = 1
        RecordedAt = $stamp
        RunId = 'fixture-run'
        TaskId = 'fixture-worker'
        Attempt = 1
        WorkerPid = 4100
        WorkerCreationTicks = $rootTicks
        StartedAt = $stamp
        EndedAt = $stamp
        FirstSampleAt = $stamp
        LastSampleAt = $stamp
        SampleCount = 5
        ProcessCount = 2
        RootProcessPresent = $true
        ClaudeProcessCount = 1
        TreePeakBytes = [long]($RootPeakBytes + $ChildPeakBytes)
        TreePeakMB = [Math]::Round((($RootPeakBytes + $ChildPeakBytes) / 1MB), 3)
        TreeWorkingSetPeakBytes = [long]($RootPeakBytes + $ChildPeakBytes)
        SamplingErrors = @()
        IdentityMismatches = @()
        DuplicateExcludedPids = @()
        Processes = $processes
    }
    foreach ($key in $Overrides.Keys) { $record[$key] = $Overrides[$key] }
    return $record
}

function Write-TestLedger([string]$FileName, [object[]]$Records) {
    $path = Join-Path $baseDir $FileName
    $lines = @()
    foreach ($record in $Records) {
        if ($record -is [string]) { $lines += $record } else { $lines += ($record | ConvertTo-Json -Depth 8 -Compress) }
    }
    [IO.File]::WriteAllText($path, (($lines -join "`n") + "`n"), (New-Object System.Text.UTF8Encoding($false)))
    return $path
}

try {
    New-Item -ItemType Directory -Force -Path $baseDir, $remoteDir, $plainRemoteDir, $wtRoot, $fakeDir, $fakeBinDir, (Join-Path $dataRoot 'cache\npm'), (Join-Path $dataRoot 'cache\ms-playwright') | Out-Null
    foreach ($globalDir in @('D:\ProgramData\cargo', 'D:\ProgramData\rustup')) {
        if (!(Test-Path -LiteralPath $globalDir)) {
            New-Item -ItemType Directory -Force -Path $globalDir | Out-Null
            $createdGlobalDirs += $globalDir
        }
    }

    $remoteUrl = $remoteDir -replace '\\', '/'
    $plainRemoteUrl = $plainRemoteDir -replace '\\', '/'
    Assert-True ($remoteUrl -match 'github\.com/') "test remote URL must look like a GitHub remote: $remoteUrl"

    Invoke-Checked 'git' @('init', $repoDir) | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'symbolic-ref', 'HEAD', 'refs/heads/main') | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'config', 'user.email', 'parallel-test@example.invalid') | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'config', 'user.name', 'Parallel Test') | Out-Null
    [IO.File]::WriteAllText((Join-Path $repoDir 'README.md'), "parallel delivery test`n", (New-Object System.Text.UTF8Encoding($false)))
    New-Item -ItemType Directory -Force -Path (Join-Path $repoDir 'src') | Out-Null
    [IO.File]::WriteAllText((Join-Path $repoDir 'src\race-shared.ts'), "export const shared = true;`n", (New-Object System.Text.UTF8Encoding($false)))
    Invoke-Checked 'git' @('-C', $repoDir, 'add', 'README.md', 'src/race-shared.ts') | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'commit', '-m', 'init') | Out-Null
    Invoke-Checked 'git' @('init', '--bare', $remoteDir) | Out-Null
    Invoke-Checked 'git' @('init', '--bare', $plainRemoteDir) | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'remote', 'add', 'origin', $remoteUrl) | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'push', '-u', 'origin', 'main') | Out-Null
    $mainSha = (Invoke-Checked 'git' @('-C', $repoDir, 'rev-parse', 'main')).Trim()
    $script:mainSha = $mainSha
    $actualRemoteUrl = (Invoke-Checked 'git' @('-C', $repoDir, 'remote', 'get-url', 'origin')).Trim()
    Assert-True ($actualRemoteUrl -match 'github\.com[:/](.+?)(?:\.git)?$') "origin URL not recognized as GitHub-like: $actualRemoteUrl"

    $fakeClaude = Join-Path $fakeDir 'fake-claude.ps1'
    $script:fakeClaudePath = $fakeClaude
    $fakeClaudeBody = @'
$rawArgs = ($args | ForEach-Object { [string]$_ }) -join ' '
$match = [regex]::Match($rawArgs, '([A-Za-z]:\\[^\s"]+\.md)')
if (!$match.Success) { Write-Output "FAKE_CLAUDE_NO_PROMPT_FILE: $rawArgs"; exit 2 }
$promptFile = $match.Groups[1].Value
$metaPath = $promptFile + '.json'
if (!(Test-Path -LiteralPath $metaPath)) { Write-Output "FAKE_CLAUDE_NO_META: $metaPath"; exit 2 }
$meta = [IO.File]::ReadAllText($metaPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
$taskId = [string]$meta.TaskId
$attempt = [int]$meta.Attempt
$traceDir = $env:PARALLEL_TEST_DIR
$traceFile = Join-Path $traceDir 'trace.log'
function Trace([string]$Message) {
    [IO.File]::AppendAllText($traceFile, ((Get-Date).ToString('o') + "`t$taskId`t$attempt`t$Message`r`n"), (New-Object System.Text.UTF8Encoding($false)))
}
function Commit-File([string]$RelativePath, [string]$Content, [string]$FixedDate = '') {
    $full = Join-Path (Get-Location).Path $RelativePath
    $parent = Split-Path -Path $full -Parent
    if (!(Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
    [IO.File]::WriteAllText($full, $Content, (New-Object System.Text.UTF8Encoding($false)))
    & git add -- $RelativePath | Out-Null
    $oldAuthorDate = $env:GIT_AUTHOR_DATE
    $oldCommitterDate = $env:GIT_COMMITTER_DATE
    try {
        if ($FixedDate) {
            $env:GIT_AUTHOR_DATE = $FixedDate
            $env:GIT_COMMITTER_DATE = $FixedDate
        }
        & git -c user.email=fake-worker@example.invalid -c user.name='Fake Worker' commit -m "feat: $taskId" | Out-Null
        $commitExit = $LASTEXITCODE
    } finally {
        $env:GIT_AUTHOR_DATE = $oldAuthorDate
        $env:GIT_COMMITTER_DATE = $oldCommitterDate
    }
    if ($commitExit -ne 0) { Write-Output "FAKE_COMMIT_FAILED $taskId"; exit 5 }
}
if ($taskId -eq 'cache-task') {
    Trace 'START'
    Commit-File 'src/cache-task-production.ts' "export const cache = 1;`n" '2027-01-01T00:00:00 +0000'
    Trace 'END'
    exit 0
}
if ($taskId -eq 'repair-task') {
    Trace "START_ATTEMPT_$attempt"
    if ($attempt -eq 1) { Commit-File 'src/repair-task-production.ts' "export const fixed = false;`n" }
    else { Commit-File 'src/repair-task-production.ts' "export const fixed = true;`n" }
    Trace "END_ATTEMPT_$attempt"
    exit 0
}
if ($taskId -eq 'ci-repair-task') {
    Trace 'START'
    Commit-File 'src/ci-repair-task-production.ts' "export const ciRepair = true;`n"
    Trace 'END'
    exit 0
}
if ($taskId -in @('dyn-1', 'dyn-2', 'dyn-3', 'dyn-4', 'dyn-dep')) {
    Trace 'START'
    if ($taskId -eq 'dyn-dep') { Start-Sleep -Milliseconds 100 } else { Start-Sleep -Milliseconds 1500 }
    Commit-File ("src/" + $taskId + "-production.ts") ("export const value = '$taskId';`n")
    Trace 'END'
    exit 0
}
if ($taskId -eq 'cycle-ok') {
    Trace 'START'
    Commit-File 'src/cycle-ok-production.ts' "export const cycleOk = true;`n"
    Trace 'END'
    exit 0
}
if ($taskId -like 'auto-*') {
    Trace 'START'
    Start-Sleep -Milliseconds 700
    Commit-File ("src/" + $taskId + "-production.ts") ("export const value = '$taskId';`n")
    Trace 'END'
    exit 0
}
if ($taskId -eq 'dep-parent-fail') {
    Trace 'START'
    Write-Output 'compile error at src/app.ts:403:7'
    exit 2
}
if ($taskId -eq 'dep-child-wait') {
    Trace 'START'
    Start-Sleep -Milliseconds 200
    Commit-File 'src/dep-child-wait-production.ts' "export const value = 'dep-child-wait';`n"
    Trace 'END'
    exit 0
}
$fastCommitTasks = @('ci-task', 'queued-ci', 'dep-ok', 'race-a', 'race-b', 'reuse-ok', 'after-fail-ok')
$slowCommitTasks = @('ok-a', 'ok-b', 'ok-c', 'slow-blocker', 'tail-ok')
if ($slowCommitTasks -contains $taskId) {
    Trace 'START'
    if ($taskId -in @('ok-a', 'ok-b', 'ok-c')) { Start-Sleep -Milliseconds 3500 }
    elseif ($taskId -eq 'slow-blocker') { Start-Sleep -Milliseconds 3500 }
    elseif ($taskId -eq 'tail-ok') { Start-Sleep -Milliseconds 2000 }
    Commit-File ("src/" + $taskId + "-production.ts") ("export const value = '$taskId';`n")
    Trace 'END'
    exit 0
}
if ($fastCommitTasks -contains $taskId) {
    Trace 'START'
    Start-Sleep -Milliseconds 150
    Commit-File ("src/" + $taskId + "-production.ts") ("export const value = '$taskId';`n")
    Trace 'END'
    exit 0
}
if ($taskId -eq 'retry-429') {
    $counter = Join-Path $env:PARALLEL_TEST_DIR 'retry-429.count'
    $count = 0
    if (Test-Path -LiteralPath $counter) { $count = [int]((Get-Content -LiteralPath $counter -Raw).Trim()) }
    $count += 1
    [IO.File]::WriteAllText($counter, [string]$count, (New-Object System.Text.UTF8Encoding($false)))
    if ($count -lt 2) {
        Trace "FAIL_429_ATTEMPT_$attempt"
        Write-Output 'API Error: 429 Too Many Requests'
        exit 3
    }
    Trace "RECOVERED_ATTEMPT_$attempt"
    Commit-File 'src/retry-429-production.ts' "export const retry = true;`n"
    exit 0
}
if ($taskId -eq 'retry-exhausted') {
    Trace "FAIL_429_ATTEMPT_$attempt"
    Write-Output 'API Error: HTTP 429 rate limit exceeded'
    exit 1
}
if ($taskId -eq 'nonretry-403') {
    Trace "NONRETRY_403_ATTEMPT_$attempt"
    Write-Output 'compile error at src/app.ts:403:7'
    exit 2
}
if ($taskId -eq 'nonretry-line429') {
    Trace "NONRETRY_LINE429_ATTEMPT_$attempt"
    Write-Output 'src/app.ts(429,7): error TS2322: Type string is not assignable to type number.'
    exit 2
}
if ($taskId -eq 'orphan-child') {
    Trace 'START'
    $orphanPsi = New-Object System.Diagnostics.ProcessStartInfo
    $orphanPsi.FileName = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $orphanPsi.Arguments = '-NoProfile -Command "Start-Sleep -Seconds 90"'
    $orphanPsi.UseShellExecute = $false
    $orphanPsi.CreateNoWindow = $true
    $orphanPsi.RedirectStandardInput = $true
    $orphanPsi.RedirectStandardOutput = $true
    $orphanPsi.RedirectStandardError = $true
    $orphanProcess = [System.Diagnostics.Process]::Start($orphanPsi)
    [IO.File]::WriteAllText((Join-Path $env:PARALLEL_TEST_DIR 'orphan-child.pid'), [string]$orphanProcess.Id, (New-Object System.Text.UTF8Encoding($false)))
    Start-Sleep -Milliseconds 1800
    Write-Output 'orphan-child failing without commit'
    Trace 'END'
    exit 6
}
if ($taskId -eq 'retry-dirty') {
    Trace "DIRTY_ATTEMPT_$attempt"
    $dirtyPath = Join-Path (Get-Location).Path 'src/dirty-residue.ts'
    New-Item -ItemType Directory -Force -Path (Split-Path -Path $dirtyPath -Parent) | Out-Null
    [IO.File]::WriteAllText($dirtyPath, "export const dirty = true;`n", (New-Object System.Text.UTF8Encoding($false)))
    Write-Output 'API Error: 429 Too Many Requests'
    exit 4
}
if ($taskId -eq 'no-prod') {
    Trace 'START'
    Start-Sleep -Milliseconds 1000
    Trace 'COMMIT_DOCS_ONLY'
    Commit-File 'docs/noop.md' "only docs`n"
    Trace 'END'
    exit 0
}
if ($taskId -eq 'timeout-slow') {
    Trace 'START'
    [IO.File]::WriteAllText((Join-Path $env:PARALLEL_TEST_DIR 'timeout-slow.pid'), [string]$PID, (New-Object System.Text.UTF8Encoding($false)))
    Start-Sleep -Seconds 30
    Trace 'END'
    exit 0
}
Trace 'SHOULD_NOT_RUN'
exit 9
'@
    [IO.File]::WriteAllText($fakeClaude, $fakeClaudeBody, (New-Object System.Text.UTF8Encoding($false)))

    $fakeGh = Join-Path $fakeDir 'fake-gh.ps1'
    $fakeGhBody = @'
$mode = [string]$env:FAKE_GH_MODE
$traceDir = $env:PARALLEL_TEST_DIR
if ($traceDir) {
    $callLine = (Get-Date).ToString('o') + "`t" + $mode + "`t" + (($args | ForEach-Object { [string]$_ }) -join ' ') + "`r`n"
    [IO.File]::AppendAllText((Join-Path $traceDir 'gh-calls.log'), $callLine, (New-Object System.Text.UTF8Encoding($false)))
}
$sha = ('a' * 40)
switch ($mode) {
    'ok' {
        Write-Output ('[{"headRefName":"worker/open-pr","headRefOid":"' + $sha + '","number":101}]')
        exit 0
    }
    'exit1' {
        Write-Output 'gh: network error'
        exit 1
    }
    'invalid-json' {
        Write-Output '[{not-json'
        exit 0
    }
    'missing-fields' {
        Write-Output '[{"headRefName":"worker/missing"}]'
        exit 0
    }
    'invalid-oid' {
        Write-Output '[{"headRefName":"worker/bad","headRefOid":"not-a-sha","number":7}]'
        exit 0
    }
    'truncated' {
        $builder = New-Object System.Text.StringBuilder
        [void]$builder.Append('[')
        for ($i = 0; $i -lt 200; $i++) {
            if ($i -gt 0) { [void]$builder.Append(',') }
            [void]$builder.Append('{"headRefName":"worker/trunc-' + $i + '","headRefOid":"' + $sha + '","number":' + ($i + 1) + '}')
        }
        [void]$builder.Append(']')
        Write-Output $builder.ToString()
        exit 0
    }
    'timeout' {
        if ($traceDir) { [IO.File]::WriteAllText((Join-Path $traceDir 'fake-gh-timeout.pid'), [string]$PID, (New-Object System.Text.UTF8Encoding($false))) }
        Start-Sleep -Seconds 20
        exit 0
    }
    default {
        Write-Output '[]'
        exit 0
    }
}
'@
    [IO.File]::WriteAllText($fakeGh, $fakeGhBody, (New-Object System.Text.UTF8Encoding($false)))
    $ghCmd = Join-Path $fakeBinDir 'gh.cmd'
    $ghCmdBody = "@echo off`r`npowershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$fakeGh`" %*`r`n"
    [IO.File]::WriteAllText($ghCmd, $ghCmdBody, (New-Object System.Text.UTF8Encoding($false)))

    foreach ($envName in @('PARALLEL_TEST_DIR', 'PATH', 'FAKE_GH_MODE')) {
        $savedEnvironment[$envName] = [Environment]::GetEnvironmentVariable($envName, 'Process')
    }
    $env:PARALLEL_TEST_DIR = $baseDir
    $env:FAKE_GH_MODE = 'ok'
    $env:PATH = $fakeBinDir + ';' + $env:PATH

    # Pre-existing branch / worktree / directory conflicts that the scheduler must reject before creation.
    Invoke-Checked 'git' @('-C', $repoDir, 'branch', 'worker/existing-branch', $mainSha) | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'worktree', 'add', '-b', 'worker/wt-collision-registered', (Join-Path $wtRoot 'parallel-wt-collision'), $mainSha) | Out-Null
    New-Item -ItemType Directory -Force -Path (Join-Path $wtRoot 'parallel-path-exists') | Out-Null

    $mainTasks = @(
        [ordered]@{ id = 'ok-a'; title = 'OK A'; branch = 'worker/ok-a'; plannedFiles = @('src/ok-a-production.ts'); prompt = 'Create src/ok-a-production.ts and commit it.'; testCommand = "if (!(Test-Path -LiteralPath 'src/ok-a-production.ts')) { exit 1 }; exit 0" },
        [ordered]@{ id = 'ok-b'; title = 'OK B'; branch = 'worker/ok-b'; plannedFiles = @('src/ok-b-production.ts'); prompt = 'Create src/ok-b-production.ts and commit it.'; testCommand = 'exit 0' },
        [ordered]@{ id = 'ok-c'; title = 'OK C'; branch = 'worker/ok-c'; plannedFiles = @('src/ok-c-production.ts'); prompt = 'Create src/ok-c-production.ts and commit it.'; testCommand = 'exit 0' },
        [ordered]@{ id = 'ci-task'; title = 'CI Wait Task'; branch = 'worker/ci-task'; plannedFiles = @('src/ci-task-production.ts'); prompt = 'Create src/ci-task-production.ts and commit it.'; ciWaitCommand = 'Start-Sleep -Milliseconds 4000; exit 0' },
        [ordered]@{ id = 'slow-blocker'; title = 'Slow Blocker'; branch = 'worker/slow-blocker'; plannedFiles = @('src/slow-blocker-production.ts'); prompt = 'Create src/slow-blocker-production.ts and commit it.' },
        [ordered]@{ id = 'no-prod'; title = 'No Production Commit'; branch = 'worker/no-prod'; plannedFiles = @('docs/noop.md'); prompt = 'Only commits docs.' },
        [ordered]@{ id = 'queued-ci'; title = 'Queued During CI Wait'; branch = 'worker/queued-ci'; plannedFiles = @('src/queued-ci-production.ts'); prompt = 'Create src/queued-ci-production.ts and commit it.' },
        [ordered]@{ id = 'dep-ok'; title = 'Dependent Task'; branch = 'worker/dep-ok'; dependsOn = @('ok-a'); plannedFiles = @('src/dep-ok-production.ts'); prompt = 'Create src/dep-ok-production.ts and commit it.' },
        [ordered]@{ id = 'retry-429'; title = 'Retry 429'; branch = 'worker/retry-429'; plannedFiles = @('src/retry-429-production.ts'); prompt = 'Retry after 429 then commit src/retry-429-production.ts.'; maxAttempts = 3; retryBaseDelaySeconds = 0.4 },
        [ordered]@{ id = 'retry-exhausted'; title = 'Retry Exhausted'; branch = 'worker/retry-exhausted'; plannedFiles = @('src/retry-exhausted-production.ts'); prompt = 'Always returns 429.'; maxAttempts = 2; retryBaseDelaySeconds = 0.2 },
        [ordered]@{ id = 'nonretry-403'; title = 'Non Retryable Compiler Error'; branch = 'worker/nonretry-403'; plannedFiles = @('src/nonretry-403-production.ts'); prompt = 'Fails with a compiler line number containing 403.'; maxAttempts = 2; retryBaseDelaySeconds = 0.2 },
        [ordered]@{ id = 'nonretry-line429'; title = 'Non Retryable Line 429 Error'; branch = 'worker/nonretry-line429'; plannedFiles = @('src/nonretry-line429-production.ts'); prompt = 'Fails with a compiler line number containing 429.'; maxAttempts = 2; retryBaseDelaySeconds = 0.2 },
        [ordered]@{ id = 'orphan-child'; title = 'Worker Leaves Orphan Child'; branch = 'worker/orphan-child'; plannedFiles = @('src/orphan-child-production.ts'); prompt = 'Leaves a lingering child process behind and fails.'; maxAttempts = 1 },
        [ordered]@{ id = 'retry-dirty'; title = 'Retry With Dirty Residue'; branch = 'worker/retry-dirty'; plannedFiles = @('src/retry-dirty-production.ts'); prompt = 'Leaves dirty files and returns 429.'; maxAttempts = 3; retryBaseDelaySeconds = 0.3 },
        [ordered]@{ id = 'tail-ok'; title = 'Tail OK'; branch = 'worker/tail-ok'; dependsOn = @('retry-429'); plannedFiles = @('src/tail-ok-production.ts'); prompt = 'Create src/tail-ok-production.ts and commit it.' },
        [ordered]@{ id = 'open-pr'; title = 'Open PR Branch'; branch = 'worker/open-pr'; plannedFiles = @('src/open-pr-production.ts'); prompt = 'Must be rejected because an open PR exists.' },
        [ordered]@{ id = 'existing-branch'; title = 'Existing Branch'; branch = 'worker/existing-branch'; plannedFiles = @('src/existing-branch-production.ts'); prompt = 'Must be rejected because a local branch exists.' },
        [ordered]@{ id = 'wt-collision'; title = 'Worktree Collision'; branch = 'worker/wt-collision-branch'; plannedFiles = @('src/wt-collision-production.ts'); prompt = 'Must be rejected because the worktree path is registered.' },
        [ordered]@{ id = 'path-exists'; title = 'Path Exists'; branch = 'worker/path-exists'; plannedFiles = @('src/path-exists-production.ts'); prompt = 'Must be rejected because the worktree path exists.' },
        [ordered]@{ id = 'conflict-a'; title = 'Conflict A'; branch = 'worker/conflict-a'; plannedFiles = @('src/shared-production.ts'); prompt = 'Conflict test A.' },
        [ordered]@{ id = 'conflict-b'; title = 'Conflict B'; branch = 'worker/conflict-b'; plannedFiles = @('src/shared-production.ts'); prompt = 'Conflict test B.' }
    )

    $mainRun = Invoke-SchedulerRun -Name 'main' -Tasks $mainTasks -EnvOverrides @{ FAKE_GH_MODE = 'ok' } -ExtraArgs @(
        '-RepoSlug', 'test-owner/test-repo',
        '-GhExecutable', $fakeGh,
        '-MaxConcurrency', '3',
        '-DefaultMaxAttempts', '2',
        '-RetryBaseDelaySeconds', '0.4',
        '-RetryMaxDelaySeconds', '1',
        '-TotalTimeoutSeconds', '180'
    )
    $summary = $mainRun.Summary
    $byId = $mainRun.ById
    $schedulerExit = $mainRun.ExitCode
    $elapsed = $mainRun.Elapsed
    $traceLines = @(Get-TraceLines)
    $eventList = @($summary.Events)

    Check 'main_exit_nonzero_for_failures' ($schedulerExit -eq 1) "expected exit 1 with intentional failures, got $schedulerExit"
    Check 'main_open_pr_query_ok' ([string]$summary.OpenPrQuery.Status -eq 'ok' -and [bool]$summary.OpenPrQuery.Ok -and [bool]$summary.OpenPrQuery.Applicable -and $summary.OpenPrQuery.Branches.PSObject.Properties['worker/open-pr']) 'GitHub PR query must succeed and return worker/open-pr'
    Check 'ok_a_pass' ($byId['ok-a'].Status -eq 'Pass' -and ([string]$byId['ok-a'].CommitSha).Length -eq 40 -and @($byId['ok-a'].ProductionFiles) -contains 'src/ok-a-production.ts' -and $byId['ok-a'].TestExitCode -eq 0) 'ok-a should PASS with production commit and test exit 0'
    Check 'ok_b_pass' ($byId['ok-b'].Status -eq 'Pass' -and ([string]$byId['ok-b'].CommitSha).Length -eq 40) 'ok-b should PASS with production commit'
    Check 'ok_c_pass' ($byId['ok-c'].Status -eq 'Pass' -and ([string]$byId['ok-c'].CommitSha).Length -eq 40) 'ok-c should PASS with production commit'

    $workerIntervals = @{}
    foreach ($id in @('ok-a', 'ok-b', 'ok-c')) {
        $startLine = @($traceLines | Where-Object { $_ -match ("`t$id`t1`tSTART$") } | Select-Object -First 1)
        $endLine = @($traceLines | Where-Object { $_ -match ("`t$id`t1`tEND$") } | Select-Object -First 1)
        if ($startLine.Count -eq 1 -and $endLine.Count -eq 1) {
            $workerIntervals[$id] = [pscustomobject]@{
                Start = [datetime]::Parse($startLine[0].Split("`t")[0])
                End = [datetime]::Parse($endLine[0].Split("`t")[0])
            }
        }
    }
    $threeWayOverlap = $false
    if ($workerIntervals.Count -eq 3) {
        $latestStart = @($workerIntervals.Values | ForEach-Object { $_.Start } | Sort-Object)[-1]
        $earliestEnd = @($workerIntervals.Values | ForEach-Object { $_.End } | Sort-Object)[0]
        $threeWayOverlap = ($latestStart -lt $earliestEnd)
    }
    Check 'three_workers_simultaneous' $threeWayOverlap 'ok-a, ok-b and ok-c worker intervals must have a common overlapping window'
    Check 'three_workers_commit_files' (@($byId['ok-a'].ProductionFiles) -contains 'src/ok-a-production.ts' -and @($byId['ok-b'].ProductionFiles) -contains 'src/ok-b-production.ts' -and @($byId['ok-c'].ProductionFiles) -contains 'src/ok-c-production.ts') 'each simultaneous worker must produce its own production file'

    Check 'fail_worker_rejected' ($byId['no-prod'].Status -eq 'Fail' -and ([string]$byId['no-prod'].Error) -match '^no_production_commit:') 'no-prod must FAIL for no production commit'
    Check 'others_continue_after_failure' ($byId['slow-blocker'].Status -eq 'Pass' -and $byId['ok-a'].Status -eq 'Pass' -and $byId['ok-b'].Status -eq 'Pass' -and $byId['ok-c'].Status -eq 'Pass') 'passing workers must continue and PASS after another worker fails'
    $noProdFailIndex = -1
    $slowPassIndex = -1
    for ($i = 0; $i -lt $eventList.Count; $i++) {
        $ev = $eventList[$i]
        if ($ev.Type -eq 'task_fail' -and $ev.TaskId -eq 'no-prod' -and $noProdFailIndex -lt 0) { $noProdFailIndex = $i }
        if ($ev.Type -eq 'task_pass' -and $ev.TaskId -eq 'slow-blocker' -and $slowPassIndex -lt 0) { $slowPassIndex = $i }
    }
    Check 'failure_before_other_pass' ($noProdFailIndex -ge 0 -and $slowPassIndex -gt $noProdFailIndex) "no-prod fail index=$noProdFailIndex slow-blocker pass index=$slowPassIndex"

    Check 'depends_order' ($byId['dep-ok'].Status -eq 'Pass') 'dep-ok should PASS after dependency'
    $depStartIndex = -1
    $okAPassIndex = -1
    for ($i = 0; $i -lt $eventList.Count; $i++) {
        $ev = $eventList[$i]
        if ($ev.Type -eq 'task_pass' -and $ev.TaskId -eq 'ok-a' -and $okAPassIndex -lt 0) { $okAPassIndex = $i }
        if ($ev.Type -eq 'worker_start' -and $ev.TaskId -eq 'dep-ok' -and $depStartIndex -lt 0) { $depStartIndex = $i }
    }
    Check 'depends_started_after_dependency_pass' ($okAPassIndex -ge 0 -and $depStartIndex -gt $okAPassIndex) "dep-ok start=$depStartIndex ok-a pass=$okAPassIndex"

    Check 'retry_429_recovered' ($byId['retry-429'].Status -eq 'Pass' -and $byId['retry-429'].Attempts -eq 2 -and @($byId['retry-429'].Retries).Count -eq 1 -and $byId['retry-429'].Retries[0].ExitCode -eq 3) 'retry-429 must PASS on attempt 2 with one retry record'
    Check 'retry_exhausted_bounded' ($byId['retry-exhausted'].Status -eq 'Fail' -and $byId['retry-exhausted'].Attempts -eq 2 -and @($byId['retry-exhausted'].Retries).Count -eq 1 -and ([string]$byId['retry-exhausted'].Error) -match 'worker_failed') 'retry-exhausted must FAIL after bounded attempts=2'
    Check 'nonretry_403_no_retry' ($byId['nonretry-403'].Status -eq 'Fail' -and $byId['nonretry-403'].Attempts -eq 1 -and @($byId['nonretry-403'].Retries).Count -eq 0 -and ([string]$byId['nonretry-403'].Error) -match 'worker_failed') 'line number 403 in compiler output must not trigger a retry'
    Check 'nonretry_line429_no_retry' ($byId['nonretry-line429'].Status -eq 'Fail' -and $byId['nonretry-line429'].Attempts -eq 1 -and @($byId['nonretry-line429'].Retries).Count -eq 0 -and ([string]$byId['nonretry-line429'].Error) -match 'worker_failed') "line number 429 in compiler output must not trigger a retry, got status=$($byId['nonretry-line429'].Status) attempts=$($byId['nonretry-line429'].Attempts) error=$($byId['nonretry-line429'].Error)"

    # Attempt history / worker PID / Claude PID / summary concurrency evidence.
    $okAAttempts = @($byId['ok-a'].AttemptHistory)
    $okAAttemptOk = $false
    if ($okAAttempts.Count -eq 1) {
        $a0 = $okAAttempts[0]
        $okAAttemptOk = ([int]$a0.Pid -gt 0) -and ([string]$a0.Outcome -eq 'pass') -and (-not [string]::IsNullOrWhiteSpace([string]$a0.StartedAt)) -and (-not [string]::IsNullOrWhiteSpace([string]$a0.EndedAt)) -and ([int]$a0.ExitCode -eq 0) -and ([string]$a0.ManifestStatus -eq 'finished') -and ([string]$a0.CommitSha -eq [string]$byId['ok-a'].CommitSha)
    }
    Check 'attempt_history_recorded' $okAAttemptOk "ok-a attempt history=$($okAAttempts | ConvertTo-Json -Depth 4 -Compress)"
    Check 'summary_worker_pid_recorded' ([int]$byId['ok-a'].WorkerPid -gt 0 -and [int]$okAAttempts[0].Pid -eq [int]$byId['ok-a'].WorkerPid -and [int]$byId['ok-a'].WorkerPid -ne [int]$PID) "workerPid=$($byId['ok-a'].WorkerPid)"
    $okAStartEvent = @($eventList | Where-Object { $_.Type -eq 'worker_start' -and $_.TaskId -eq 'ok-a' } | Select-Object -First 1)
    Check 'worker_start_event_has_pid' ($okAStartEvent.Count -eq 1 -and ([string]$okAStartEvent[0].Message) -match "pid=$([int]$byId['ok-a'].WorkerPid)\b") "worker_start=$($okAStartEvent[0].Message)"
    $okAManifestPath = Join-Path $dataRoot ('jobs\' + [string]$byId['ok-a'].JobId + '\manifest.json')
    $okAManifest = $null
    if (Test-Path -LiteralPath $okAManifestPath) { $okAManifest = [IO.File]::ReadAllText($okAManifestPath, [Text.Encoding]::UTF8) | ConvertFrom-Json }
    $okAClaudePid = Get-Prop $okAManifest 'ClaudePid'
    $okAClaudeProcess = Get-Prop $okAManifest 'ClaudeProcess'
    Check 'claude_pid_recorded_for_ps1_wrapper' ($null -ne $okAClaudePid -and [int]$okAClaudePid -gt 0 -and $null -ne $okAClaudeProcess -and [int]$okAClaudeProcess.Pid -eq [int]$okAClaudePid -and [int]$byId['ok-a'].ClaudePid -eq [int]$okAClaudePid) "manifestClaudePid=$okAClaudePid summaryClaudePid=$($byId['ok-a'].ClaudePid)"
    $retryAttempts = @($byId['retry-429'].AttemptHistory)
    Check 'retry_attempt_history' ($retryAttempts.Count -eq 2 -and [string]$retryAttempts[0].Outcome -eq 'retry' -and [int]$retryAttempts[0].ExitCode -eq 3 -and [string]$retryAttempts[1].Outcome -eq 'pass') "retry attempts=$($retryAttempts | ConvertTo-Json -Depth 4 -Compress)"
    $concurrency = $summary.Concurrency
    $overlapSet = @{}
    foreach ($pair in @($concurrency.OverlappingWorkerPairs)) {
        $pairKey = @(([string]$pair.TaskA), ([string]$pair.TaskB)) | Sort-Object
        $overlapSet[($pairKey -join '|')] = $pair
    }
    $threeWayOverlapInSummary = $overlapSet.ContainsKey('ok-a|ok-b') -and $overlapSet.ContainsKey('ok-a|ok-c') -and $overlapSet.ContainsKey('ok-b|ok-c')
    Check 'summary_concurrency_evidence' ([int]$concurrency.MaxConcurrentWorkers -ge 3 -and $threeWayOverlapInSummary) "max=$($concurrency.MaxConcurrentWorkers) intervals=$($concurrency.WorkerAttemptIntervals) pairs=$(@($concurrency.OverlappingWorkerPairs).Count)"
    Check 'positive_cap_hard_limit' ([string]$summary.ConcurrencyPolicy -eq 'capped' -and [string]$summary.AutoConcurrency.Mode -eq 'capped' -and [int]$summary.AutoConcurrency.EffectiveLimit -eq 3 -and [int]$concurrency.MaxConcurrentWorkers -le 3) "policy=$($summary.ConcurrencyPolicy) mode=$($summary.AutoConcurrency.Mode) effective=$($summary.AutoConcurrency.EffectiveLimit) peak=$($concurrency.MaxConcurrentWorkers)"

    $orphanTask = $byId['orphan-child']
    $orphanPidFile = Join-Path $baseDir 'orphan-child.pid'
    $orphanPid = 0
    if (Test-Path -LiteralPath $orphanPidFile) { $orphanPid = [int]((Get-Content -LiteralPath $orphanPidFile -Raw).Trim()) }
    $orphanAlive = $false
    if ($orphanPid -gt 0) { $orphanAlive = [bool](Get-Process -Id $orphanPid -ErrorAction SilentlyContinue) }
    $orphanReaped = @()
    foreach ($oa in @($orphanTask.AttemptHistory)) { $orphanReaped += @($oa.OrphanedPids) }
    Check 'orphan_child_task_failed' ($orphanTask.Status -eq 'Fail' -and $orphanTask.Attempts -eq 1) "status=$($orphanTask.Status) attempts=$($orphanTask.Attempts) error=$($orphanTask.Error)"
    Check 'orphan_child_process_reaped' ($orphanPid -gt 0 -and !$orphanAlive -and @($orphanReaped) -contains $orphanPid) "orphanPid=$orphanPid alive=$orphanAlive reaped=$($orphanReaped -join ',')"
    $dirtyAttempt1 = @($traceLines | Where-Object { $_ -match "`tretry-dirty`t1`tDIRTY_ATTEMPT_1$" }).Count
    $dirtyAttempt2 = @($traceLines | Where-Object { $_ -match "`tretry-dirty`t" }).Count
    Check 'retry_dirty_not_retried' ($byId['retry-dirty'].Status -eq 'Fail' -and $byId['retry-dirty'].Attempts -eq 1 -and @($byId['retry-dirty'].Retries).Count -eq 0 -and ([string]$byId['retry-dirty'].Error) -match '^uncommitted_changes:' -and $dirtyAttempt1 -eq 1 -and $dirtyAttempt2 -eq 1) 'retry-dirty must fail once without retrying dirty residue'
    Check 'retry_dirty_scene_preserved' (Test-Path -LiteralPath (Join-Path ([string]$byId['retry-dirty'].Worktree) 'src\dirty-residue.ts')) 'dirty residue from failed attempt must be preserved'

    Check 'conflict_rejected' ($byId['conflict-a'].Status -eq 'Fail' -and $byId['conflict-b'].Status -eq 'Fail' -and ([string]$byId['conflict-a'].Error) -match 'file_ownership_conflict' -and ([string]$byId['conflict-b'].Error) -match 'file_ownership_conflict') 'overlapping planned files must be rejected'
    Check 'conflict_not_run' (-not (@($traceLines | Where-Object { $_ -match 'conflict-a|conflict-b' }).Count -gt 0)) 'conflict tasks must not launch a worker'

    Check 'open_pr_branch_rejected' ($byId['open-pr'].Status -eq 'Fail' -and ([string]$byId['open-pr'].Error) -match '^branch_has_open_pr:worker/open-pr$' -and $byId['open-pr'].Attempts -eq 0 -and !(Test-Path -LiteralPath ([string]$byId['open-pr'].Worktree)) -and !(Test-GitRef 'worker/open-pr')) 'open PR branch must be rejected before worktree creation'
    Check 'existing_branch_rejected' ($byId['existing-branch'].Status -eq 'Fail' -and ([string]$byId['existing-branch'].Error) -match '^local_branch_exists:' -and $byId['existing-branch'].Attempts -eq 0 -and !(Test-Path -LiteralPath ([string]$byId['existing-branch'].Worktree))) 'existing local branch must be rejected before worktree creation'
    Check 'worktree_registered_rejected' ($byId['wt-collision'].Status -eq 'Fail' -and ([string]$byId['wt-collision'].Error) -match '^worktree_already_registered:' -and $byId['wt-collision'].Attempts -eq 0 -and !(Test-GitRef 'worker/wt-collision-branch')) 'registered worktree path must be rejected before branch/worktree creation'
    Check 'worktree_path_exists_rejected' ($byId['path-exists'].Status -eq 'Fail' -and ([string]$byId['path-exists'].Error) -match '^worktree_path_exists:' -and $byId['path-exists'].Attempts -eq 0 -and !(Test-GitRef 'worker/path-exists')) 'existing directory at worktree path must be rejected before branch creation'
    Check 'validation_tasks_not_run' (-not (@($traceLines | Where-Object { $_ -match '`t(open-pr|existing-branch|wt-collision|path-exists)`t' }).Count -gt 0)) 'rejected tasks must not launch a worker'

    Check 'ci_task_pass' ($byId['ci-task'].Status -eq 'Pass' -and $byId['ci-task'].CiExitCode -eq 0) 'ci-task should PASS with ciWaitCommand exit 0'
    Check 'queued_during_ci_wait_pass' ($byId['queued-ci'].Status -eq 'Pass') 'queued-ci should PASS'
    Check 'tail_ok_pass' ($byId['tail-ok'].Status -eq 'Pass') 'tail-ok should PASS after its dependency'
    $ciVerifyStart = -1
    $queuedWorkerStart = -1
    $ciVerifyExit = -1
    for ($i = 0; $i -lt $eventList.Count; $i++) {
        $ev = $eventList[$i]
        if ($ev.Type -eq 'verify_start' -and $ev.TaskId -eq 'ci-task' -and $ciVerifyStart -lt 0) { $ciVerifyStart = $i }
        if ($ev.Type -eq 'worker_start' -and $ev.TaskId -eq 'queued-ci' -and $queuedWorkerStart -lt 0) { $queuedWorkerStart = $i }
        if ($ev.Type -eq 'verify_exit' -and $ev.TaskId -eq 'ci-task' -and $ciVerifyExit -lt 0) { $ciVerifyExit = $i }
    }
    Check 'ci_wait_overlap_scheduling' ($ciVerifyStart -ge 0 -and $queuedWorkerStart -gt $ciVerifyStart -and $ciVerifyExit -gt $queuedWorkerStart) "ciVerifyStart=$ciVerifyStart queuedStart=$queuedWorkerStart ciVerifyExit=$ciVerifyExit"

    $preservedTaskIds = @('ok-a', 'ok-b', 'ok-c', 'ci-task', 'slow-blocker', 'queued-ci', 'dep-ok', 'retry-429', 'tail-ok', 'no-prod', 'retry-exhausted', 'nonretry-403', 'retry-dirty')
    $runShort = ([string]$summary.RunId).Substring(([string]$summary.RunId).Length - 6)
    foreach ($id in $preservedTaskIds) {
        $task = $byId[$id]
        $details = @()
        $ok = $true
        if (!$task) { $ok = $false; $details += 'task_missing' }
        else {
            $wtPath = [string]$task.Worktree
            if (!(Test-Path -LiteralPath $wtPath)) { $ok = $false; $details += "worktree_missing=$wtPath" }
            if (!(Test-GitRef ([string]$task.Branch))) { $ok = $false; $details += "branch_missing=$($task.Branch)" }
            $jobId = [string]$task.JobId
            if (!$jobId -or !(Test-Path -LiteralPath (Join-Path $dataRoot ('jobs\' + $jobId + '\manifest.json')))) { $ok = $false; $details += "job_manifest_missing=$jobId" }
            $safeId = ($id -replace '[^A-Za-z0-9._-]', '_')
            for ($attemptIndex = 1; $attemptIndex -le [int]$task.Attempts; $attemptIndex++) {
                $attemptJobId = "pd-$safeId-$runShort-a$attemptIndex"
                if (!(Test-Path -LiteralPath (Join-Path $dataRoot ('jobs\' + $attemptJobId + '\manifest.json')))) { $ok = $false; $details += "attempt_job_missing=$attemptJobId" }
            }
            $cargoTarget = Join-Path $dataRoot ('cargo-target\' + (Get-BranchStorageSlug ([string]$task.Branch)))
            if (!(Test-Path -LiteralPath $cargoTarget)) { $ok = $false; $details += "cargo_target_missing=$cargoTarget" }
            $commit = [string]$task.CommitSha
            if ($commit) {
                if ($commit.Length -ne 40 -or !(Test-CommitExists $commit)) { $ok = $false; $details += "commit_missing=$commit" }
                $branchHead = Get-BranchHead ([string]$task.Branch)
                if ($branchHead -ne $commit) { $ok = $false; $details += "branch_head=$branchHead expected=$commit" }
                if (!(Test-Path -LiteralPath (Join-Path $dataRoot ('jobs\' + $jobId + '\manifest.json')))) { $ok = $false; $details += 'manifest_missing_for_commit' }
                else {
                    $manifestObj = [IO.File]::ReadAllText((Join-Path $dataRoot ('jobs\' + $jobId + '\manifest.json')), [Text.Encoding]::UTF8) | ConvertFrom-Json
                    if (-not (Get-Prop $manifestObj 'PreserveWorktreeOnFinish')) { $ok = $false; $details += 'preserve_flag_missing' }
                }
            } else {
                $branchHead = Get-BranchHead ([string]$task.Branch)
                if ($branchHead -ne $mainSha) { $ok = $false; $details += "branch_head=$branchHead expected_main=$mainSha" }
            }
        }
        Check ("asset_preserved_" + ($id -replace '[^A-Za-z0-9]', '_')) $ok ("asset missing: " + ($details -join '; '))
    }

    # --- Scheduler batch context reuse: shared execution context, batch C: guard, deferred worker audits ---
    $mainRunDir = Split-Path -Path $mainRun.SummaryPath -Parent
    $executionContextPath = Join-Path $mainRunDir 'execution-context.json'
    $executionContextObj = $null
    if (Test-Path -LiteralPath $executionContextPath) { $executionContextObj = [IO.File]::ReadAllText($executionContextPath, [Text.Encoding]::UTF8) | ConvertFrom-Json }
    $executionContextOk = $false
    if ($null -ne $executionContextObj) {
        $executionContextOk = ([int]$executionContextObj.contextVersion -eq 1) -and ([string]$executionContextObj.runId -eq [string]$summary.RunId) -and (([string]$executionContextObj.Repo).TrimEnd('\') -ieq $repoDir.TrimEnd('\')) -and ([string]$executionContextObj.MainSha -eq $mainSha) -and (-not [string]::IsNullOrWhiteSpace([string]$executionContextObj.CreatedAt)) -and ([int]$executionContextObj.SchedulerPid -gt 0)
    }
    Check 'execution_context_file_in_run_dir' ($null -ne $executionContextObj -and $executionContextOk) "path=$executionContextPath context=$($executionContextObj | ConvertTo-Json -Compress)"
    $schedulerCDrive = Get-Prop $summary 'CDriveGuard'
    $schedulerCDriveComparison = Get-Prop $schedulerCDrive 'Comparison'
    $schedulerCDriveStatus = [string](Get-Prop $schedulerCDriveComparison 'Status')
    Check 'scheduler_summary_cdrive_guard' ($null -ne $schedulerCDrive -and $null -ne (Get-Prop $schedulerCDrive 'Before') -and $null -ne (Get-Prop $schedulerCDrive 'After') -and $null -ne $schedulerCDriveComparison -and $schedulerCDriveStatus -in @('unchanged', 'changed', 'unknown')) "status=$schedulerCDriveStatus guard=$($schedulerCDrive | ConvertTo-Json -Depth 2 -Compress)"

    $okAParallelContext = Get-Prop $okAManifest 'ParallelContext'
    $okACDriveGuard = Get-Prop $okAManifest 'CDriveGuard'
    $okAComparison = Get-Prop $okACDriveGuard 'Comparison'
    Check 'worker_manifest_parallel_context' ($null -ne $okAParallelContext -and ([string]$okAParallelContext.RunId) -eq [string]$summary.RunId -and ([string]$okAParallelContext.SharedContextFile) -ieq $executionContextPath -and $okAParallelContext.CDriveGuardDeferred -eq $true) "parallelContext=$($okAParallelContext | ConvertTo-Json -Compress)"
    Check 'worker_manifest_cdrive_deferred' ($null -ne $okACDriveGuard -and ([string]$okACDriveGuard.Status) -eq 'deferred' -and $okACDriveGuard.Deferred -eq $true -and $null -eq (Get-Prop $okACDriveGuard 'Before') -and $null -eq (Get-Prop $okACDriveGuard 'After') -and ([string]$okAComparison.Status) -eq 'deferred_to_scheduler_batch_audit') "cDriveGuard=$($okACDriveGuard | ConvertTo-Json -Depth 3 -Compress)"
    $okAFetch = Get-Prop $okAManifest 'GitFetch'
    $okAOpenPr = Get-Prop $okAManifest 'OpenPrQuery'
    $okAClosedPr = Get-Prop $okAManifest 'ClosedPrQuery'
    $okADeferredRemoteOk = ($null -ne $okAFetch) -and ($okAFetch.Skipped -eq $true) -and ($okAFetch.Deferred -eq $true) -and (-not [bool]$okAFetch.FetchOk) -and
        ($null -ne $okAOpenPr) -and ($okAOpenPr.Skipped -eq $true) -and ($okAOpenPr.Deferred -eq $true) -and (-not [bool]$okAOpenPr.Ok) -and (([string]$okAOpenPr.Reason) -match 'deferred_to_scheduler_batch_audit') -and
        ($null -ne $okAClosedPr) -and ($okAClosedPr.Skipped -eq $true) -and ($okAClosedPr.Deferred -eq $true) -and (-not [bool]$okAClosedPr.Ok) -and (([string]$okAClosedPr.Reason) -match 'deferred_to_scheduler_batch_audit')
    Check 'worker_finish_deferred_remote_queries' $okADeferredRemoteOk "fetch=$($okAFetch | ConvertTo-Json -Compress) open=$($okAOpenPr | ConvertTo-Json -Compress) closed=$($okAClosedPr | ConvertTo-Json -Compress)"
    $okABranchCleanup = Get-Prop $okAManifest 'BranchCleanup'
    $okAWorktreeCleanup = Get-Prop $okAManifest 'WorktreeCleanup'
    $okADeferredCleanupOk = (@((Get-Prop $okABranchCleanup 'AllLocalBranches')).Count -eq 0) -and (@((Get-Prop $okABranchCleanup 'Deleted')).Count -eq 0) -and
        (@((Get-Prop $okAWorktreeCleanup 'AllCandidates')).Count -eq 0) -and (@((Get-Prop $okAWorktreeCleanup 'Deleted')).Count -eq 0) -and
        (@((Get-Prop $okAManifest 'WorktreesAfter')).Count -eq 0)
    Check 'worker_finish_deferred_global_cleanup' $okADeferredCleanupOk "branchCleanup=$($okABranchCleanup | ConvertTo-Json -Depth 2 -Compress) worktreeCleanup=$($okAWorktreeCleanup | ConvertTo-Json -Depth 2 -Compress) worktreesAfter=$(@((Get-Prop $okAManifest 'WorktreesAfter')).Count)"
    $okACleanup = Get-Prop $okAManifest 'Cleanup'
    $okACargoTarget = Get-Prop $okACleanup 'CargoTarget'
    $okACleanupErrors = @((Get-Prop $okACleanup 'Errors'))
    Check 'worker_finish_deferred_status_and_cleanup' (([string]$okAManifest.Status) -eq 'finished' -and ([string](Get-Prop $okACargoTarget 'Status')) -eq 'kept' -and $okACleanupErrors.Count -eq 0) "status=$($okAManifest.Status) cargoTarget=$(Get-Prop $okACargoTarget 'Status') errors=$($okACleanupErrors.Count)"
    $ghMainCalls = @()
    if (Test-Path -LiteralPath $ghTraceFile) { $ghMainCalls = @(Get-Content -LiteralPath $ghTraceFile | Where-Object { $_.Trim() }) }
    $ghMainOpenCalls = @($ghMainCalls | Where-Object { $_ -match '--state open' }).Count
    $ghMainClosedCalls = @($ghMainCalls | Where-Object { $_ -match '--state closed' }).Count
    Check 'scheduler_mode_no_duplicate_gh_queries' ($ghMainOpenCalls -eq 1 -and $ghMainClosedCalls -eq 0) "open=$ghMainOpenCalls closed=$ghMainClosedCalls total=$($ghMainCalls.Count)"

    # --- New-worktree initialization race coverage ---
    # A fake git shim reproduces the Batch 28 window: `git worktree add` registers the new
    # worktree before checkout completes, so a concurrent `git status` in that worktree reports every
    # tracked file as deleted. The shim holds that partial state for 5s while worker A runs.
    $raceBinDir = Join-Path $baseDir 'race-bin'
    $raceShimSource = Join-Path $baseDir 'race-git-shim.cs'
    $raceGitExe = Join-Path $raceBinDir 'git.exe'
    $raceTrace = Join-Path $baseDir 'race-git-trace.log'
    $failTraceFile = Join-Path $baseDir 'fail-git-trace.log'
    New-Item -ItemType Directory -Force -Path $raceBinDir | Out-Null
    $raceShimBody = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;

class FakeGitShim {
    static string QuoteArg(string a) {
        if (a.Length > 0 && a.IndexOfAny(new char[] { ' ', '\t', '"', '^' }) < 0) return a;
        StringBuilder sb = new StringBuilder("\"");
        int bs = 0;
        foreach (char c in a) {
            if (c == '\\') { bs++; }
            else if (c == '"') { sb.Append('\\', bs * 2 + 1); sb.Append('"'); bs = 0; }
            else { if (bs > 0) { sb.Append('\\', bs); bs = 0; } sb.Append(c); }
        }
        if (bs > 0) sb.Append('\\', bs * 2);
        sb.Append('"');
        return sb.ToString();
    }
    static string Join(IEnumerable<string> args) {
        List<string> parts = new List<string>();
        foreach (string a in args) parts.Add(QuoteArg(a));
        return string.Join(" ", parts.ToArray());
    }
    static void Trace(string traceFile, string line) {
        if (string.IsNullOrEmpty(traceFile)) return;
        try {
            File.AppendAllText(traceFile, DateTime.Now.ToString("o") + "\t" + line + "\r\n", new UTF8Encoding(false));
        } catch { }
    }
    static int Run(string exe, IEnumerable<string> args, bool captureStdout, out string stdout) {
        ProcessStartInfo psi = new ProcessStartInfo();
        psi.FileName = exe;
        psi.Arguments = Join(args);
        psi.UseShellExecute = false;
        psi.RedirectStandardOutput = captureStdout;
        Process p = Process.Start(psi);
        if (captureStdout) stdout = p.StandardOutput.ReadToEnd();
        else stdout = "";
        p.WaitForExit();
        return p.ExitCode;
    }
    static int Main(string[] argv) {
        string realGit = Environment.GetEnvironmentVariable("FAKE_GIT_REAL");
        string traceFile = Environment.GetEnvironmentVariable("FAKE_GIT_TRACE");
        string slowBranch = Environment.GetEnvironmentVariable("FAKE_GIT_SLOW_BRANCH");
        string mode = Environment.GetEnvironmentVariable("FAKE_GIT_SLOW_MODE");
        int delayMs = 5000;
        int parsed;
        if (int.TryParse(Environment.GetEnvironmentVariable("FAKE_GIT_SLOW_MS"), out parsed)) delayMs = parsed;
        Trace(traceFile, string.Join(" ", argv));
        int worktreeIdx = -1;
        for (int i = 0; i < argv.Length - 1; i++) {
            if (argv[i] == "worktree" && argv[i + 1] == "add") { worktreeIdx = i; break; }
        }
        bool isSlow = false;
        string branch = "";
        string path = "";
        if (worktreeIdx >= 0 && !string.IsNullOrEmpty(slowBranch)) {
            int j = worktreeIdx + 2;
            while (j < argv.Length) {
                if (argv[j] == "-b" && j + 1 < argv.Length) { branch = argv[j + 1]; j += 2; continue; }
                if (argv[j].StartsWith("-")) { j++; continue; }
                path = argv[j];
                break;
            }
            if (branch == slowBranch) isSlow = true;
        }
        if (!isSlow) {
            string ignoredOut;
            return Run(realGit, argv, false, out ignoredOut);
        }
        Trace(traceFile, "ADD_START branch=" + branch + " path=" + path);
        if (mode == "fail") {
            Trace(traceFile, "ADD_FAIL branch=" + branch);
            Console.Error.WriteLine("fatal: simulated worktree init failure for " + branch);
            return 1;
        }
        List<string> addArgs = new List<string>();
        for (int i = 0; i < argv.Length; i++) {
            addArgs.Add(argv[i]);
            if (i == worktreeIdx + 1) addArgs.Add("--no-checkout");
        }
        string outText;
        int rc = Run(realGit, addArgs, false, out outText);
        if (rc != 0) { Trace(traceFile, "ADD_FAIL branch=" + branch + " rc=" + rc); return rc; }
        string partialStatus;
        Run(realGit, new string[] { "-C", path, "status", "--porcelain" }, true, out partialStatus);
        Trace(traceFile, "ADD_PARTIAL branch=" + branch + " status=" + partialStatus.Replace("\r", "").Replace("\n", ";"));
        Thread.Sleep(delayMs);
        rc = Run(realGit, new string[] { "-C", path, "reset", "--hard", "HEAD", "--quiet" }, false, out outText);
        if (rc != 0) { Trace(traceFile, "ADD_FAIL branch=" + branch + " reset_rc=" + rc); return rc; }
        Trace(traceFile, "ADD_END branch=" + branch);
        return 0;
    }
}
'@
    [IO.File]::WriteAllText($raceShimSource, $raceShimBody, (New-Object System.Text.UTF8Encoding($false)))
    $runtimeDir = [Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()
    $cscPath = Join-Path $runtimeDir 'csc.exe'
    if (!(Test-Path -LiteralPath $cscPath)) { throw "csc.exe missing: $cscPath" }
    Invoke-Checked $cscPath @('-nologo', ('-out:' + $raceGitExe), $raceShimSource) | Out-Null

    $raceTasks = @(
        [ordered]@{ id = 'race-a'; title = 'Race A'; branch = 'worker/race-a'; plannedFiles = @('src/race-a-production.ts', 'src/race-shared.ts'); prompt = 'Create src/race-a-production.ts and commit it.'; maxAttempts = 1 },
        [ordered]@{ id = 'race-b'; title = 'Race B'; branch = 'worker/race-b'; plannedFiles = @('src/race-b-production.ts'); prompt = 'Create src/race-b-production.ts and commit it.'; maxAttempts = 1 }
    )
    $raceRun = Invoke-SchedulerRun -Name 'worktree-init-race' -Tasks $raceTasks -EnvOverrides @{
        FAKE_GH_MODE = 'ok'
        PATH = ($raceBinDir + ';' + $env:PATH)
        FAKE_GIT_TRACE = $raceTrace
        FAKE_GIT_REAL = $realGitPath
        FAKE_GIT_SLOW_BRANCH = 'worker/race-b'
        FAKE_GIT_SLOW_MODE = 'race'
        FAKE_GIT_SLOW_MS = '5000'
    } -ExtraArgs @(
        '-RepoSlug', 'test-owner/test-repo',
        '-GhExecutable', $fakeGh,
        '-MaxConcurrency', '2',
        '-DefaultMaxAttempts', '1',
        '-TotalTimeoutSeconds', '120'
    )
    $raceA = $raceRun.ById['race-a']
    $raceB = $raceRun.ById['race-b']
    $raceTraceLines = @()
    if (Test-Path -LiteralPath $raceTrace) { $raceTraceLines = @(Get-Content -LiteralPath $raceTrace | Where-Object { $_.Trim() }) }
    $addStartIdx = -1
    $addEndIdx = -1
    $addPartialLine = ''
    for ($i = 0; $i -lt $raceTraceLines.Count; $i++) {
        $line = $raceTraceLines[$i]
        if ($addStartIdx -lt 0 -and $line -match "`tADD_START branch=worker/race-b ") { $addStartIdx = $i }
        if ($line -match "`tADD_PARTIAL branch=worker/race-b ") { $addPartialLine = $line }
        if ($addEndIdx -lt 0 -and $line -match "`tADD_END branch=worker/race-b$") { $addEndIdx = $i }
    }
    $workerPreflightInWindow = 0
    $scanListInWindow = 0
    $scanListAfterEnd = 0
    for ($i = 0; $i -lt $raceTraceLines.Count; $i++) {
        $line = $raceTraceLines[$i]
        if ($addStartIdx -ge 0 -and $addEndIdx -gt $addStartIdx -and $i -gt $addStartIdx -and $i -lt $addEndIdx) {
            if ($line -match 'race-a' -and $line -match '--show-toplevel') { $workerPreflightInWindow++ }
            if ($line -match 'worktree list --porcelain') { $scanListInWindow++ }
        }
        if ($addEndIdx -ge 0 -and $i -gt $addEndIdx -and $line -match 'worktree list --porcelain') { $scanListAfterEnd++ }
    }
    $raceFetchCalls = @($raceTraceLines | Where-Object { $_ -match 'fetch --quiet origin main' }).Count
    Check 'scheduler_mode_no_duplicate_fetch' ($raceFetchCalls -eq 0) "git fetch --quiet origin main calls=$raceFetchCalls"
    $raceTraceAll = @(Get-TraceLines)
    $raceAStart = @($raceTraceAll | Where-Object { $_ -match "`trace-a`t1`tSTART$" } | Select-Object -First 1)
    $raceAStartAfterInitEnd = $false
    if ($raceAStart.Count -eq 1 -and $addEndIdx -ge 0) {
        $startTime = [datetime]::Parse($raceAStart[0].Split("`t")[0])
        $initEndTime = [datetime]::Parse($raceTraceLines[$addEndIdx].Split("`t")[0])
        $raceAStartAfterInitEnd = ($startTime -gt $initEndTime)
    }
    Check 'race_both_pass' ($raceA.Status -eq 'Pass' -and $raceB.Status -eq 'Pass' -and @($raceA.ProductionFiles) -contains 'src/race-a-production.ts' -and @($raceB.ProductionFiles) -contains 'src/race-b-production.ts') "race-a=$($raceA.Status):$($raceA.Error) race-b=$($raceB.Status):$($raceB.Error)"
    Check 'race_partial_state_observed' ($addStartIdx -ge 0 -and $addEndIdx -gt $addStartIdx -and $addPartialLine -match 'src/race-shared\.ts') "partial=$addPartialLine"
    Check 'race_window_had_worker_preflight' ($workerPreflightInWindow -ge 1) "worker A preflight calls inside init window=$workerPreflightInWindow"
    Check 'race_scan_blocked_during_init' ($scanListInWindow -eq 0 -and $scanListAfterEnd -ge 1) "scan worktree-list calls inside window=$scanListInWindow after end=$scanListAfterEnd"
    Check 'race_worker_a_started_after_init_end' $raceAStartAfterInitEnd 'race-a worker must start only after race-b worktree initialization finished'

    # --- Existing clean worktree reuse ---
    $reuseWt = Join-Path $wtRoot 'parallel-reuse-ok'
    Invoke-Checked 'git' @('-C', $repoDir, 'worktree', 'add', '-b', 'worker/reuse-ok', $reuseWt, $mainSha) | Out-Null
    $reuseTasks = @(
        [ordered]@{ id = 'reuse-ok'; title = 'Reuse Clean Worktree'; branch = 'worker/reuse-ok'; worktree = $reuseWt; reuseExistingWorktree = $true; plannedFiles = @('src/reuse-ok-production.ts'); prompt = 'Create src/reuse-ok-production.ts and commit it.'; maxAttempts = 1 }
    )
    $reuseRun = Invoke-SchedulerRun -Name 'reuse-clean-worktree' -Tasks $reuseTasks -EnvOverrides @{ FAKE_GH_MODE = 'ok' } -ExtraArgs @(
        '-RepoSlug', 'test-owner/test-repo',
        '-GhExecutable', $fakeGh,
        '-MaxConcurrency', '1',
        '-DefaultMaxAttempts', '1',
        '-TotalTimeoutSeconds', '120'
    )
    $reuseTask = $reuseRun.ById['reuse-ok']
    Check 'reuse_clean_worktree_pass' ($reuseTask.Status -eq 'Pass' -and $reuseTask.Attempts -eq 1 -and ([string]$reuseTask.CommitSha).Length -eq 40 -and @($reuseTask.ProductionFiles) -contains 'src/reuse-ok-production.ts' -and (Test-Path -LiteralPath $reuseWt)) "status=$($reuseTask.Status) error=$($reuseTask.Error)"

    # --- Worktree initialization failure: failed task must not leave a held lock that blocks the next task ---
    $failTasks = @(
        [ordered]@{ id = 'init-fail'; title = 'Init Fail'; branch = 'worker/init-fail'; plannedFiles = @('src/init-fail-production.ts'); prompt = 'Worktree initialization must fail.'; maxAttempts = 1 },
        [ordered]@{ id = 'after-fail-ok'; title = 'After Fail OK'; branch = 'worker/after-fail-ok'; plannedFiles = @('src/after-fail-ok-production.ts'); prompt = 'Create src/after-fail-ok-production.ts and commit it.'; maxAttempts = 1 }
    )
    $failRun = Invoke-SchedulerRun -Name 'worktree-init-failure' -Tasks $failTasks -EnvOverrides @{
        FAKE_GH_MODE = 'ok'
        PATH = ($raceBinDir + ';' + $env:PATH)
        FAKE_GIT_TRACE = $failTraceFile
        FAKE_GIT_REAL = $realGitPath
        FAKE_GIT_SLOW_BRANCH = 'worker/init-fail'
        FAKE_GIT_SLOW_MODE = 'fail'
    } -ExtraArgs @(
        '-RepoSlug', 'test-owner/test-repo',
        '-GhExecutable', $fakeGh,
        '-MaxConcurrency', '1',
        '-DefaultMaxAttempts', '1',
        '-TotalTimeoutSeconds', '120'
    )
    $initFailTask = $failRun.ById['init-fail']
    $afterFailTask = $failRun.ById['after-fail-ok']
    $lockFree = $false
    $lockPath = Join-Path $dataRoot 'worktree-init.lock'
    try {
        $lockStream = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
        $lockStream.Dispose()
        $lockFree = $true
    } catch {
        $lockFree = $false
    }
    $failTraceLines = @()
    if (Test-Path -LiteralPath $failTraceFile) { $failTraceLines = @(Get-Content -LiteralPath $failTraceFile | Where-Object { $_.Trim() }) }
    $initFailAttempted = @($failTraceLines | Where-Object { $_ -match "`tADD_FAIL branch=worker/init-fail" }).Count
    Check 'init_fail_task_failed' ($initFailTask.Status -eq 'Fail' -and ([string]$initFailTask.Error) -match '^worktree_create_failed:' -and $initFailTask.Attempts -eq 0 -and !(Test-Path -LiteralPath ([string]$initFailTask.Worktree)) -and !(Test-GitRef 'worker/init-fail') -and $initFailAttempted -ge 1) "status=$($initFailTask.Status) error=$($initFailTask.Error) attempted=$initFailAttempted"
    Check 'init_fail_recovery_next_task_pass' ($afterFailTask.Status -eq 'Pass' -and @($afterFailTask.ProductionFiles) -contains 'src/after-fail-ok-production.ts') "after-fail-ok=$($afterFailTask.Status):$($afterFailTask.Error)"
    Check 'init_fail_lock_released' $lockFree "worktree-init.lock still exclusively held at $lockPath"

    $ghCalls = @()
    if (Test-Path -LiteralPath $ghTraceFile) { $ghCalls = @(Get-Content -LiteralPath $ghTraceFile | Where-Object { $_.Trim() }) }
    $ghOkCalls = @($ghCalls | Where-Object { $_ -match "`tok`t" -and $_ -match 'test-owner/test-repo' })
    Check 'gh_pr_query_invoked_with_repo_slug' ($ghOkCalls.Count -ge 1) "expected fake gh calls with test-owner/test-repo, saw $($ghCalls.Count) calls"

    # PR query failures / incomplete output must block every task (including allowExistingOpenPr) without creating worktrees.
    $prCases = @(
        [pscustomobject]@{ Name = 'pr-exit1'; Mode = 'exit1'; ReasonPattern = '^gh_exit_1$'; Timeout = $false },
        [pscustomobject]@{ Name = 'pr-invalid-json'; Mode = 'invalid-json'; ReasonPattern = '^invalid_json'; Timeout = $false },
        [pscustomobject]@{ Name = 'pr-missing-fields'; Mode = 'missing-fields'; ReasonPattern = '^invalid_item:missing_headRefOid$'; Timeout = $false },
        [pscustomobject]@{ Name = 'pr-invalid-oid'; Mode = 'invalid-oid'; ReasonPattern = '^invalid_item:headRefOid$'; Timeout = $false },
        [pscustomobject]@{ Name = 'pr-truncated'; Mode = 'truncated'; ReasonPattern = '^truncated_limit_reached'; Timeout = $false },
        [pscustomobject]@{ Name = 'pr-timeout'; Mode = 'timeout'; ReasonPattern = '^gh_timeout'; Timeout = $true }
    )
    foreach ($case in $prCases) {
        $prefix = $case.Name
        $caseTasks = @(
            [ordered]@{ id = "$prefix-a"; title = "$prefix A"; branch = "worker/$prefix-a"; plannedFiles = @("src/$prefix-a-production.ts"); prompt = 'Blocked by unknown open PR state.' },
            [ordered]@{ id = "$prefix-b"; title = "$prefix B"; branch = "worker/$prefix-b"; plannedFiles = @("src/$prefix-b-production.ts"); prompt = 'Blocked even with allowExistingOpenPr.'; allowExistingOpenPr = $true }
        )
        $prExtra = @(
            '-RepoSlug', 'test-owner/test-repo',
            '-GhExecutable', $fakeGh,
            '-MaxConcurrency', '2',
            '-DefaultMaxAttempts', '1',
            '-TotalTimeoutSeconds', '60'
        )
        if ($case.Timeout) { $prExtra += @('-PrQueryTimeoutSeconds', '1') }
        $traceCountBeforePr = @(Get-TraceLines).Count
        $prRun = Invoke-SchedulerRun -Name $case.Name -Tasks $caseTasks -ExtraArgs $prExtra -EnvOverrides @{ FAKE_GH_MODE = $case.Mode }
        $status = [string]$prRun.Summary.OpenPrQuery.Status
        $reason = [string]$prRun.Summary.OpenPrQuery.Reason
        Check ("pr_unknown_" + $case.Mode + "_unknown_status") ($prRun.ExitCode -eq 1 -and $status -eq 'unknown' -and [bool]$prRun.Summary.OpenPrQuery.Applicable -and !([bool]$prRun.Summary.OpenPrQuery.Ok) -and $reason -match $case.ReasonPattern) "exit=$($prRun.ExitCode) status=$status reason=$reason expected=$($case.ReasonPattern)"
        if ($case.Mode -eq 'truncated') {
            Check 'pr_unknown_truncated_flag' ([bool]$prRun.Summary.OpenPrQuery.Truncated -and [int]$prRun.Summary.OpenPrQuery.Count -ge 200) "truncated=$($prRun.Summary.OpenPrQuery.Truncated) count=$($prRun.Summary.OpenPrQuery.Count)"
        }
        if ($case.Mode -eq 'timeout') {
            $ghPidFile = Join-Path $baseDir 'fake-gh-timeout.pid'
            $ghPid = 0
            if (Test-Path -LiteralPath $ghPidFile) { $ghPid = [int]((Get-Content -LiteralPath $ghPidFile -Raw).Trim()) }
            $ghAlive = $false
            if ($ghPid -gt 0) { $ghAlive = [bool](Get-Process -Id $ghPid -ErrorAction SilentlyContinue) }
            Check 'pr_unknown_timeout_kills_gh' ($ghPid -gt 0 -and !$ghAlive -and $prRun.Elapsed -lt 20) "ghPid=$ghPid alive=$ghAlive elapsed=$($prRun.Elapsed)"
        }
        $a = $prRun.ById["$prefix-a"]
        $b = $prRun.ById["$prefix-b"]
        Check ("pr_unknown_" + $case.Mode + "_blocks_both") ($a.Status -eq 'Fail' -and $b.Status -eq 'Fail' -and ([string]$a.Error) -match '^open_pr_query_unknown:' -and ([string]$b.Error) -match '^open_pr_query_unknown:' -and $a.Attempts -eq 0 -and $b.Attempts -eq 0) "a=$($a.Status):$($a.Error) b=$($b.Status):$($b.Error)"
        Check ("pr_unknown_" + $case.Mode + "_no_worktree_or_branch") (!(Test-Path -LiteralPath ([string]$a.Worktree)) -and !(Test-Path -LiteralPath ([string]$b.Worktree)) -and !(Test-GitRef "worker/$prefix-a") -and !(Test-GitRef "worker/$prefix-b")) 'blocked tasks must not create worktrees or branches'
        $newPrTrace = @(Get-TraceLines | Select-Object -Skip $traceCountBeforePr)
        $caseTrace = @($newPrTrace | Where-Object { $_ -match ("`t($prefix-a|$prefix-b)`t") }).Count
        $caseJobs = @(Get-ChildItem -LiteralPath (Join-Path $dataRoot 'jobs') -Directory -Filter "pd-$prefix-*" -ErrorAction SilentlyContinue).Count
        Check ("pr_unknown_" + $case.Mode + "_no_worker_or_job") ($caseTrace -eq 0 -and $newPrTrace.Count -eq 0 -and $caseJobs -eq 0) "trace=$($newPrTrace.Count) jobs=$caseJobs"
    }

    # Non-GitHub remote keeps not_applicable semantics; total timeout kills the worker tree and bounds runtime.
    Invoke-Checked 'git' @('-C', $repoDir, 'remote', 'set-url', 'origin', $plainRemoteUrl) | Out-Null
    $ghCallsBeforeTimeout = 0
    if (Test-Path -LiteralPath $ghTraceFile) { $ghCallsBeforeTimeout = @(Get-Content -LiteralPath $ghTraceFile | Where-Object { $_.Trim() }).Count }
    $traceCountBeforeTimeout = @(Get-TraceLines).Count
    $timeoutTasks = @(
        [ordered]@{ id = 'timeout-slow'; title = 'Timeout Slow'; branch = 'worker/timeout-slow'; plannedFiles = @('src/timeout-slow-production.ts'); prompt = 'Sleeps beyond total timeout.'; maxAttempts = 1 },
        [ordered]@{ id = 'timeout-pending'; title = 'Timeout Pending'; branch = 'worker/timeout-pending'; plannedFiles = @('src/timeout-pending-production.ts'); prompt = 'Stays pending until timeout.'; maxAttempts = 1 }
    )
    $timeoutRun = Invoke-SchedulerRun -Name 'timeout' -Tasks $timeoutTasks -EnvOverrides @{ FAKE_GH_MODE = 'ok' } -ExtraArgs @(
        '-MaxConcurrency', '1',
        '-DefaultMaxAttempts', '1',
        '-RetryBaseDelaySeconds', '0.2',
        '-RetryMaxDelaySeconds', '1',
        '-TotalTimeoutSeconds', '8',
        '-PrQueryTimeoutSeconds', '1'
    )
    $tSlow = $timeoutRun.ById['timeout-slow']
    $tPending = $timeoutRun.ById['timeout-pending']
    Check 'timeout_non_github_not_applicable' ([string]$timeoutRun.Summary.OpenPrQuery.Status -eq 'not_applicable' -and !([bool]$timeoutRun.Summary.OpenPrQuery.Applicable) -and !([bool]$timeoutRun.Summary.OpenPrQuery.Ok) -and $timeoutRun.Summary.OpenPrQuery.Reason -match 'not a GitHub remote') "status=$($timeoutRun.Summary.OpenPrQuery.Status) reason=$($timeoutRun.Summary.OpenPrQuery.Reason)"
    $ghCallsAfterTimeout = 0
    if (Test-Path -LiteralPath $ghTraceFile) { $ghCallsAfterTimeout = @(Get-Content -LiteralPath $ghTraceFile | Where-Object { $_.Trim() }).Count }
    Check 'timeout_not_applicable_skips_gh' ($ghCallsAfterTimeout -eq $ghCallsBeforeTimeout) "gh calls before=$ghCallsBeforeTimeout after=$ghCallsAfterTimeout"
    Check 'timeout_exit_and_bound' ($timeoutRun.ExitCode -eq 1 -and $timeoutRun.Elapsed -ge 2.0 -and $timeoutRun.Elapsed -lt 25) "exit=$($timeoutRun.ExitCode) elapsed=$($timeoutRun.Elapsed)"
    Check 'timeout_task_failed' ($tSlow.Status -eq 'Fail' -and ([string]$tSlow.Error) -eq 'total_timeout' -and $tSlow.Attempts -eq 1 -and $tPending.Status -eq 'Fail' -and ([string]$tPending.Error) -eq 'total_timeout' -and $tPending.Attempts -eq 0) "slow=$($tSlow.Status):$($tSlow.Error) pending=$($tPending.Status):$($tPending.Error)"
    $timeoutPidFile = Join-Path $baseDir 'timeout-slow.pid'
    $timeoutPid = 0
    if (Test-Path -LiteralPath $timeoutPidFile) { $timeoutPid = [int]((Get-Content -LiteralPath $timeoutPidFile -Raw).Trim()) }
    $timeoutAlive = $false
    if ($timeoutPid -gt 0) { $timeoutAlive = [bool](Get-Process -Id $timeoutPid -ErrorAction SilentlyContinue) }
    Check 'timeout_kills_worker_process' ($timeoutPid -gt 0 -and !$timeoutAlive) "workerPid=$timeoutPid alive=$timeoutAlive"
    $timeoutKillEvents = @($timeoutRun.Summary.Events | Where-Object { $_.Type -eq 'timeout_kill' -and $_.TaskId -eq 'timeout-slow' })
    Check 'timeout_kill_event_confirmed' ($timeoutKillEvents.Count -eq 1 -and ([string]$timeoutKillEvents[0].Message) -match 'exited=True') "timeout kill events=$($timeoutKillEvents.Count) message=$($timeoutKillEvents[0].Message)"
    $newTimeoutTrace = @(Get-TraceLines | Select-Object -Skip $traceCountBeforeTimeout)
    $slowTraceStart = @($newTimeoutTrace | Where-Object { $_ -match "`ttimeout-slow`t1`tSTART$" }).Count
    $slowTraceEnd = @($newTimeoutTrace | Where-Object { $_ -match "`ttimeout-slow`t1`tEND$" }).Count
    Check 'timeout_worker_never_finished' ($slowTraceStart -eq 1 -and $slowTraceEnd -eq 0) "START=$slowTraceStart END=$slowTraceEnd"
    $timeoutJobManifest = Join-Path $dataRoot ('jobs\' + [string]$tSlow.JobId + '\manifest.json')
    $timeoutManifestStatus = ''
    if (Test-Path -LiteralPath $timeoutJobManifest) {
        try { $timeoutManifestStatus = [string](([IO.File]::ReadAllText($timeoutJobManifest, [Text.Encoding]::UTF8) | ConvertFrom-Json).Status) } catch { $timeoutManifestStatus = 'unreadable' }
    }
    $timeoutCargo = Join-Path $dataRoot ('cargo-target\' + (Get-BranchStorageSlug 'worker/timeout-slow'))
    Check 'timeout_scene_preserved' ((Test-Path -LiteralPath ([string]$tSlow.Worktree)) -and (Test-GitRef 'worker/timeout-slow') -and (Test-Path -LiteralPath $timeoutJobManifest) -and (Test-Path -LiteralPath $timeoutCargo)) "worktree=$($tSlow.Worktree) jobStatus=$timeoutManifestStatus cargo=$timeoutCargo"
    Check 'timeout_pending_no_worktree' (!(Test-Path -LiteralPath ([string]$tPending.Worktree)) -and !(Test-GitRef 'worker/timeout-pending')) 'pending task timed out before any worktree or branch creation'

    # --- Dynamic dependency graph: default concurrency comes from ready tasks, not a fixed worker count ---
    $dynTasks = @(
        [ordered]@{ id = 'dyn-1'; title = 'Dyn 1'; branch = 'worker/dyn-1'; plannedFiles = @('src/dyn-1-production.ts'); prompt = 'Create src/dyn-1-production.ts and commit it.'; maxAttempts = 1 },
        [ordered]@{ id = 'dyn-2'; title = 'Dyn 2'; branch = 'worker/dyn-2'; plannedFiles = @('src/dyn-2-production.ts'); prompt = 'Create src/dyn-2-production.ts and commit it.'; maxAttempts = 1 },
        [ordered]@{ id = 'dyn-3'; title = 'Dyn 3'; branch = 'worker/dyn-3'; plannedFiles = @('src/dyn-3-production.ts'); prompt = 'Create src/dyn-3-production.ts and commit it.'; maxAttempts = 1 },
        [ordered]@{ id = 'dyn-4'; title = 'Dyn 4'; branch = 'worker/dyn-4'; plannedFiles = @('src/dyn-4-production.ts'); prompt = 'Create src/dyn-4-production.ts and commit it.'; maxAttempts = 1 },
        [ordered]@{ id = 'dyn-dep'; title = 'Dyn Dep'; branch = 'worker/dyn-dep'; dependsOn = @('dyn-1'); plannedFiles = @('src/dyn-dep-production.ts'); prompt = 'Create src/dyn-dep-production.ts and commit it.'; maxAttempts = 1 }
    )
    $dynRun = Invoke-SchedulerRun -Name 'dynamic-dependency-graph' -Tasks $dynTasks -ExtraArgs @(
        '-DefaultMaxAttempts', '1',
        '-TotalTimeoutSeconds', '180'
    )
    $dynSummary = $dynRun.Summary
    $dynEvents = @($dynSummary.Events)
    $dyn1PassIndex = -1
    $dynDepStartIndex = -1
    for ($i = 0; $i -lt $dynEvents.Count; $i++) {
        if ($dyn1PassIndex -lt 0 -and $dynEvents[$i].Type -eq 'task_pass' -and $dynEvents[$i].TaskId -eq 'dyn-1') { $dyn1PassIndex = $i }
        if ($dynDepStartIndex -lt 0 -and $dynEvents[$i].Type -eq 'worker_start' -and $dynEvents[$i].TaskId -eq 'dyn-dep') { $dynDepStartIndex = $i }
    }
    Check 'dynamic_default_policy' ([int]$dynSummary.MaxConcurrency -eq 0 -and [string]$dynSummary.ConcurrencyPolicy -eq 'dependency_graph') "maxConcurrency=$($dynSummary.MaxConcurrency) policy=$($dynSummary.ConcurrencyPolicy)"
    Check 'dynamic_graph_audit' ([int]$dynSummary.DependencyGraph.NodeCount -eq 5 -and [int]$dynSummary.DependencyGraph.EdgeCount -eq 1 -and @($dynSummary.DependencyGraph.CycleNodes).Count -eq 0 -and @($dynSummary.DependencyGraph.TopologicalOrder).Count -eq 5) "graph=$($dynSummary.DependencyGraph | ConvertTo-Json -Depth 4 -Compress)"
    Check 'dynamic_all_pass' (@($dynRun.Summary.Tasks | Where-Object { $_.Status -ne 'Pass' }).Count -eq 0) "statuses=$((@($dynRun.Summary.Tasks | ForEach-Object { "$($_.Id):$($_.Status):$($_.Error)" })) -join ';')"
    $dynEffectiveLimit = [int]$dynSummary.AutoConcurrency.EffectiveLimit
    $dynExpectedPeak = [Math]::Min(4, [Math]::Max(1, $dynEffectiveLimit))
    Check 'dynamic_peak_equals_ready_tasks' ([int]$dynSummary.Concurrency.MaxConcurrentWorkers -eq $dynExpectedPeak -and [int]$dynSummary.Concurrency.MaxConcurrentWorkers -ge 1) "max=$($dynSummary.Concurrency.MaxConcurrentWorkers) expected=$dynExpectedPeak limit=$dynEffectiveLimit intervals=$($dynSummary.Concurrency.WorkerAttemptIntervals)"
    Check 'dynamic_dependency_starts_after_pass' ($dyn1PassIndex -ge 0 -and $dynDepStartIndex -gt $dyn1PassIndex) "dyn1Pass=$dyn1PassIndex dynDepStart=$dynDepStartIndex"
    Check 'dynamic_auto_bounded_by_ready_tasks' ([string]$dynSummary.AutoConcurrency.Mode -eq 'auto' -and [int]$dynSummary.AutoConcurrency.InitialReadyTaskCount -eq 4 -and [int]$dynSummary.Concurrency.MaxConcurrentWorkers -le 4) "mode=$($dynSummary.AutoConcurrency.Mode) ready=$($dynSummary.AutoConcurrency.InitialReadyTaskCount) peak=$($dynSummary.Concurrency.MaxConcurrentWorkers)"
    Check 'dependency_semantics_scheduling_only' ([string]$dynSummary.DependencyGraph.Semantics -eq 'depends_on_is_scheduling_wait_only;no_upstream_commit_inheritance') "semantics=$($dynSummary.DependencyGraph.Semantics)"
    Check 'dependency_no_upstream_commit_inheritance' ($dynRun.ById['dyn-dep'].BaseHead -eq $mainSha -and [string]$dynRun.ById['dyn-dep'].CommitSha -ne [string]$dynRun.ById['dyn-1'].CommitSha -and ([string]$dynRun.ById['dyn-dep'].CommitSha).Length -eq 40) "baseHead=$($dynRun.ById['dyn-dep'].BaseHead) depCommit=$($dynRun.ById['dyn-dep'].CommitSha) upstreamCommit=$($dynRun.ById['dyn-1'].CommitSha)"

    # --- Dependency cycle rejection: fail fast, launch no cycle worker, keep independent tasks running ---
    $cycleWtA = Join-Path $wtRoot 'parallel-cycle-a'
    $cycleTasks = @(
        [ordered]@{ id = 'cycle-a'; title = 'Cycle A'; branch = 'worker/cycle-a'; worktree = $cycleWtA; dependsOn = @('cycle-b'); plannedFiles = @('src/cycle-a-production.ts'); prompt = 'Cycle A.'; maxAttempts = 1 },
        [ordered]@{ id = 'cycle-b'; title = 'Cycle B'; branch = 'worker/cycle-b'; dependsOn = @('cycle-a'); plannedFiles = @('src/cycle-b-production.ts'); prompt = 'Cycle B.'; maxAttempts = 1 },
        [ordered]@{ id = 'cycle-child'; title = 'Cycle Child'; branch = 'worker/cycle-child'; dependsOn = @('cycle-a'); plannedFiles = @('src/cycle-child-production.ts'); prompt = 'Cycle child.'; maxAttempts = 1 },
        [ordered]@{ id = 'cycle-ok'; title = 'Cycle OK'; branch = 'worker/cycle-ok'; plannedFiles = @('src/cycle-ok-production.ts'); prompt = 'Create src/cycle-ok-production.ts and commit it.'; maxAttempts = 1 }
    )
    $cycleTraceBefore = @(Get-TraceLines).Count
    $cycleRun = Invoke-SchedulerRun -Name 'dependency-cycle' -Tasks $cycleTasks -ExtraArgs @(
        '-DefaultMaxAttempts', '1',
        '-TotalTimeoutSeconds', '30'
    )
    $cycleA = $cycleRun.ById['cycle-a']
    $cycleB = $cycleRun.ById['cycle-b']
    $cycleChild = $cycleRun.ById['cycle-child']
    $cycleOk = $cycleRun.ById['cycle-ok']
    $cycleNewTrace = @(Get-TraceLines | Select-Object -Skip $cycleTraceBefore)
    $cycleTraceHits = @($cycleNewTrace | Where-Object { $_ -match "`t(cycle-a|cycle-b|cycle-child)`t" }).Count
    $cycleEvents = @($cycleRun.Summary.Events | Where-Object { $_.Type -eq 'dependency_cycle_rejected' })
    Check 'cycle_rejected_fast' ($cycleRun.ExitCode -eq 1 -and $cycleRun.Elapsed -lt 25 -and $cycleEvents.Count -eq 1) "exit=$($cycleRun.ExitCode) elapsed=$($cycleRun.Elapsed) events=$($cycleEvents.Count)"
    Check 'cycle_nodes_marked' ($cycleA.Status -eq 'Fail' -and $cycleB.Status -eq 'Fail' -and ([string]$cycleA.Error) -match '^dependency_cycle:' -and ([string]$cycleB.Error) -match '^dependency_cycle:' -and @($cycleRun.Summary.DependencyGraph.CycleNodes).Count -eq 2) "a=$($cycleA.Status):$($cycleA.Error) b=$($cycleB.Status):$($cycleB.Error) cycles=$(@($cycleRun.Summary.DependencyGraph.CycleNodes) -join ',')"
    Check 'cycle_dependent_failed' ($cycleChild.Status -eq 'Fail' -and ([string]$cycleChild.Error) -eq 'dependency_failed:cycle-a' -and $cycleChild.Attempts -eq 0) "child=$($cycleChild.Status):$($cycleChild.Error) attempts=$($cycleChild.Attempts)"
    Check 'cycle_no_worker_or_worktree' ($cycleA.Attempts -eq 0 -and $cycleB.Attempts -eq 0 -and $cycleTraceHits -eq 0 -and !(Test-Path -LiteralPath $cycleWtA) -and !(Test-GitRef 'worker/cycle-a')) "attempts=$($cycleA.Attempts)/$($cycleB.Attempts) trace=$cycleTraceHits"
    Check 'cycle_independent_task_pass' ($cycleOk.Status -eq 'Pass' -and @($cycleOk.ProductionFiles) -contains 'src/cycle-ok-production.ts') "cycle-ok=$($cycleOk.Status):$($cycleOk.Error)"

    # --- Verification result cache: exact commit + command plan + dependency fingerprint reuse, input change invalidates ---
    $cacheBuildCmd = @'
Add-Content -LiteralPath (Join-Path $env:PARALLEL_TEST_DIR 'cache-build.count') -Value 'x'
Start-Sleep -Milliseconds 200
exit 0
'@
    $cacheTestCmd = @'
Add-Content -LiteralPath (Join-Path $env:PARALLEL_TEST_DIR 'cache-test.count') -Value 'x'
Start-Sleep -Milliseconds 200
exit 0
'@
    $cacheCiCmd = @'
Add-Content -LiteralPath (Join-Path $env:PARALLEL_TEST_DIR 'cache-ci.count') -Value 'x'
Start-Sleep -Milliseconds 200
exit 0
'@
    $cacheTestInvalidatedCmd = @'
Add-Content -LiteralPath (Join-Path $env:PARALLEL_TEST_DIR 'cache-test-invalidated.count') -Value 'x'
Start-Sleep -Milliseconds 200
exit 0
'@
    function New-CacheTask([string]$Suffix, [string]$TestCommandText) {
        return [ordered]@{
            id = 'cache-task'
            title = 'Cache Task ' + $Suffix
            branch = 'worker/cache-task-' + $Suffix
            worktree = (Join-Path $wtRoot ('parallel-cache-task-' + $Suffix))
            plannedFiles = @('src/cache-task-production.ts')
            prompt = 'Create src/cache-task-production.ts and commit it.'
            buildCommand = $cacheBuildCmd
            testCommand = $TestCommandText
            ciWaitCommand = $cacheCiCmd
            maxAttempts = 1
        }
    }
    $cacheRun1 = Invoke-SchedulerRun -Name 'verify-cache-seed' -Tasks @((New-CacheTask '1' $cacheTestCmd)) -ExtraArgs @(
        '-DefaultMaxAttempts', '1',
        '-TotalTimeoutSeconds', '60'
    )
    $cacheTask1 = $cacheRun1.ById['cache-task']
    $cacheCommit1 = [string]$cacheTask1.CommitSha
    $cacheBuildLines1 = @(Get-Content -LiteralPath (Join-Path $baseDir 'cache-build.count') -ErrorAction SilentlyContinue).Count
    $cacheTestLines1 = @(Get-Content -LiteralPath (Join-Path $baseDir 'cache-test.count') -ErrorAction SilentlyContinue).Count
    $cacheCiLines1 = @(Get-Content -LiteralPath (Join-Path $baseDir 'cache-ci.count') -ErrorAction SilentlyContinue).Count
    Check 'cache_seed_pass' ($cacheTask1.Status -eq 'Pass' -and $cacheCommit1.Length -eq 40 -and $cacheTask1.BuildExitCode -eq 0 -and $cacheTask1.TestExitCode -eq 0 -and $cacheTask1.CiExitCode -eq 0 -and !$cacheTask1.BuildCacheHit -and !$cacheTask1.TestCacheHit -and !$cacheTask1.CiCacheHit) "status=$($cacheTask1.Status) error=$($cacheTask1.Error) commit=$cacheCommit1"
    Check 'cache_seed_ran_once' ($cacheBuildLines1 -eq 1 -and $cacheTestLines1 -eq 1 -and $cacheCiLines1 -eq 1 -and [int]$cacheRun1.Summary.VerifyCache.Lookups -ge 3 -and [int]$cacheRun1.Summary.VerifyCache.Writes -ge 3) "build=$cacheBuildLines1 test=$cacheTestLines1 ci=$cacheCiLines1 cache=$($cacheRun1.Summary.VerifyCache | ConvertTo-Json -Compress)"
    $cacheRun2 = Invoke-SchedulerRun -Name 'verify-cache-hit' -Tasks @((New-CacheTask '2' $cacheTestCmd)) -ExtraArgs @(
        '-DefaultMaxAttempts', '1',
        '-TotalTimeoutSeconds', '60'
    )
    $cacheTask2 = $cacheRun2.ById['cache-task']
    $cacheBuildLines2 = @(Get-Content -LiteralPath (Join-Path $baseDir 'cache-build.count') -ErrorAction SilentlyContinue).Count
    $cacheTestLines2 = @(Get-Content -LiteralPath (Join-Path $baseDir 'cache-test.count') -ErrorAction SilentlyContinue).Count
    $cacheCiLines2 = @(Get-Content -LiteralPath (Join-Path $baseDir 'cache-ci.count') -ErrorAction SilentlyContinue).Count
    $cacheHitEvents2 = @($cacheRun2.Summary.Events | Where-Object { $_.Type -eq 'verify_cache_hit' }).Count
    $cacheVerifyStarts2 = @($cacheRun2.Summary.Events | Where-Object { $_.Type -eq 'verify_start' }).Count
    Check 'cache_hit_same_exact_commit' ($cacheTask2.Status -eq 'Pass' -and [string]$cacheTask2.CommitSha -eq $cacheCommit1 -and $cacheTask2.BuildCacheHit -and $cacheTask2.TestCacheHit -and $cacheTask2.CiCacheHit -and $cacheTask2.BuildExitCode -eq 0 -and $cacheTask2.TestExitCode -eq 0 -and $cacheTask2.CiExitCode -eq 0) "status=$($cacheTask2.Status) commit=$($cacheTask2.CommitSha) expected=$cacheCommit1 hits=$($cacheTask2.BuildCacheHit)/$($cacheTask2.TestCacheHit)/$($cacheTask2.CiCacheHit)"
    Check 'cache_hit_skips_commands' ($cacheBuildLines2 -eq 1 -and $cacheTestLines2 -eq 1 -and $cacheCiLines2 -eq 1 -and $cacheHitEvents2 -eq 3 -and $cacheVerifyStarts2 -eq 0 -and [int]$cacheRun2.Summary.VerifyCache.Hits -ge 3 -and [int]$cacheRun2.Summary.VerifyCache.Writes -eq 0) "build=$cacheBuildLines2 test=$cacheTestLines2 ci=$cacheCiLines2 hits=$cacheHitEvents2 starts=$cacheVerifyStarts2 cache=$($cacheRun2.Summary.VerifyCache | ConvertTo-Json -Compress)"
    $cacheRun3 = Invoke-SchedulerRun -Name 'verify-cache-invalidated' -Tasks @((New-CacheTask '3' $cacheTestInvalidatedCmd)) -ExtraArgs @(
        '-DefaultMaxAttempts', '1',
        '-TotalTimeoutSeconds', '60'
    )
    $cacheTask3 = $cacheRun3.ById['cache-task']
    $cacheBuildLines3 = @(Get-Content -LiteralPath (Join-Path $baseDir 'cache-build.count') -ErrorAction SilentlyContinue).Count
    $cacheCiLines3 = @(Get-Content -LiteralPath (Join-Path $baseDir 'cache-ci.count') -ErrorAction SilentlyContinue).Count
    $cacheInvalidatedLines = @(Get-Content -LiteralPath (Join-Path $baseDir 'cache-test-invalidated.count') -ErrorAction SilentlyContinue).Count
    Check 'cache_input_change_invalidates' ($cacheTask3.Status -eq 'Pass' -and [string]$cacheTask3.CommitSha -eq $cacheCommit1 -and !$cacheTask3.BuildCacheHit -and !$cacheTask3.TestCacheHit -and !$cacheTask3.CiCacheHit -and $cacheBuildLines3 -eq 2 -and $cacheCiLines3 -eq 2 -and $cacheInvalidatedLines -eq 1) "status=$($cacheTask3.Status) commit=$($cacheTask3.CommitSha) hits=$($cacheTask3.BuildCacheHit)/$($cacheTask3.TestCacheHit)/$($cacheTask3.CiCacheHit) build=$cacheBuildLines3 ci=$cacheCiLines3 invalidated=$cacheInvalidatedLines"

    # --- Failure classification and targeted repair: test failure returns to worker; CI failure retries only CI node ---
    $repairRun = Invoke-SchedulerRun -Name 'repair-test-failure' -Tasks @(
        [ordered]@{ id = 'repair-task'; title = 'Repair Task'; branch = 'worker/repair-task'; plannedFiles = @('src/repair-task-production.ts'); prompt = 'Create src/repair-task-production.ts and fix test failure with a new production commit.'; testCommand = "if (!(Select-String -LiteralPath 'src/repair-task-production.ts' -Pattern 'fixed = true' -Quiet)) { exit 7 }; exit 0"; maxAttempts = 2; retryBaseDelaySeconds = 0.2 }
    ) -ExtraArgs @(
        '-DefaultMaxAttempts', '2',
        '-RetryBaseDelaySeconds', '0.2',
        '-RetryMaxDelaySeconds', '1',
        '-TotalTimeoutSeconds', '60'
    )
    $repairTask = $repairRun.ById['repair-task']
    $repairAttempts = @($repairTask.AttemptHistory)
    $repairPromptDir = Join-Path (Split-Path -Path $repairRun.SummaryPath -Parent) 'prompts'
    $repairPrompt2 = Join-Path $repairPromptDir 'task-repair-task-attempt-2.md'
    $repairPromptText = ''
    if (Test-Path -LiteralPath $repairPrompt2) { $repairPromptText = [IO.File]::ReadAllText($repairPrompt2, [Text.Encoding]::UTF8) }
    Check 'repair_test_pass_second_attempt' ($repairTask.Status -eq 'Pass' -and $repairTask.Attempts -eq 2 -and $repairTask.TestExitCode -eq 0 -and @($repairTask.RepairRecords).Count -eq 1 -and [string]$repairTask.RepairRecords[0].Node -eq 'worker' -and [string]$repairTask.RepairRecords[0].Stage -eq 'test' -and [int]$repairTask.RepairRecords[0].ExitCode -eq 7) "status=$($repairTask.Status) attempts=$($repairTask.Attempts) error=$($repairTask.Error) repairs=$(@($repairTask.RepairRecords).Count)"
    Check 'repair_new_production_commit' ($repairAttempts.Count -eq 2 -and ([string]$repairAttempts[0].CommitSha).Length -eq 40 -and ([string]$repairAttempts[1].CommitSha).Length -eq 40 -and [string]$repairAttempts[0].CommitSha -ne [string]$repairAttempts[1].CommitSha -and [string]$repairAttempts[0].Outcome -eq 'repair' -and [string]$repairAttempts[1].Outcome -eq 'pass') "attempts=$($repairAttempts | ConvertTo-Json -Depth 3 -Compress)"
    Check 'repair_prompt_has_context' ($repairPromptText -match 'Repair context' -and $repairPromptText -match 'FailureClass: test_failed' -and $repairPromptText -match 'RepairNode: worker') "prompt=$repairPrompt2 exists=$(Test-Path -LiteralPath $repairPrompt2) text=$($repairPromptText.Substring([Math]::Max(0, $repairPromptText.Length - 500)))"

    $ciRepairTestCmd = @'
Add-Content -LiteralPath (Join-Path $env:PARALLEL_TEST_DIR 'ci-repair-test.count') -Value 'x'
exit 0
'@
    $ciRepairCiCmd = @'
$counter = Join-Path $env:PARALLEL_TEST_DIR 'ci-repair-ci.count'
$count = 0
if (Test-Path -LiteralPath $counter) { $count = @(Get-Content -LiteralPath $counter).Count }
Add-Content -LiteralPath $counter -Value 'x'
if ($count -lt 1) { exit 5 }
exit 0
'@
    $ciRepairRun = Invoke-SchedulerRun -Name 'repair-ci-failure' -Tasks @(
        [ordered]@{ id = 'ci-repair-task'; title = 'CI Repair Task'; branch = 'worker/ci-repair-task'; plannedFiles = @('src/ci-repair-task-production.ts'); prompt = 'Create src/ci-repair-task-production.ts and commit it.'; testCommand = $ciRepairTestCmd; ciWaitCommand = $ciRepairCiCmd; maxAttempts = 2; retryBaseDelaySeconds = 0.2 }
    ) -ExtraArgs @(
        '-DefaultMaxAttempts', '2',
        '-RetryBaseDelaySeconds', '0.2',
        '-RetryMaxDelaySeconds', '1',
        '-TotalTimeoutSeconds', '60'
    )
    $ciRepairTask = $ciRepairRun.ById['ci-repair-task']
    $ciRepairEvents = @($ciRepairRun.Summary.Events)
    $ciRepairWorkerStarts = @($ciRepairEvents | Where-Object { $_.Type -eq 'worker_start' -and $_.TaskId -eq 'ci-repair-task' }).Count
    $ciRepairCiStarts = @($ciRepairEvents | Where-Object { $_.Type -eq 'verify_start' -and $_.TaskId -eq 'ci-repair-task' -and ([string]$_.Message) -match 'kind=ciwait' }).Count
    $ciRepairTestLines = @(Get-Content -LiteralPath (Join-Path $baseDir 'ci-repair-test.count') -ErrorAction SilentlyContinue).Count
    $ciRepairCiLines = @(Get-Content -LiteralPath (Join-Path $baseDir 'ci-repair-ci.count') -ErrorAction SilentlyContinue).Count
    Check 'ci_repair_pass_without_worker_rerun' ($ciRepairTask.Status -eq 'Pass' -and $ciRepairTask.Attempts -eq 1 -and $ciRepairTask.CiAttempts -eq 2 -and $ciRepairTask.TestExitCode -eq 0 -and $ciRepairTask.CiExitCode -eq 0 -and @($ciRepairTask.RepairRecords).Count -eq 1 -and [string]$ciRepairTask.RepairRecords[0].Node -eq 'ci' -and [string]$ciRepairTask.RepairRecords[0].Stage -eq 'ciwait' -and [int]$ciRepairTask.RepairRecords[0].ExitCode -eq 5) "status=$($ciRepairTask.Status) attempts=$($ciRepairTask.Attempts) ciAttempts=$($ciRepairTask.CiAttempts) error=$($ciRepairTask.Error)"
    Check 'ci_repair_targeted_ci_only' ($ciRepairWorkerStarts -eq 1 -and $ciRepairCiStarts -eq 2 -and $ciRepairTestLines -eq 1 -and $ciRepairCiLines -eq 2) "workerStarts=$ciRepairWorkerStarts ciStarts=$ciRepairCiStarts test=$ciRepairTestLines ci=$ciRepairCiLines"

    # --- Resume verification only for an existing exact production commit (no Worker relaunch) ---
    $resumeWt = Join-Path $wtRoot 'parallel-resume-ok'
    Invoke-Checked 'git' @('-C', $repoDir, 'worktree', 'add', '-b', 'worker/resume-ok', $resumeWt, $mainSha) | Out-Null
    [IO.File]::WriteAllText((Join-Path $resumeWt 'src\resume-ok-production.ts'), "export const resume = true;`n", (New-Object System.Text.UTF8Encoding($false)))
    Invoke-Checked 'git' @('-C', $resumeWt, 'add', 'src/resume-ok-production.ts') | Out-Null
    Invoke-Checked 'git' @('-C', $resumeWt, '-c', 'user.email=resume-test@example.invalid', '-c', 'user.name=Resume Test', 'commit', '-m', 'feat: resume production commit') | Out-Null
    $resumeCommit = (Invoke-Checked 'git' @('-C', $resumeWt, 'rev-parse', 'HEAD')).Trim()
    $resumeTestCmd = @'
Add-Content -LiteralPath (Join-Path $env:PARALLEL_TEST_DIR 'resume-verify.count') -Value 'x'
exit 0
'@
    $resumeTraceBefore = @(Get-TraceLines).Count
    $resumeTaskDef = [ordered]@{
        id = 'resume-ok'
        title = 'Resume Verification'
        branch = 'worker/resume-ok'
        worktree = $resumeWt
        baseSha = $mainSha
        reuseExistingWorktree = $true
        resumeVerificationOnly = $true
        resumeCommitSha = $resumeCommit
        plannedFiles = @('src/resume-ok-production.ts')
        prompt = ''
        testCommand = $resumeTestCmd
        maxAttempts = 1
    }
    $resumeRun = Invoke-SchedulerRun -Name 'resume-verification' -Tasks @($resumeTaskDef) -ExtraArgs @(
        '-DefaultMaxAttempts', '1',
        '-TotalTimeoutSeconds', '60'
    )
    $resumeTask = $resumeRun.ById['resume-ok']
    $resumeEvents = @($resumeRun.Summary.Events)
    $resumeNewTrace = @(Get-TraceLines | Select-Object -Skip $resumeTraceBefore)
    $resumeTraceHits = @($resumeNewTrace | Where-Object { $_ -match "`tresume-ok`t" }).Count
    $resumeMarkerLines = @(Get-Content -LiteralPath (Join-Path $baseDir 'resume-verify.count') -ErrorAction SilentlyContinue).Count
    Check 'resume_verification_pass' ($resumeTask.Status -eq 'Pass' -and $resumeTask.Attempts -eq 0 -and $resumeTask.ResumedVerification -and [string]$resumeTask.CommitSha -eq $resumeCommit -and $resumeTask.TestExitCode -eq 0 -and @($resumeTask.ProductionFiles) -contains 'src/resume-ok-production.ts') "status=$($resumeTask.Status) attempts=$($resumeTask.Attempts) resumed=$($resumeTask.ResumedVerification) commit=$($resumeTask.CommitSha) test=$($resumeTask.TestExitCode) error=$($resumeTask.Error)"
    Check 'resume_verification_no_worker' ($resumeTraceHits -eq 0 -and @($resumeEvents | Where-Object { $_.Type -eq 'worker_start' -and $_.TaskId -eq 'resume-ok' }).Count -eq 0 -and @($resumeEvents | Where-Object { $_.Type -eq 'resume_verification_start' -and $_.TaskId -eq 'resume-ok' }).Count -eq 1 -and $resumeMarkerLines -eq 1) "trace=$resumeTraceHits marker=$resumeMarkerLines events=$(@($resumeEvents | Where-Object { $_.Type -eq 'resume_verification_start' }).Count)"
    $resumeTask2Def = [ordered]@{
        id = 'resume-ok-cached'
        title = 'Resume Verification Cached'
        branch = 'worker/resume-ok'
        worktree = $resumeWt
        baseSha = $mainSha
        reuseExistingWorktree = $true
        resumeVerificationOnly = $true
        resumeCommitSha = $resumeCommit
        plannedFiles = @('src/resume-ok-production.ts')
        prompt = ''
        testCommand = $resumeTestCmd
        maxAttempts = 1
    }
    $resumeRun2 = Invoke-SchedulerRun -Name 'resume-verification-cache-hit' -Tasks @($resumeTask2Def) -ExtraArgs @(
        '-DefaultMaxAttempts', '1',
        '-TotalTimeoutSeconds', '60'
    )
    $resumeTask2 = $resumeRun2.ById['resume-ok-cached']
    $resumeMarkerLines2 = @(Get-Content -LiteralPath (Join-Path $baseDir 'resume-verify.count') -ErrorAction SilentlyContinue).Count
    Check 'resume_verification_cache_hit' ($resumeTask2.Status -eq 'Pass' -and $resumeTask2.ResumedVerification -and [string]$resumeTask2.CommitSha -eq $resumeCommit -and $resumeTask2.TestCacheHit -and $resumeTask2.TestExitCode -eq 0 -and $resumeMarkerLines2 -eq 1) "status=$($resumeTask2.Status) cacheHit=$($resumeTask2.TestCacheHit) marker=$resumeMarkerLines2 error=$($resumeTask2.Error)"

    # --- Default auto concurrency: finite resource bound, never unbounded ---
    $autoDefaultTasks = @()
    for ($autoIndex = 1; $autoIndex -le 10; $autoIndex++) {
        $autoDefaultTasks += [ordered]@{ id = "auto-$autoIndex"; title = "Auto $autoIndex"; branch = "worker/auto-$autoIndex"; plannedFiles = @("src/auto-$autoIndex-production.ts"); prompt = "Create src/auto-$autoIndex-production.ts and commit it."; maxAttempts = 1 }
    }
    $autoDefaultRun = Invoke-SchedulerRun -Name 'auto-concurrency-default' -Tasks $autoDefaultTasks -ExtraArgs @(
        '-DefaultMaxAttempts', '1',
        '-TotalTimeoutSeconds', '300'
    )
    $autoDefaultSummary = $autoDefaultRun.Summary
    $autoDefaultDiag = $autoDefaultSummary.AutoConcurrency
    $autoDefaultLimit = [int]$autoDefaultDiag.EffectiveLimit
    $autoDefaultHardCap = [int]$autoDefaultDiag.HardCap
    $autoDefaultPeak = [int]$autoDefaultSummary.Concurrency.MaxConcurrentWorkers
    Check 'auto_default_all_pass' (@($autoDefaultSummary.Tasks | Where-Object { $_.Status -ne 'Pass' }).Count -eq 0) "statuses=$((@($autoDefaultSummary.Tasks | ForEach-Object { "$($_.Id):$($_.Status):$($_.Error)" })) -join ';')"
    Check 'auto_default_finite_limit' ([string]$autoDefaultDiag.Mode -eq 'auto' -and [bool]$autoDefaultDiag.ResourceProbeOk -and -not [bool]$autoDefaultDiag.Fallback -and $autoDefaultLimit -ge 1 -and $autoDefaultLimit -le $autoDefaultHardCap -and $autoDefaultHardCap -gt 0 -and $autoDefaultHardCap -le 8 -and $autoDefaultLimit -lt 10) "diag=$($autoDefaultDiag | ConvertTo-Json -Compress)"
    Check 'auto_default_peak_within_limit' ($autoDefaultPeak -ge [Math]::Min(2, $autoDefaultLimit) -and $autoDefaultPeak -le $autoDefaultLimit -and $autoDefaultPeak -lt 10) "peak=$autoDefaultPeak limit=$autoDefaultLimit"

    # --- Resource detection failure: safe conservative fallback, never infinite ---
    $autoFallbackTasks = @(
        [ordered]@{ id = 'auto-fallback-1'; title = 'Auto Fallback 1'; branch = 'worker/auto-fallback-1'; plannedFiles = @('src/auto-fallback-1-production.ts'); prompt = 'Create src/auto-fallback-1-production.ts and commit it.'; maxAttempts = 1 },
        [ordered]@{ id = 'auto-fallback-2'; title = 'Auto Fallback 2'; branch = 'worker/auto-fallback-2'; plannedFiles = @('src/auto-fallback-2-production.ts'); prompt = 'Create src/auto-fallback-2-production.ts and commit it.'; maxAttempts = 1 },
        [ordered]@{ id = 'auto-fallback-3'; title = 'Auto Fallback 3'; branch = 'worker/auto-fallback-3'; plannedFiles = @('src/auto-fallback-3-production.ts'); prompt = 'Create src/auto-fallback-3-production.ts and commit it.'; maxAttempts = 1 }
    )
    $autoFallbackRun = Invoke-SchedulerRun -Name 'auto-concurrency-resource-failure' -Tasks $autoFallbackTasks -EnvOverrides @{
        FAKE_GH_MODE = 'ok'
        FUND_BOLL_LEDGER_FORCE_RESOURCE_PROBE_FAILURE = '1'
    } -ExtraArgs @(
        '-DefaultMaxAttempts', '1',
        '-TotalTimeoutSeconds', '180'
    )
    $autoFallbackSummary = $autoFallbackRun.Summary
    $autoFallbackDiag = $autoFallbackSummary.AutoConcurrency
    $autoFallbackEvents = @($autoFallbackSummary.Events | Where-Object { $_.Type -eq 'concurrency_limit' })
    Check 'auto_fallback_all_pass' (@($autoFallbackSummary.Tasks | Where-Object { $_.Status -ne 'Pass' }).Count -eq 0) "statuses=$((@($autoFallbackSummary.Tasks | ForEach-Object { "$($_.Id):$($_.Status):$($_.Error)" })) -join ';')"
    Check 'auto_fallback_conservative_limit' ([string]$autoFallbackDiag.Mode -eq 'auto' -and -not [bool]$autoFallbackDiag.ResourceProbeOk -and [bool]$autoFallbackDiag.Fallback -and [int]$autoFallbackDiag.EffectiveLimit -eq 1 -and [int]$autoFallbackDiag.ResourceLimit -eq 1 -and ([string]$autoFallbackDiag.Reason) -match 'forced resource probe failure') "diag=$($autoFallbackDiag | ConvertTo-Json -Compress)"
    Check 'auto_fallback_peak_one' ([int]$autoFallbackSummary.Concurrency.MaxConcurrentWorkers -eq 1 -and $autoFallbackEvents.Count -eq 1 -and ([string]$autoFallbackEvents[0].Message) -match 'fallback=True') "peak=$($autoFallbackSummary.Concurrency.MaxConcurrentWorkers) events=$($autoFallbackEvents.Count) message=$($autoFallbackEvents[0].Message)"

    # --- Measured worker process-tree memory sampling (real Windows process data) ---
    $mb = [long]1048576
    $mT1 = '639000000000000001'
    $mT2 = '639000000000000002'
    $sampleProbeFile = Join-Path $baseDir 'memory-sampling-probe.json'
    $sampleProbeSpec = [ordered]@{
        Workers = @(
            [ordered]@{ TaskId = 'mem-w1'; Attempt = 1; WorkerPid = 100; WorkerCreationTicks = $mT1 },
            [ordered]@{ TaskId = 'mem-w2'; Attempt = 1; WorkerPid = 300; WorkerCreationTicks = $mT2; TrackedDescendants = @{ '200' = $mT1 } }
        )
        Frames = @(
            [ordered]@{
                Time = '2027-01-02T04:00:01.0000000Z'
                Snapshot = @(
                    [ordered]@{ ProcessId = 100; ParentProcessId = 1; CreationDate = $mT1; Name = 'powershell.exe'; WorkingSetSize = [long](50 * $mb); PeakWorkingSetSize = [long](60 * $mb / 1024) },
                    [ordered]@{ ProcessId = 200; ParentProcessId = 100; CreationDate = $mT1; Name = 'claude.exe'; WorkingSetSize = [long](200 * $mb); PeakWorkingSetSize = [long](220 * $mb / 1024) },
                    [ordered]@{ ProcessId = 300; ParentProcessId = 1; CreationDate = $mT2; Name = 'powershell.exe'; WorkingSetSize = [long](30 * $mb); PeakWorkingSetSize = [long](40 * $mb / 1024) },
                    [ordered]@{ ProcessId = 301; ParentProcessId = 300; CreationDate = $mT2; Name = 'claude.exe'; WorkingSetSize = [long](100 * $mb); PeakWorkingSetSize = [long](120 * $mb / 1024) }
                )
            },
            [ordered]@{
                Time = '2027-01-02T04:00:02.0000000Z'
                Snapshot = @(
                    [ordered]@{ ProcessId = 100; ParentProcessId = 1; CreationDate = $mT1; Name = 'powershell.exe'; WorkingSetSize = [long](55 * $mb); PeakWorkingSetSize = [long](60 * $mb / 1024) },
                    [ordered]@{ ProcessId = 201; ParentProcessId = 100; CreationDate = $mT1; Name = 'node.exe'; WorkingSetSize = [long](80 * $mb); PeakWorkingSetSize = [long](90 * $mb / 1024) },
                    [ordered]@{ ProcessId = 300; ParentProcessId = 1; CreationDate = $mT2; Name = 'powershell.exe'; WorkingSetSize = [long](30 * $mb); PeakWorkingSetSize = [long](40 * $mb / 1024) },
                    [ordered]@{ ProcessId = 301; ParentProcessId = 300; CreationDate = $mT2; Name = 'claude.exe'; WorkingSetSize = [long](100 * $mb); PeakWorkingSetSize = [long](120 * $mb / 1024) }
                )
            }
        )
        EndedAt = '2027-01-02T04:00:04.0000000Z'
    }
    [IO.File]::WriteAllText($sampleProbeFile, ($sampleProbeSpec | ConvertTo-Json -Depth 10), (New-Object System.Text.UTF8Encoding($false)))
    $probeLedger = Join-Path $baseDir 'probe-memory-ledger.jsonl'
    if (Test-Path -LiteralPath $probeLedger) { Remove-Item -LiteralPath $probeLedger -Force }
    $samplingProbe = Invoke-SchedulerProbe -ProbeArgs @('-MemorySamplingProbeFile', $sampleProbeFile) -EnvOverrides @{ FUND_BOLL_LEDGER_MEMORY_SAMPLES_PATH = $probeLedger }
    $sp = $samplingProbe.Parsed
    $spW1 = $null
    $spW2 = $null
    if ($null -ne $sp) {
        $spW1 = @($sp.Workers | Where-Object { $_.TaskId -eq 'mem-w1' })[0]
        $spW2 = @($sp.Workers | Where-Object { $_.TaskId -eq 'mem-w2' })[0]
    }
    $w1Procs = @()
    if ($null -ne $spW1) { $w1Procs = @($spW1.Record.Processes) }
    $w2Procs = @()
    if ($null -ne $spW2) { $w2Procs = @($spW2.Record.Processes) }
    $spLedgerLines = @()
    if (Test-Path -LiteralPath $probeLedger) { $spLedgerLines = @([IO.File]::ReadAllLines($probeLedger, [Text.Encoding]::UTF8) | Where-Object { [string]$_ }) }
    Check 'memory_sampling_probe_runs' ($samplingProbe.ExitCode -eq 0 -and $null -ne $sp -and @($sp.Workers).Count -eq 2 -and [bool]$spW1.StructuralValidity.Valid -and [bool]$spW1.Written -and [bool]$spW2.Written -and $spLedgerLines.Count -eq 2) "exit=$($samplingProbe.ExitCode) output=$($samplingProbe.Output.Substring(0, [Math]::Min(400, $samplingProbe.Output.Length)))"
    Check 'memory_sampling_tree_peak_includes_wrapper_claude_children' ([long]$spW1.TreePeakBytes -eq ([long](60 + 220 + 90) * $mb) -and $w1Procs.Count -eq 3 -and @($w1Procs | Where-Object { $_.Name -eq 'claude.exe' }).Count -eq 1 -and @($w1Procs | Where-Object { $_.Name -eq 'powershell.exe' -and [int]$_.Pid -eq 100 -and [string]$_.CreationTicks -eq $mT1 }).Count -eq 1) "treePeak=$($spW1.TreePeakBytes) procs=$(($w1Procs | ForEach-Object { "$($_.Pid):$($_.Name):$($_.PeakWorkingSetBytes)" }) -join ',')"
    Check 'memory_sampling_process_exit_retains_peak' (@($w1Procs | Where-Object { [int]$_.Pid -eq 200 -and [bool]$_.Exited -and [long]$_.PeakWorkingSetBytes -eq (220 * $mb) }).Count -eq 1 -and @($w1Procs | Where-Object { [int]$_.Pid -eq 200 })[0].ExitedAt) "procs=$(($w1Procs | ForEach-Object { "$($_.Pid):exited=$($_.Exited):peak=$($_.PeakWorkingSetBytes)" }) -join ',')"
    Check 'memory_sampling_two_workers_no_double_count' (@($sp.Frames[0].DuplicateExcluded | Where-Object { $_ -match 'mem-w2:duplicate_excluded:pid=200:owner=mem-w1' }).Count -eq 1 -and @($w2Procs | Where-Object { [int]$_.Pid -eq 200 }).Count -eq 0 -and [long]$spW2.TreePeakBytes -eq ([long](40 + 120) * $mb) -and @($spW2.DuplicateExcludedPids).Count -eq 1) "frame0=$($sp.Frames[0].DuplicateExcluded -join ';') w2procs=$(($w2Procs | ForEach-Object { $_.Pid }) -join ',') w2peak=$($spW2.TreePeakBytes)"

    # PID reuse / identity mismatch: reused root PID and reused descendant PID are never attributed.
    $reuseProbeFile = Join-Path $baseDir 'memory-sampling-reuse-probe.json'
    $reuseSpec = [ordered]@{
        Workers = @(
            [ordered]@{ TaskId = 'mem-reuse-root'; Attempt = 1; WorkerPid = 500; WorkerCreationTicks = $mT1 },
            [ordered]@{ TaskId = 'mem-reuse-child'; Attempt = 1; WorkerPid = 600; WorkerCreationTicks = $mT2; TrackedDescendants = @{ '400' = '639000000000000010' } }
        )
        Frames = @(
            [ordered]@{
                Time = '2027-01-02T04:00:01.0000000Z'
                Snapshot = @(
                    [ordered]@{ ProcessId = 500; ParentProcessId = 1; CreationDate = '639000000001000000'; Name = 'powershell.exe'; WorkingSetSize = [long](10 * $mb); PeakWorkingSetSize = [long](20 * $mb / 1024) },
                    [ordered]@{ ProcessId = 600; ParentProcessId = 1; CreationDate = $mT2; Name = 'powershell.exe'; WorkingSetSize = [long](10 * $mb); PeakWorkingSetSize = [long](20 * $mb / 1024) },
                    [ordered]@{ ProcessId = 400; ParentProcessId = 600; CreationDate = '639000000001000000'; Name = 'claude.exe'; WorkingSetSize = [long](300 * $mb); PeakWorkingSetSize = [long](320 * $mb / 1024) }
                )
            }
        )
        EndedAt = '2027-01-02T04:00:04.0000000Z'
    }
    [IO.File]::WriteAllText($reuseProbeFile, ($reuseSpec | ConvertTo-Json -Depth 10), (New-Object System.Text.UTF8Encoding($false)))
    $reuseLedger = Join-Path $baseDir 'probe-memory-reuse.jsonl'
    if (Test-Path -LiteralPath $reuseLedger) { Remove-Item -LiteralPath $reuseLedger -Force }
    $reuseProbe = Invoke-SchedulerProbe -ProbeArgs @('-MemorySamplingProbeFile', $reuseProbeFile) -EnvOverrides @{ FUND_BOLL_LEDGER_MEMORY_SAMPLES_PATH = $reuseLedger }
    $rp = $reuseProbe.Parsed
    $rpRoot = @($rp.Workers | Where-Object { $_.TaskId -eq 'mem-reuse-root' })[0]
    $rpChild = @($rp.Workers | Where-Object { $_.TaskId -eq 'mem-reuse-child' })[0]
    $reuseLedgerLines = 0
    if (Test-Path -LiteralPath $reuseLedger) { $reuseLedgerLines = @([IO.File]::ReadAllLines($reuseLedger, [Text.Encoding]::UTF8) | Where-Object { [string]$_ }).Count }
    Check 'memory_sampling_pid_reuse_identity_mismatch' ($reuseProbe.ExitCode -eq 0 -and @($rp.Frames[0].IdentityMismatches | Where-Object { $_ -match 'mem-reuse-root:root_identity_mismatch' }).Count -eq 1 -and @($rp.Frames[0].IdentityMismatches | Where-Object { $_ -match 'mem-reuse-child:descendant_identity_mismatch:pid=400' }).Count -eq 1) "mismatches=$($rp.Frames[0].IdentityMismatches -join ';')"
    Check 'memory_sampling_reused_processes_not_attributed' ([int]$rpRoot.SampleCount -eq 0 -and [int]$rpRoot.Record.ProcessCount -eq 0 -and @($rpChild.Record.Processes | Where-Object { [int]$_.Pid -eq 400 }).Count -eq 0 -and [int]$rpChild.Record.ProcessCount -eq 1 -and -not [bool]$rpRoot.StructuralValidity.Valid -and -not [bool]$rpChild.StructuralValidity.Valid -and ([string]$rpChild.StructuralValidity.Reason) -match 'identity_mismatch' -and -not [bool]$rpRoot.Written -and -not [bool]$rpChild.Written -and $reuseLedgerLines -eq 0) "rootSamples=$($rpRoot.SampleCount) rootProcs=$($rpRoot.Record.ProcessCount) childProcs=$($rpChild.Record.ProcessCount) childValidity=$($rpChild.StructuralValidity.Reason) ledgerLines=$reuseLedgerLines"

    # Sampling failure: snapshot unavailable marks the worker sample and it is never written as valid history.
    $failProbeFile = Join-Path $baseDir 'memory-sampling-fail-probe.json'
    $failSpec = [ordered]@{
        Workers = @(
            [ordered]@{ TaskId = 'mem-fail'; Attempt = 1; WorkerPid = 700; WorkerCreationTicks = $mT1 }
        )
        Frames = @(
            [ordered]@{
                Time = '2027-01-02T04:00:01.0000000Z'
                Snapshot = @(
                    [ordered]@{ ProcessId = 700; ParentProcessId = 1; CreationDate = $mT1; Name = 'powershell.exe'; WorkingSetSize = [long](20 * $mb); PeakWorkingSetSize = [long](30 * $mb / 1024) },
                    [ordered]@{ ProcessId = 701; ParentProcessId = 700; CreationDate = $mT1; Name = 'claude.exe'; WorkingSetSize = [long](100 * $mb); PeakWorkingSetSize = [long](120 * $mb / 1024) }
                )
            },
            [ordered]@{ Time = '2027-01-02T04:00:02.0000000Z'; SnapshotAvailable = $false }
        )
        EndedAt = '2027-01-02T04:00:04.0000000Z'
    }
    [IO.File]::WriteAllText($failProbeFile, ($failSpec | ConvertTo-Json -Depth 10), (New-Object System.Text.UTF8Encoding($false)))
    $failLedger = Join-Path $baseDir 'probe-memory-fail.jsonl'
    if (Test-Path -LiteralPath $failLedger) { Remove-Item -LiteralPath $failLedger -Force }
    $failProbe = Invoke-SchedulerProbe -ProbeArgs @('-MemorySamplingProbeFile', $failProbeFile) -EnvOverrides @{ FUND_BOLL_LEDGER_MEMORY_SAMPLES_PATH = $failLedger }
    $fp = $failProbe.Parsed
    $fpWorker = @($fp.Workers | Where-Object { $_.TaskId -eq 'mem-fail' })[0]
    $failLedgerLines = 0
    if (Test-Path -LiteralPath $failLedger) { $failLedgerLines = @([IO.File]::ReadAllLines($failLedger, [Text.Encoding]::UTF8) | Where-Object { [string]$_ }).Count }
    Check 'memory_sampling_failure_recorded_and_rejected' ($failProbe.ExitCode -eq 0 -and @($fp.Frames[1].Errors | Where-Object { $_ -match 'mem-fail:snapshot_unavailable' }).Count -eq 1 -and @($fpWorker.SamplingErrors) -contains 'snapshot_unavailable' -and [int]$fpWorker.SampleCount -eq 1 -and -not [bool]$fpWorker.StructuralValidity.Valid -and ([string]$fpWorker.StructuralValidity.Reason) -match 'sampling_error:snapshot_unavailable' -and -not [bool]$fpWorker.Written -and $failLedgerLines -eq 0) "frameErrors=$($fp.Frames[1].Errors -join ';') errors=$($fpWorker.SamplingErrors -join ';') validity=$($fpWorker.StructuralValidity.Reason) written=$($fpWorker.Written) ledger=$failLedgerLines"

    # End-to-end sampling from the real scheduler runs above: ledger records carry real Windows PIDs,
    # creation identity, timestamps and full-tree peak sums.
    $liveLedgerPath = Join-Path $dataRoot 'parallel-delivery\memory-samples.jsonl'
    $liveRecords = @()
    if (Test-Path -LiteralPath $liveLedgerPath) {
        foreach ($liveLine in @([IO.File]::ReadAllLines($liveLedgerPath, [Text.Encoding]::UTF8))) {
            if ([string]::IsNullOrWhiteSpace($liveLine)) { continue }
            try { $liveRecords += ($liveLine | ConvertFrom-Json) } catch { }
        }
    }
    $liveValidRecords = @($liveRecords | Where-Object {
        [int]$_.WorkerPid -gt 0 -and ([string]$_.WorkerCreationTicks) -match '^\d{17,20}$' -and [int]$_.SampleCount -ge 1 -and [int]$_.ProcessCount -ge 2 -and @($_.Processes).Count -eq [int]$_.ProcessCount -and [long]$_.TreePeakBytes -gt 0 -and @($_.Processes | Where-Object { [string]::IsNullOrWhiteSpace([string]$_.ExitedAt) -and [bool]$_.Exited }).Count -eq 0 -and ([long]$_.TreePeakBytes -eq (@($_.Processes | ForEach-Object { [long]$_.PeakWorkingSetBytes }) | Measure-Object -Sum).Sum) -and @($_.Processes | Where-Object { $_.Name -eq 'powershell.exe' }).Count -ge 1 -and -not [string]::IsNullOrWhiteSpace([string]$_.RecordedAt)
    })
    Check 'memory_sampling_end_to_end_ledger' ($liveValidRecords.Count -ge 1) "ledger=$liveLedgerPath totalRecords=$($liveRecords.Count) valid=$($liveValidRecords.Count)"

    # --- Measured memory budget for auto concurrency and safe degradation ---
    $missingLedger = Join-Path $baseDir 'no-such-memory-ledger.jsonl'
    if (Test-Path -LiteralPath $missingLedger) { Remove-Item -LiteralPath $missingLedger -Force }
    $missingProbe = Invoke-ConcurrencyProbeWithLedger $missingLedger 4096
    $md = $missingProbe.Parsed
    Check 'memory_budget_missing_history_safe_degrade' ($missingProbe.ExitCode -eq 0 -and [bool]$md.Ok -and [bool]$md.Fallback -and -not [bool]$md.MemoryBudgetValid -and [int]$md.Limit -eq 1 -and [int]$md.MemoryLimit -eq 1 -and ([string]$md.Reason) -match 'memory_budget_unavailable:ledger_missing' -and [double]$md.MemoryBudgetPerWorkerMB -eq 0) "diag=$($md | ConvertTo-Json -Compress -Depth 4)"

    $nowLocal = [datetimeoffset]::Now
    $seedLedger = Write-TestLedger 'memory-ledger-budget.jsonl' @((New-TestMemoryRecord $nowLocal ([long](100 * $mb)) ([long](300 * $mb))))
    $budgetProbe = Invoke-ConcurrencyProbeWithLedger $seedLedger 1300
    $bd = $budgetProbe.Parsed
    $expectedMemoryLimit = [Math]::Floor((1300 - [int]$bd.ReservedMemoryMB) / [double]$bd.MemoryBudgetPerWorkerMB)
    $expectedBudgetLimit = [Math]::Max(1, [Math]::Min([int]$bd.HardCap, [Math]::Min([int]$bd.CpuLimit, [int]$expectedMemoryLimit)))
    Check 'memory_budget_computed_from_measured_peak' ($budgetProbe.ExitCode -eq 0 -and [bool]$bd.Ok -and -not [bool]$bd.Fallback -and [bool]$bd.MemoryBudgetValid -and [int]$bd.MemoryLimit -eq 2 -and [int]$bd.Limit -eq $expectedBudgetLimit -and [int]$bd.Limit -le 2 -and [long]$bd.ObservedPeakMemoryBytes -eq (400 * $mb) -and [double]$bd.ObservedPeakMemoryMB -eq 400 -and [double]$bd.MemoryBudgetPerWorkerMB -eq 500 -and [double]$bd.MemorySafetyMarginPercent -eq 25 -and ([string]$bd.MemoryBudgetFormula) -match '419430400' -and ([string]$bd.MemoryBudgetFormula) -match '25/100' -and ([string]$bd.MemoryBudgetEvidence.RunId) -eq 'fixture-run' -and ([string]$bd.MemoryBudgetEvidence.Source) -eq $seedLedger -and [int]$bd.MemoryBudgetEvidence.ProcessCount -eq 2 -and [int]$bd.MemorySampleValidCount -eq 1 -and [int]$bd.MemorySampleRejectedCount -eq 0) "diag=$($bd | ConvertTo-Json -Compress -Depth 5)"
    Check 'memory_budget_bounded_by_available_memory_and_hard_cap' ([int]$bd.Limit -le [Math]::Floor((1300 - [int]$bd.ReservedMemoryMB) / [double]$bd.MemoryBudgetPerWorkerMB) -and [int]$bd.Limit -le [int]$bd.HardCap -and [int]$bd.HardCap -gt 0 -and [int]$bd.HardCap -le 8 -and [int]$bd.Limit -ge 1) "limit=$($bd.Limit) memLimit=$($bd.MemoryLimit) hardCap=$($bd.HardCap)"

    $lowMemoryProbe = Invoke-ConcurrencyProbeWithLedger $seedLedger 300
    $lowMd = $lowMemoryProbe.Parsed
    Check 'memory_budget_low_memory_forces_single_worker' ($lowMemoryProbe.ExitCode -eq 0 -and [bool]$lowMd.MemoryBudgetValid -and -not [bool]$lowMd.Fallback -and [int]$lowMd.MemoryLimit -eq 1 -and [int]$lowMd.Limit -eq 1) "diag=$($lowMd | ConvertTo-Json -Compress -Depth 4)"

    $marginProbe = Invoke-ConcurrencyProbeWithLedger $seedLedger 1300 @{ FUND_BOLL_LEDGER_MEMORY_SAFETY_MARGIN_PERCENT = '50' }
    $marginMd = $marginProbe.Parsed
    Check 'memory_budget_explicit_safety_margin_applied' ($marginProbe.ExitCode -eq 0 -and [bool]$marginMd.MemoryBudgetValid -and [double]$marginMd.MemorySafetyMarginPercent -eq 50 -and [double]$marginMd.MemoryBudgetPerWorkerMB -eq 600 -and [int]$marginMd.MemoryLimit -eq 1 -and ([string]$marginMd.MemoryBudgetFormula) -match '50/100') "diag=$($marginMd | ConvertTo-Json -Compress -Depth 4)"

    $expiredLedger = Write-TestLedger 'memory-ledger-expired.jsonl' @((New-TestMemoryRecord $nowLocal.AddHours(-48) ([long](100 * $mb)) ([long](300 * $mb))))
    $expiredProbe = Invoke-ConcurrencyProbeWithLedger $expiredLedger 4096
    $exd = $expiredProbe.Parsed
    Check 'memory_budget_expired_sample_rejected' ($expiredProbe.ExitCode -eq 0 -and -not [bool]$exd.MemoryBudgetValid -and [bool]$exd.Fallback -and [int]$exd.Limit -eq 1 -and [int]$exd.MemorySampleRejectedCount -eq 1 -and @($exd.MemorySampleRejectSummary | Where-Object { $_.Reason -eq 'sample_expired' }).Count -eq 1 -and ([string]$exd.Reason) -match 'no_valid_samples:sample_expired') "diag=$($exd | ConvertTo-Json -Compress -Depth 4)"

    $ageProbe = Invoke-ConcurrencyProbeWithLedger (Write-TestLedger 'memory-ledger-age.jsonl' @((New-TestMemoryRecord $nowLocal.AddHours(-2) ([long](100 * $mb)) ([long](300 * $mb))))) 4096 @{ FUND_BOLL_LEDGER_MEMORY_SAMPLE_MAX_AGE_HOURS = '1' }
    $ageMd = $ageProbe.Parsed
    Check 'memory_budget_age_limit_override_rejects_stale_sample' ($ageProbe.ExitCode -eq 0 -and -not [bool]$ageMd.MemoryBudgetValid -and [bool]$ageMd.Fallback -and [int]$ageMd.Limit -eq 1 -and ([string]$ageMd.Reason) -match 'sample_expired') "diag=$($ageMd | ConvertTo-Json -Compress -Depth 4)"

    # Invalid history shapes: identity mismatch, single claude.exe mistaken for a worker, sampling error,
    # tree sum mismatch, duplicate PID and malformed JSON must all be rejected -> safe degrade to 1.
    $singleProcessRecord = New-TestMemoryRecord $nowLocal ([long](300 * $mb)) ([long](0)) @{
        ProcessCount = 1
        Processes = @([ordered]@{ Pid = 4100; CreationTicks = '639000000000000100'; Name = 'claude.exe'; ParentPid = 1; FirstSeen = $nowLocal.ToString('o'); LastSeen = $nowLocal.ToString('o'); PeakWorkingSetBytes = [long](300 * $mb); MaxObservedWorkingSetBytes = [long](300 * $mb); Exited = $false; ExitedAt = $null })
        TreePeakBytes = [long](300 * $mb)
    }
    $duplicatePidRecord = New-TestMemoryRecord $nowLocal ([long](100 * $mb)) ([long](300 * $mb)) @{
        ProcessCount = 3
        Processes = @(
            [ordered]@{ Pid = 4100; CreationTicks = '639000000000000100'; Name = 'powershell.exe'; ParentPid = 1; FirstSeen = $nowLocal.ToString('o'); LastSeen = $nowLocal.ToString('o'); PeakWorkingSetBytes = [long](100 * $mb); MaxObservedWorkingSetBytes = [long](100 * $mb); Exited = $false; ExitedAt = $null },
            [ordered]@{ Pid = 4101; CreationTicks = '639000000000000101'; Name = 'claude.exe'; ParentPid = 4100; FirstSeen = $nowLocal.ToString('o'); LastSeen = $nowLocal.ToString('o'); PeakWorkingSetBytes = [long](150 * $mb); MaxObservedWorkingSetBytes = [long](150 * $mb); Exited = $false; ExitedAt = $null },
            [ordered]@{ Pid = 4101; CreationTicks = '639000000000000102'; Name = 'node.exe'; ParentPid = 4100; FirstSeen = $nowLocal.ToString('o'); LastSeen = $nowLocal.ToString('o'); PeakWorkingSetBytes = [long](150 * $mb); MaxObservedWorkingSetBytes = [long](150 * $mb); Exited = $false; ExitedAt = $null }
        )
        TreePeakBytes = [long](400 * $mb)
    }
    $invalidLedger = Write-TestLedger 'memory-ledger-invalid.jsonl' @(
        (New-TestMemoryRecord $nowLocal ([long](100 * $mb)) ([long](300 * $mb)) @{ WorkerCreationTicks = '639000000001000000' }),
        $singleProcessRecord,
        (New-TestMemoryRecord $nowLocal ([long](100 * $mb)) ([long](300 * $mb)) @{ SamplingErrors = @('snapshot_unavailable') }),
        (New-TestMemoryRecord $nowLocal ([long](100 * $mb)) ([long](300 * $mb)) @{ TreePeakBytes = [long](399 * $mb) }),
        $duplicatePidRecord,
        '{not-valid-json'
    )
    $invalidProbe = Invoke-ConcurrencyProbeWithLedger $invalidLedger 4096
    $ivd = $invalidProbe.Parsed
    $rejectReasons = @($ivd.MemorySampleRejectSummary | ForEach-Object { [string]$_.Reason })
    Check 'memory_budget_invalid_history_rejected' ($invalidProbe.ExitCode -eq 0 -and -not [bool]$ivd.MemoryBudgetValid -and [bool]$ivd.Fallback -and [int]$ivd.Limit -eq 1 -and [int]$ivd.MemorySampleValidCount -eq 0 -and [int]$ivd.MemorySampleRejectedCount -eq 6 -and $rejectReasons -contains 'root_identity_mismatch' -and $rejectReasons -contains 'insufficient_process_tree' -and $rejectReasons -contains 'sampling_error' -and $rejectReasons -contains 'tree_peak_sum_mismatch' -and $rejectReasons -contains 'duplicate_pid' -and $rejectReasons -contains 'invalid_json' -and ([string]$ivd.Reason) -match 'no_valid_samples') "diag=$($ivd | ConvertTo-Json -Compress -Depth 5)"

    $tinyLedger = Write-TestLedger 'memory-ledger-tiny.jsonl' @((New-TestMemoryRecord $nowLocal ([long]$mb) ([long]$mb)))
    $capProbe = Invoke-ConcurrencyProbeWithLedger $tinyLedger 1000000
    $capMd = $capProbe.Parsed
    $expectedCapLimit = [Math]::Max(1, [Math]::Min([int]$capMd.HardCap, [int]$capMd.CpuLimit))
    Check 'memory_budget_respects_positive_hard_cap' ($capProbe.ExitCode -eq 0 -and [bool]$capMd.MemoryBudgetValid -and [double]$capMd.MemoryBudgetPerWorkerMB -eq 2.5 -and [int]$capMd.Limit -eq $expectedCapLimit -and [int]$capMd.Limit -le [int]$capMd.HardCap -and [int]$capMd.HardCap -le 8 -and [int]$capMd.Limit -gt 0) "diag=$($capMd | ConvertTo-Json -Compress -Depth 4)"

    # Auto mode in the real scheduler run uses the measured ledger written by earlier runs of this test.
    Check 'auto_default_measured_budget_active' ([bool]$autoDefaultDiag.MemoryBudgetValid -and [double]$autoDefaultDiag.MemoryBudgetPerWorkerMB -gt 0 -and [long]$autoDefaultDiag.ObservedPeakMemoryBytes -gt 0 -and [int]$autoDefaultDiag.MemorySampleValidCount -ge 1 -and [double]$autoDefaultDiag.MemorySafetyMarginPercent -eq 25 -and ([string]$autoDefaultDiag.MemoryBudgetFormula) -match 'maxObservedTreePeakBytes' -and -not [string]::IsNullOrWhiteSpace([string]$autoDefaultDiag.MemoryBudgetEvidence.RunId)) "diag=$($autoDefaultDiag | ConvertTo-Json -Compress -Depth 4)"
    $autoMemoryEvents = @($autoDefaultSummary.Events | Where-Object { $_.Type -eq 'memory_budget' })
    Check 'auto_default_memory_budget_evidence_recorded' ($autoMemoryEvents.Count -eq 1 -and ([string]$autoMemoryEvents[0].Message) -match 'valid=True' -and ([string]$autoMemoryEvents[0].Message) -match 'formula=ceil\(maxObservedTreePeakBytes=' -and ([string]$autoMemoryEvents[0].Message) -match 'safetyMarginPercent=25') "events=$($autoMemoryEvents.Count) message=$($autoMemoryEvents[0].Message)"


    # --- Incomplete dependency: dependent task must not start, including when dependency fails ---
    $depBlockedTasks = @(
        [ordered]@{ id = 'dep-parent-fail'; title = 'Dep Parent Fail'; branch = 'worker/dep-parent-fail'; plannedFiles = @('src/dep-parent-fail-production.ts'); prompt = 'Fails with a compiler error.'; maxAttempts = 1 },
        [ordered]@{ id = 'dep-child-wait'; title = 'Dep Child Wait'; branch = 'worker/dep-child-wait'; dependsOn = @('dep-parent-fail'); plannedFiles = @('src/dep-child-wait-production.ts'); prompt = 'Must wait for dependency.'; maxAttempts = 1 }
    )
    $depBlockedRun = Invoke-SchedulerRun -Name 'dependency-blocked' -Tasks $depBlockedTasks -EnvOverrides @{ FAKE_GH_MODE = 'ok' } -ExtraArgs @(
        '-DefaultMaxAttempts', '1',
        '-TotalTimeoutSeconds', '30'
    )
    $depParent = $depBlockedRun.ById['dep-parent-fail']
    $depChild = $depBlockedRun.ById['dep-child-wait']
    $depBlockedTrace = @(Get-TraceLines)
    $depChildTraceHits = @($depBlockedTrace | Where-Object { $_ -match "`tdep-child-wait`t" }).Count
    $depChildStartEvents = @($depBlockedRun.Summary.Events | Where-Object { $_.Type -eq 'worker_start' -and $_.TaskId -eq 'dep-child-wait' }).Count
    Check 'dependency_parent_failed' ($depParent.Status -eq 'Fail' -and $depParent.Attempts -eq 1 -and ([string]$depParent.Error) -match 'worker_failed') "parent=$($depParent.Status):$($depParent.Error)"
    Check 'dependency_incomplete_child_not_started' ($depChild.Status -eq 'Fail' -and ([string]$depChild.Error) -eq 'dependency_failed:dep-parent-fail' -and [int]$depChild.Attempts -eq 0 -and $depChildTraceHits -eq 0 -and $depChildStartEvents -eq 0 -and !(Test-Path -LiteralPath ([string]$depChild.Worktree)) -and !(Test-GitRef 'worker/dep-child-wait')) "child=$($depChild.Status):$($depChild.Error) attempts=$($depChild.Attempts) trace=$depChildTraceHits starts=$depChildStartEvents"

    $result = [ordered]@{
        test = 'parallel-delivery-scheduler'
        passed = ($script:failures.Count -eq 0)
        mainSchedulerExitCode = $schedulerExit
        mainElapsedSeconds = [Math]::Round($elapsed, 3)
        runs = @($script:runRecords)
        checks = $script:checks
        failures = $script:failures
        tasks = @($summary.Tasks | ForEach-Object {
            [ordered]@{
                id = $_.Id; status = $_.Status; attempts = $_.Attempts; commit = $_.CommitSha; error = $_.Error; testExitCode = $_.TestExitCode; ciExitCode = $_.CiExitCode; jobId = $_.JobId
            }
        })
    }
    Write-Output ($result | ConvertTo-Json -Depth 10)
    if ($script:failures.Count -gt 0) { exit 1 }
    exit 0
} finally {
    foreach ($key in $savedEnvironment.Keys) {
        try { [Environment]::SetEnvironmentVariable($key, $savedEnvironment[$key], 'Process') } catch { }
    }
    try {
        $orphanPidFileCleanup = Join-Path $baseDir 'orphan-child.pid'
        if (Test-Path -LiteralPath $orphanPidFileCleanup) {
            try {
                $orphanCleanupPid = [int]((Get-Content -LiteralPath $orphanPidFileCleanup -Raw).Trim())
                if ($orphanCleanupPid -gt 0) { & taskkill.exe /F /T /PID $orphanCleanupPid 2>$null | Out-Null }
            } catch { }
        }
    } catch { }
    try {
        $processes = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($baseDir) })
        foreach ($proc in $processes) {
            if ($proc.ProcessId -eq $PID) { continue }
            try { & taskkill.exe /F /T /PID ([int]$proc.ProcessId) 2>$null | Out-Null } catch { }
        }
    } catch { }
    if ((Test-Path -LiteralPath $baseDir) -and $env:PARALLEL_TEST_KEEP -ne '1') { Remove-Item -LiteralPath $baseDir -Recurse -Force -ErrorAction SilentlyContinue }
    foreach ($globalDir in $createdGlobalDirs) {
        if (Test-Path -LiteralPath $globalDir) {
            $remaining = @(Get-ChildItem -LiteralPath $globalDir -Force -ErrorAction SilentlyContinue)
            if ($remaining.Count -eq 0) { Remove-Item -LiteralPath $globalDir -Force -ErrorAction SilentlyContinue }
        }
    }
}
