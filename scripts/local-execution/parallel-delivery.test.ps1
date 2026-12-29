$ErrorActionPreference = 'Stop'

$schedulerPath = Join-Path $PSScriptRoot 'run-parallel-delivery.ps1'
if (!(Test-Path -LiteralPath $schedulerPath)) { throw "scheduler missing: $schedulerPath" }

$baseDir = Join-Path 'D:\fund-boll-ledger-data\local-execution-tests' ('parallel-run-' + [guid]::NewGuid().ToString('N'))
$repoDir = Join-Path $baseDir 'repo'
$remoteDir = Join-Path $baseDir 'remote.git'
$wtRoot = Join-Path $baseDir 'worktrees'
$dataRoot = Join-Path $baseDir 'data'
$traceFile = Join-Path $baseDir 'trace.log'
$createdGlobalDirs = @()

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

try {
    New-Item -ItemType Directory -Force -Path $baseDir, $wtRoot, (Join-Path $dataRoot 'cache\npm'), (Join-Path $dataRoot 'cache\ms-playwright'), (Join-Path $baseDir 'fake') | Out-Null
    foreach ($globalDir in @('D:\ProgramData\cargo', 'D:\ProgramData\rustup')) {
        if (!(Test-Path -LiteralPath $globalDir)) {
            New-Item -ItemType Directory -Force -Path $globalDir | Out-Null
            $createdGlobalDirs += $globalDir
        }
    }

    Invoke-Checked 'git' @('init', $repoDir) | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'symbolic-ref', 'HEAD', 'refs/heads/main') | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'config', 'user.email', 'parallel-test@example.invalid') | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'config', 'user.name', 'Parallel Test') | Out-Null
    [IO.File]::WriteAllText((Join-Path $repoDir 'README.md'), "parallel delivery test`n", (New-Object System.Text.UTF8Encoding($false)))
    Invoke-Checked 'git' @('-C', $repoDir, 'add', 'README.md') | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'commit', '-m', 'init') | Out-Null
    Invoke-Checked 'git' @('init', '--bare', $remoteDir) | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'remote', 'add', 'origin', $remoteDir) | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'push', '-u', 'origin', 'main') | Out-Null
    $mainSha = (Invoke-Checked 'git' @('-C', $repoDir, 'rev-parse', 'main')).Trim()

    $fakeClaude = Join-Path $baseDir 'fake\fake-claude.ps1'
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
$traceDir = $env:PARALLEL_TEST_DIR
$traceFile = Join-Path $traceDir 'trace.log'
function Trace([string]$Message) {
    [IO.File]::AppendAllText($traceFile, ((Get-Date).ToString('o') + "`t$taskId`t$attempt`t$Message`r`n"), (New-Object System.Text.UTF8Encoding($false)))
}
function Commit-File([string]$RelativePath, [string]$Content) {
    $full = Join-Path (Get-Location).Path $RelativePath
    $parent = Split-Path -Path $full -Parent
    if (!(Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
    [IO.File]::WriteAllText($full, $Content, (New-Object System.Text.UTF8Encoding($false)))
    & git add -- $RelativePath | Out-Null
    & git -c user.email=fake-worker@example.invalid -c user.name='Fake Worker' commit -m "feat: $taskId" | Out-Null
    if ($LASTEXITCODE -ne 0) { Write-Output "FAKE_COMMIT_FAILED $taskId"; exit 5 }
}
$commitTasks = @('ok-a', 'ok-b', 'dep-ok', 'ci-task', 'slow-blocker', 'queued-ci')
if ($commitTasks -contains $taskId) {
    Trace 'START'
    if ($taskId -eq 'ok-a' -or $taskId -eq 'ok-b') { Start-Sleep -Milliseconds 1800 }
    elseif ($taskId -eq 'slow-blocker') { Start-Sleep -Milliseconds 2200 }
    elseif ($taskId -eq 'dep-ok') { Start-Sleep -Milliseconds 150 }
    elseif ($taskId -eq 'queued-ci') { Start-Sleep -Milliseconds 150 }
    elseif ($taskId -eq 'ci-task') { Start-Sleep -Milliseconds 150 }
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
if ($taskId -eq 'no-prod') {
    Trace 'COMMIT_DOCS_ONLY'
    Commit-File 'docs/noop.md' "only docs`n"
    exit 0
}
if ($taskId -eq 'conflict-a' -or $taskId -eq 'conflict-b') {
    Trace 'SHOULD_NOT_RUN'
    exit 9
}
Trace 'UNKNOWN_TASK'
exit 8
'@
    [IO.File]::WriteAllText($fakeClaude, $fakeClaudeBody, (New-Object System.Text.UTF8Encoding($false)))

    $tasks = @(
        [ordered]@{ id = 'ok-a'; title = 'OK A'; branch = 'worker/ok-a'; plannedFiles = @('src/ok-a-production.ts'); prompt = 'Create src/ok-a-production.ts and commit it.'; testCommand = "if (!(Test-Path -LiteralPath 'src/ok-a-production.ts')) { exit 1 }; exit 0" },
        [ordered]@{ id = 'ok-b'; title = 'OK B'; branch = 'worker/ok-b'; plannedFiles = @('src/ok-b-production.ts'); prompt = 'Create src/ok-b-production.ts and commit it.'; testCommand = 'exit 0' },
        [ordered]@{ id = 'ci-task'; title = 'CI Wait Task'; branch = 'worker/ci-task'; plannedFiles = @('src/ci-task-production.ts'); prompt = 'Create src/ci-task-production.ts and commit it.'; ciWaitCommand = 'Start-Sleep -Milliseconds 1800; exit 0' },
        [ordered]@{ id = 'slow-blocker'; title = 'Slow Blocker'; branch = 'worker/slow-blocker'; plannedFiles = @('src/slow-blocker-production.ts'); prompt = 'Create src/slow-blocker-production.ts and commit it.' },
        [ordered]@{ id = 'queued-ci'; title = 'Queued During CI Wait'; branch = 'worker/queued-ci'; plannedFiles = @('src/queued-ci-production.ts'); prompt = 'Create src/queued-ci-production.ts and commit it.' },
        [ordered]@{ id = 'dep-ok'; title = 'Dependent Task'; branch = 'worker/dep-ok'; dependsOn = @('ok-a'); plannedFiles = @('src/dep-ok-production.ts'); prompt = 'Create src/dep-ok-production.ts and commit it.' },
        [ordered]@{ id = 'retry-429'; title = 'Retry 429'; branch = 'worker/retry-429'; plannedFiles = @('src/retry-429-production.ts'); prompt = 'Retry after 429 then commit src/retry-429-production.ts.'; maxAttempts = 3; retryBaseDelaySeconds = 0.4 },
        [ordered]@{ id = 'retry-exhausted'; title = 'Retry Exhausted'; branch = 'worker/retry-exhausted'; plannedFiles = @('src/retry-exhausted-production.ts'); prompt = 'Always returns 429.'; maxAttempts = 2; retryBaseDelaySeconds = 0.2 },
        [ordered]@{ id = 'no-prod'; title = 'No Production Commit'; branch = 'worker/no-prod'; plannedFiles = @('docs/noop.md'); prompt = 'Only commits docs.' },
        [ordered]@{ id = 'conflict-a'; title = 'Conflict A'; branch = 'worker/conflict-a'; plannedFiles = @('src/shared-production.ts'); prompt = 'Conflict test A.' },
        [ordered]@{ id = 'conflict-b'; title = 'Conflict B'; branch = 'worker/conflict-b'; plannedFiles = @('src/shared-production.ts'); prompt = 'Conflict test B.' }
    )
    $tasksPath = Join-Path $baseDir 'tasks.json'
    [IO.File]::WriteAllText($tasksPath, (($tasks | ConvertTo-Json -Depth 8) + "`r`n"), (New-Object System.Text.UTF8Encoding($false)))

    $oldParallelDir = $env:PARALLEL_TEST_DIR
    $env:PARALLEL_TEST_DIR = $baseDir
    $startedAt = Get-Date
    $schedulerArgs = @(
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $schedulerPath,
        '-TasksPath', $tasksPath,
        '-Repo', $repoDir,
        '-WorktreeRoot', $wtRoot,
        '-DataRoot', $dataRoot,
        '-ExpectedMainSha', $mainSha,
        '-ClaudeExecutable', $fakeClaude,
        '-MaxConcurrency', '2',
        '-DefaultMaxAttempts', '2',
        '-RetryBaseDelaySeconds', '0.4',
        '-RetryMaxDelaySeconds', '1',
        '-TotalTimeoutSeconds', '180'
    )
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $schedulerOutput = @(& powershell.exe @schedulerArgs 2>&1 | ForEach-Object { [string]$_ })
        $schedulerExit = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previous
        $env:PARALLEL_TEST_DIR = $oldParallelDir
    }
    $elapsed = ((Get-Date) - $startedAt).TotalSeconds
    $summaryFiles = @(Get-ChildItem -LiteralPath (Join-Path $dataRoot 'parallel-delivery') -Recurse -Filter 'summary.json' -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending)
    if ($summaryFiles.Count -eq 0) { throw "summary.json missing; scheduler exit=$schedulerExit output=$($schedulerOutput -join ' | ')" }
    $summary = [IO.File]::ReadAllText($summaryFiles[0].FullName, [Text.Encoding]::UTF8) | ConvertFrom-Json
    $byId = @{}
    foreach ($task in @($summary.Tasks)) { $byId[[string]$task.Id] = $task }
    $traceLines = @()
    if (Test-Path -LiteralPath $traceFile) { $traceLines = @(Get-Content -LiteralPath $traceFile | Where-Object { $_.Trim() }) }

    $checks = [ordered]@{}
    $failures = @()
    function Check([string]$Name, [bool]$Condition, [string]$Message) {
        $script:checks[$Name] = $Condition
        if (!$Condition) { $script:failures += "$Name`: $Message" }
    }

    Check 'scheduler_exit_nonzero_for_failures' ($schedulerExit -eq 1) "expected exit 1 with intentional failures, got $schedulerExit"
    Check 'ok_a_pass' ($byId['ok-a'].Status -eq 'Pass' -and ([string]$byId['ok-a'].CommitSha).Length -eq 40 -and @($byId['ok-a'].ProductionFiles) -contains 'src/ok-a-production.ts' -and $byId['ok-a'].TestExitCode -eq 0) 'ok-a should PASS with production commit and test exit 0'
    Check 'ok_b_pass' ($byId['ok-b'].Status -eq 'Pass' -and ([string]$byId['ok-b'].CommitSha).Length -eq 40) 'ok-b should PASS with production commit'
    Check 'parallel_overlap' ($true) 'placeholder'
    $startA = @($traceLines | Where-Object { $_ -match "`tok-a`t1`tSTART$" } | Select-Object -First 1)
    $endA = @($traceLines | Where-Object { $_ -match "`tok-a`t1`tEND$" } | Select-Object -First 1)
    $startB = @($traceLines | Where-Object { $_ -match "`tok-b`t1`tSTART$" } | Select-Object -First 1)
    $endB = @($traceLines | Where-Object { $_ -match "`tok-b`t1`tEND$" } | Select-Object -First 1)
    $overlap = $false
    if ($startA.Count -eq 1 -and $endA.Count -eq 1 -and $startB.Count -eq 1 -and $endB.Count -eq 1) {
        $sA = [datetime]::Parse($startA[0].Split("`t")[0])
        $eA = [datetime]::Parse($endA[0].Split("`t")[0])
        $sB = [datetime]::Parse($startB[0].Split("`t")[0])
        $eB = [datetime]::Parse($endB[0].Split("`t")[0])
        $overlap = ($sA -lt $eB -and $sB -lt $eA)
    }
    Check 'parallel_overlap' $overlap 'ok-a and ok-b worker intervals must overlap'
    Check 'depends_order' ($byId['dep-ok'].Status -eq 'Pass') 'dep-ok should PASS after dependency'
    $eventList = @($summary.Events)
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
    Check 'no_prod_fails' ($byId['no-prod'].Status -eq 'Fail' -and ([string]$byId['no-prod'].Error) -match 'no_production_commit') 'no-prod must FAIL for no production commit'
    Check 'conflict_rejected' ($byId['conflict-a'].Status -eq 'Fail' -and $byId['conflict-b'].Status -eq 'Fail' -and ([string]$byId['conflict-a'].Error) -match 'file_ownership_conflict' -and ([string]$byId['conflict-b'].Error) -match 'file_ownership_conflict') 'overlapping planned files must be rejected'
    Check 'conflict_not_run' (-not (@($traceLines | Where-Object { $_ -match 'conflict-a|conflict-b' }).Count -gt 0)) 'conflict tasks must not launch a worker'
    Check 'ci_task_pass' ($byId['ci-task'].Status -eq 'Pass' -and $byId['ci-task'].CiExitCode -eq 0) 'ci-task should PASS with ciWaitCommand exit 0'
    Check 'queued_during_ci_wait' ($byId['queued-ci'].Status -eq 'Pass') 'queued-ci should PASS'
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

    $result = [ordered]@{
        test = 'parallel-delivery-scheduler'
        passed = ($failures.Count -eq 0)
        schedulerExitCode = $schedulerExit
        elapsedSeconds = [Math]::Round($elapsed, 3)
        summaryPath = $summaryFiles[0].FullName
        checks = $checks
        failures = $failures
        tasks = @($summary.Tasks | ForEach-Object {
            [ordered]@{
                id = $_.Id; status = $_.Status; attempts = $_.Attempts; commit = $_.CommitSha; error = $_.Error; testExitCode = $_.TestExitCode; ciExitCode = $_.CiExitCode
            }
        })
    }
    Write-Output ($result | ConvertTo-Json -Depth 10)
    if ($failures.Count -gt 0) { exit 1 }
    exit 0
} finally {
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
