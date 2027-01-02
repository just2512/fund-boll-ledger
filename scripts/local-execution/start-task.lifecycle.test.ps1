$ErrorActionPreference = 'Stop'

$startTaskPath = Join-Path $PSScriptRoot 'start-task.ps1'
if (!(Test-Path -LiteralPath $startTaskPath)) { throw "start-task.ps1 missing: $startTaskPath" }

$baseDir = Join-Path 'D:\fund-boll-ledger-data\local-execution-tests' ('run-' + [guid]::NewGuid().ToString('N'))
$repoDir = Join-Path $baseDir 'repo'
$remoteDir = Join-Path $baseDir 'remote.git'
$wtRoot = Join-Path $baseDir 'worktrees'
$wtDir = Join-Path $wtRoot 'wt'
$dataRoot = Join-Path $baseDir 'data'
$createdGlobalDirs = @()
$unknownChildMarker = 'Start-Sleep -Seconds 63'
$script:results = @()
$script:failures = @()

function Invoke-Checked([string]$FilePath, [string[]]$Arguments) {
    $previousErrorAction = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = @(& $FilePath @Arguments 2>&1 | ForEach-Object { [string]$_ })
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previousErrorAction
    }
    if ($code -ne 0) {
        throw "$FilePath failed with exit $code`: $($output -join ' ')"
    }
    return ($output -join "`n").Trim()
}

function Get-DirStats([string]$Path) {
    if (!(Test-Path -LiteralPath $Path)) { return [pscustomobject]@{ exists = $false; files = 0; bytes = 0 } }
    $files = @(Get-ChildItem -LiteralPath $Path -Recurse -File -Force -ErrorAction SilentlyContinue)
    $bytes = ($files | Measure-Object -Property Length -Sum).Sum
    if ($null -eq $bytes) { $bytes = 0 }
    return [pscustomobject]@{ exists = $true; files = [int]$files.Count; bytes = [long]$bytes }
}

function Get-Manifest([string]$JobId) {
    $path = Join-Path $dataRoot ('jobs\' + $JobId + '\manifest.json')
    if (!(Test-Path -LiteralPath $path)) { return $null }
    return [IO.File]::ReadAllText($path) | ConvertFrom-Json
}

function Get-Prop([object]$Object, [string]$Name) {
    if ($null -eq $Object) { return $null }
    $prop = $Object.PSObject.Properties[$Name]
    if ($prop) { return $prop.Value }
    return $null
}

function Invoke-StartTaskCase([string]$JobId, [string]$Command, [hashtable]$EnvOverride = @{}, [string[]]$PlannedFiles = @()) {
    $saved = @{}
    foreach ($key in $EnvOverride.Keys) {
        $saved[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
        [Environment]::SetEnvironmentVariable($key, [string]$EnvOverride[$key], 'Process')
    }
    try {
        $startArgs = @(
            '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $startTaskPath,
            '-Task', 'Batch22LifecycleRegression',
            '-ExpectedMainSha', $script:mainSha,
            '-Repo', $repoDir,
            '-WorktreeRoot', $wtRoot,
            '-DataRoot', $dataRoot,
            '-JobId', $JobId,
            '-Command', $Command
        )
        if ($PlannedFiles.Count -gt 0) {
            $startArgs += @('-PlannedFiles', ($PlannedFiles -join ','))
        }
        $previousErrorAction = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        Push-Location -LiteralPath $wtDir
        try {
            $output = @(& powershell.exe @startArgs 2>&1 | ForEach-Object { [string]$_ })
            $exitCode = $LASTEXITCODE
        } finally {
            Pop-Location
            $ErrorActionPreference = $previousErrorAction
        }
        return [pscustomobject]@{ ExitCode = $exitCode; Output = ($output -join "`n") }
    } finally {
        foreach ($key in $saved.Keys) {
            [Environment]::SetEnvironmentVariable($key, $saved[$key], 'Process')
        }
    }
}

function Add-CaseResult([string]$Name, [bool]$Passed, [object]$Details, [string]$ErrorText = '') {
    $record = [ordered]@{
        name = $Name
        passed = $Passed
        error = $ErrorText
        details = $Details
    }
    $script:results += [pscustomobject]$record
    if (!$Passed) { $script:failures += "$Name`: $ErrorText" }
}

function Assert-True([bool]$Condition, [string]$Message) {
    if (!$Condition) { throw $Message }
}

try {
    New-Item -ItemType Directory -Force -Path $baseDir, $wtRoot, (Join-Path $dataRoot 'cache\npm'), (Join-Path $dataRoot 'cache\ms-playwright') | Out-Null
    foreach ($globalDir in @('D:\ProgramData\cargo', 'D:\ProgramData\rustup')) {
        if (!(Test-Path -LiteralPath $globalDir)) {
            New-Item -ItemType Directory -Force -Path $globalDir | Out-Null
            $createdGlobalDirs += $globalDir
        }
    }

    Invoke-Checked 'git' @('init', $repoDir) | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'symbolic-ref', 'HEAD', 'refs/heads/main') | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'config', 'user.email', 'batch22-test@example.invalid') | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'config', 'user.name', 'Batch22 Test') | Out-Null
    [IO.File]::WriteAllText((Join-Path $repoDir 'README.md'), "batch22 lifecycle test`n", (New-Object System.Text.UTF8Encoding($false)))
    New-Item -ItemType Directory -Force -Path (Join-Path $repoDir 'src') | Out-Null
    [IO.File]::WriteAllText((Join-Path $repoDir 'src\tracked.ts'), "export const tracked = true;`n", (New-Object System.Text.UTF8Encoding($false)))
    Invoke-Checked 'git' @('-C', $repoDir, 'add', 'README.md', 'src/tracked.ts') | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'commit', '-m', 'init') | Out-Null
    Invoke-Checked 'git' @('init', '--bare', $remoteDir) | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'remote', 'add', 'origin', $remoteDir) | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'push', '-u', 'origin', 'main') | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'worktree', 'add', '-b', 'test-branch', $wtDir) | Out-Null
    $script:mainSha = (Invoke-Checked 'git' @('-C', $repoDir, 'rev-parse', 'main')).Trim()
    $otherWt = Join-Path $wtRoot 'other'
    Invoke-Checked 'git' @('-C', $repoDir, 'worktree', 'add', '-b', 'other-branch', $otherWt, $script:mainSha) | Out-Null

    # 1) Command success -> finish completes, status finished, temp removed.
    $successJob = 'batch22-success'
    $success = Invoke-StartTaskCase $successJob 'echo batch22-success'
    $successManifest = Get-Manifest $successJob
    $successTmp = Get-DirStats (Join-Path $dataRoot ('jobs\' + $successJob + '\tmp'))
    $successDetails = [ordered]@{
        exitCode = $success.ExitCode
        status = [string](Get-Prop $successManifest 'Status')
        commandExitCode = Get-Prop $successManifest 'CommandExitCode'
        result = [string](Get-Prop $successManifest 'Result')
        finishError = Get-Prop $successManifest 'FinishError'
        tmp = $successTmp
    }
    try {
        Assert-True ($success.ExitCode -eq 0) "expected exit 0, got $($success.ExitCode); output=$($success.Output)"
        Assert-True ([string]$successDetails.status -eq 'finished') "expected finished status, got $($successDetails.status)"
        Assert-True ($successDetails.commandExitCode -eq 0) "expected CommandExitCode 0, got $($successDetails.commandExitCode)"
        Assert-True ($successDetails.result -eq 'CommandExitCode=0') "expected Result CommandExitCode=0, got $($successDetails.result)"
        Assert-True ([string]::IsNullOrEmpty([string]$successDetails.finishError)) 'expected no FinishError'
        Assert-True (!$successTmp.exists) 'expected job temp removed after successful finish'
        $logPath = Join-Path $dataRoot ('jobs\' + $successJob + '\logs\command.log')
        Assert-True (Test-Path -LiteralPath $logPath) 'expected command.log exists'
        Assert-True (((Get-Content -LiteralPath $logPath -Raw).Trim()) -eq 'batch22-success') 'expected command log content'
        Assert-True ($null -eq (Get-Prop $successManifest 'ParallelContext')) 'normal single-task manifest must not carry ParallelContext'
        $successCDrive = Get-Prop $successManifest 'CDriveGuard'
        $successComparisonStatus = [string](Get-Prop (Get-Prop $successCDrive 'Comparison') 'Status')
        Assert-True ($null -ne (Get-Prop $successCDrive 'Before') -and $null -ne (Get-Prop $successCDrive 'After') -and $successComparisonStatus -in @('unchanged', 'changed', 'unknown')) "normal single-task mode must keep full C: guard before/after comparison (status=$successComparisonStatus)"
        $successFetch = Get-Prop $successManifest 'GitFetch'
        Assert-True ($null -ne $successFetch -and $successFetch.Deferred -ne $true -and $successFetch.Skipped -ne $true) 'normal single-task mode must keep git fetch origin/main'
        $successBranchCleanup = Get-Prop $successManifest 'BranchCleanup'
        Assert-True (@((Get-Prop $successBranchCleanup 'AllLocalBranches')).Count -gt 0) 'normal single-task mode must keep full branch cleanup audit'
        Add-CaseResult 'command_success' $true $successDetails
    } catch {
        Add-CaseResult 'command_success' $false $successDetails $_.Exception.Message
    }

    # 2) Command non-zero exit -> original exit code preserved, finish still completes.
    $failureJob = 'batch22-fail7'
    $failure = Invoke-StartTaskCase $failureJob 'powershell.exe -NoProfile -Command exit 7'
    $failureManifest = Get-Manifest $failureJob
    $failureTmp = Get-DirStats (Join-Path $dataRoot ('jobs\' + $failureJob + '\tmp'))
    $failureDetails = [ordered]@{
        exitCode = $failure.ExitCode
        status = [string](Get-Prop $failureManifest 'Status')
        commandExitCode = Get-Prop $failureManifest 'CommandExitCode'
        result = [string](Get-Prop $failureManifest 'Result')
        finishError = Get-Prop $failureManifest 'FinishError'
        tmp = $failureTmp
    }
    try {
        Assert-True ($failure.ExitCode -eq 7) "expected exit 7, got $($failure.ExitCode); output=$($failure.Output)"
        Assert-True ([string]$failureDetails.status -eq 'finished') "expected finished status, got $($failureDetails.status)"
        Assert-True ($failureDetails.commandExitCode -eq 7) "expected CommandExitCode 7, got $($failureDetails.commandExitCode)"
        Assert-True ($failureDetails.result -eq 'CommandExitCode=7') "expected Result CommandExitCode=7, got $($failureDetails.result)"
        Assert-True ([string]::IsNullOrEmpty([string]$failureDetails.finishError)) 'expected no FinishError'
        Assert-True (!$failureTmp.exists) 'expected job temp removed after failed command finish'
        Add-CaseResult 'command_nonzero_exit' $true $failureDetails
    } catch {
        Add-CaseResult 'command_nonzero_exit' $false $failureDetails $_.Exception.Message
    }

    # 3) Command process launch failure -> record launch error, finish runs, no active manifest.
    $launchJob = 'batch22-launch-fail'
    $launch = Invoke-StartTaskCase $launchJob 'echo should-not-run' @{ ComSpec = (Join-Path $baseDir 'missing-cmd.exe') }
    $launchManifest = Get-Manifest $launchJob
    $launchTmp = Get-DirStats (Join-Path $dataRoot ('jobs\' + $launchJob + '\tmp'))
    $launchDetails = [ordered]@{
        exitCode = $launch.ExitCode
        status = [string](Get-Prop $launchManifest 'Status')
        commandLaunchAttempted = Get-Prop $launchManifest 'CommandLaunchAttempted'
        commandLaunchError = Get-Prop $launchManifest 'CommandLaunchError'
        commandExitCode = Get-Prop $launchManifest 'CommandExitCode'
        commandPid = Get-Prop $launchManifest 'CommandPid'
        result = [string](Get-Prop $launchManifest 'Result')
        tmp = $launchTmp
    }
    try {
        Assert-True ($launch.ExitCode -ne 0) "expected non-zero exit on launch failure, got $($launch.ExitCode)"
        Assert-True ([string]$launchDetails.status -eq 'finished') "expected finished/finish_failed status without active, got $($launchDetails.status)"
        Assert-True ([string]$launchDetails.status -ne 'active') 'manifest must not remain active'
        Assert-True ($launchDetails.commandLaunchAttempted -eq $true) 'expected CommandLaunchAttempted true'
        Assert-True (![string]::IsNullOrWhiteSpace([string]$launchDetails.commandLaunchError)) 'expected CommandLaunchError recorded'
        Assert-True ($null -eq $launchDetails.commandExitCode) 'expected CommandExitCode null on launch failure'
        Assert-True ($null -eq $launchDetails.commandPid) 'expected no CommandPid on launch failure'
        Assert-True ($launchDetails.result -eq 'CommandLaunchError') "expected Result CommandLaunchError, got $($launchDetails.result)"
        Assert-True (!$launchTmp.exists) 'expected job temp removed after launch-failure finish'
        Add-CaseResult 'command_launch_failure' $true $launchDetails
    } catch {
        Add-CaseResult 'command_launch_failure' $false $launchDetails $_.Exception.Message
    }

    # 4) Real finish failure: a WMI-detached cmd keeps the job temp directory as its current
    # directory, so finish-task's real temp cleanup fails while the command process tree is exited.
    $holderReadyFile = Join-Path $baseDir 'holder.ready'
    $holderPidFile = Join-Path $baseDir 'holder.pid'
    $finishFailJob = 'batch22-finish-fail'
    $finishFailTmpPath = Join-Path $dataRoot ('jobs\' + $finishFailJob + '\tmp')
    $holderBatch = Join-Path $baseDir 'hold-job-temp.cmd'
    $holderBatchBody = "@echo off`r`ncd /d `"$finishFailTmpPath`"`r`necho ready> `"$holderReadyFile`"`r`nping -n 46 127.0.0.1 > nul`r`n"
    [IO.File]::WriteAllText($holderBatch, $holderBatchBody, [Text.Encoding]::ASCII)
    $lockScript = Join-Path $baseDir 'lock-job-temp.ps1'
    $lockScriptBody = @'
$path = Join-Path $env:TEMP 'locked-by-batch22-test.txt'
Set-Content -LiteralPath $path -Value 'locked' -Encoding ASCII
$cmd = 'cmd.exe /c "' + '__HOLDER_BATCH__' + '"'
$result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd }
if ($result.ReturnValue -ne 0) { exit 3 }
Set-Content -LiteralPath '__PID_FILE__' -Value $result.ProcessId -Encoding ASCII
for ($i = 0; $i -lt 100; $i++) {
    if (Test-Path -LiteralPath '__READY__') { exit 0 }
    Start-Sleep -Milliseconds 100
}
exit 4
'@
    $lockScriptBody = $lockScriptBody.Replace('__HOLDER_BATCH__', $holderBatch).Replace('__PID_FILE__', $holderPidFile).Replace('__READY__', $holderReadyFile)
    [IO.File]::WriteAllText($lockScript, $lockScriptBody, (New-Object System.Text.UTF8Encoding($false)))
    $finishFail = Invoke-StartTaskCase $finishFailJob ("powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"" + $lockScript + "`"")
    $finishFailManifest = Get-Manifest $finishFailJob
    $finishFailTmp = Get-DirStats $finishFailTmpPath
    $finishFailDetails = [ordered]@{
        exitCode = $finishFail.ExitCode
        status = [string](Get-Prop $finishFailManifest 'Status')
        commandExitCode = Get-Prop $finishFailManifest 'CommandExitCode'
        finishError = Get-Prop $finishFailManifest 'FinishError'
        cleanupErrors = Get-Prop (Get-Prop $finishFailManifest 'Cleanup') 'Errors'
        tmp = $finishFailTmp
    }
    try {
        Assert-True ($finishFail.ExitCode -ne 0) "expected non-zero exit when finish fails, got $($finishFail.ExitCode)"
        Assert-True ([string]$finishFailDetails.status -eq 'finish_failed') "expected finish_failed status, got $($finishFailDetails.status)"
        Assert-True ($finishFailDetails.commandExitCode -eq 0) "expected CommandExitCode 0, got $($finishFailDetails.commandExitCode)"
        Assert-True (![string]::IsNullOrWhiteSpace([string]$finishFailDetails.finishError)) 'expected FinishError recorded'
        Assert-True ($finishFailTmp.exists) 'expected job temp directory preserved when finish cleanup fails'
        Add-CaseResult 'finish_failure' $true $finishFailDetails
    } catch {
        Add-CaseResult 'finish_failure' $false $finishFailDetails $_.Exception.Message
    } finally {
        foreach ($pidFile in @($holderPidFile)) {
            if (Test-Path -LiteralPath $pidFile) {
                try {
                    $holderPid = [int]((Get-Content -LiteralPath $pidFile -Raw).Trim())
                    & taskkill.exe /F /T /PID $holderPid 2>$null | Out-Null
                } catch { }
            }
        }
        try {
            $holderProcesses = @(Get-CimInstance -ClassName Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine -like "*hold-job-temp.cmd*" })
            foreach ($holderProcess in $holderProcesses) {
                try { & taskkill.exe /F /T /PID ([int]$holderProcess.ProcessId) 2>$null | Out-Null } catch { }
            }
        } catch { }
        if (Test-Path -LiteralPath $finishFailTmpPath) { Remove-Item -LiteralPath $finishFailTmpPath -Recurse -Force -ErrorAction SilentlyContinue }
    }

    # 5) Unknown child process state -> finish keeps temp as UNKNOWN instead of treating as exited.
    $unknownJob = 'batch22-unknown-child'
    $unknownCommand = 'echo unknown-sentinel>%TEMP%\unknown-child-sentinel.txt & start /b powershell.exe -NoProfile -Command ' + $unknownChildMarker
    $unknown = Invoke-StartTaskCase $unknownJob $unknownCommand
    $unknownManifest = Get-Manifest $unknownJob
    $unknownTmpPath = Join-Path $dataRoot ('jobs\' + $unknownJob + '\tmp')
    $unknownTmp = Get-DirStats $unknownTmpPath
    $unknownSentinelExists = Test-Path -LiteralPath (Join-Path $unknownTmpPath 'unknown-child-sentinel.txt')
    $audit = @(Get-Prop $unknownManifest 'ProcessIdentityAudit')
    $commandAudit = $audit | Where-Object { $_.Role -eq 'command' } | Select-Object -First 1
    $unknownList = @(Get-Prop (Get-Prop $unknownManifest 'Lists') 'UNKNOWN')
    $unknownDetails = [ordered]@{
        exitCode = $unknown.ExitCode
        status = [string](Get-Prop $unknownManifest 'Status')
        commandExitCode = Get-Prop $unknownManifest 'CommandExitCode'
        finishError = Get-Prop $unknownManifest 'FinishError'
        commandProcessAudit = $commandAudit
        unknownList = $unknownList
        tmp = $unknownTmp
        sentinelExists = $unknownSentinelExists
    }
    try {
        Assert-True ($unknown.ExitCode -ne 0) "expected non-zero exit when finish keeps temp, got $($unknown.ExitCode)"
        Assert-True ([string]$unknownDetails.status -eq 'finish_failed') "expected finish_failed status, got $($unknownDetails.status)"
        Assert-True (![string]::IsNullOrWhiteSpace([string]$unknownDetails.finishError)) 'expected FinishError recorded'
        Assert-True ($unknownTmp.exists -and $unknownTmp.files -ge 1 -and $unknownSentinelExists) 'expected job temp kept for UNKNOWN child process state'
        Assert-True ($null -ne $commandAudit) 'expected ProcessIdentityAudit command entry'
        Assert-True ($commandAudit.Alive -eq $true) 'expected command process tree Alive=true for UNKNOWN child state'
        Assert-True ($commandAudit.Status -eq 'alive_or_unknown') "expected command audit status alive_or_unknown, got $($commandAudit.Status)"
        Assert-True (($unknownList | Where-Object { $_ -match 'job temp kept \(UNKNOWN\)' }).Count -gt 0) 'expected UNKNOWN job temp KEEP evidence in Lists.UNKNOWN'
        Add-CaseResult 'process_unknown_keep' $true $unknownDetails
    } catch {
        Add-CaseResult 'process_unknown_keep' $false $unknownDetails $_.Exception.Message
    } finally {
        try {
            $orphanProcesses = @(Get-CimInstance -ClassName Win32_Process -Filter "Name = 'powershell.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine -like "*$unknownChildMarker*" })
            foreach ($orphan in $orphanProcesses) {
                try { Stop-Process -Id ([int]$orphan.ProcessId) -Force -ErrorAction SilentlyContinue } catch { }
            }
        } catch { }
        if (Test-Path -LiteralPath $unknownTmpPath) { Remove-Item -LiteralPath $unknownTmpPath -Recurse -Force -ErrorAction SilentlyContinue }
    }

    # 6) Other-worktree scan: clean worktree allowed; real dirty changes (modified/deleted/untracked
    # planned files) still rejected before any job directory or command is created.
    $cleanJob = 'batch22-other-clean'
    $cleanCase = Invoke-StartTaskCase $cleanJob 'echo other-clean' @{} @('README.md')
    $cleanManifest = Get-Manifest $cleanJob
    $cleanDetails = [ordered]@{
        exitCode = $cleanCase.ExitCode
        status = [string](Get-Prop $cleanManifest 'Status')
        output = $cleanCase.Output
    }
    try {
        Assert-True ($cleanCase.ExitCode -eq 0) "expected exit 0 with clean other worktree, got $($cleanCase.ExitCode); output=$($cleanCase.Output)"
        Assert-True ([string]$cleanDetails.status -eq 'finished') "expected finished status, got $($cleanDetails.status)"
        Add-CaseResult 'clean_other_worktree_allowed' $true $cleanDetails
    } catch {
        Add-CaseResult 'clean_other_worktree_allowed' $false $cleanDetails $_.Exception.Message
    }

    $dirtyCases = @(
        [pscustomobject]@{ Name = 'dirty_modified_rejected'; JobId = 'batch22-dirty-modified'; Planned = 'README.md'; Setup = { param($dir) Add-Content -LiteralPath (Join-Path $dir 'README.md') -Value 'dirty-edit' }; Cleanup = { param($dir) Invoke-Checked 'git' @('-C', $dir, 'checkout', '--', 'README.md') | Out-Null } },
        [pscustomobject]@{ Name = 'dirty_deleted_rejected'; JobId = 'batch22-dirty-deleted'; Planned = 'README.md'; Setup = { param($dir) Remove-Item -LiteralPath (Join-Path $dir 'README.md') -Force }; Cleanup = { param($dir) Invoke-Checked 'git' @('-C', $dir, 'checkout', '--', 'README.md') | Out-Null } },
        [pscustomobject]@{ Name = 'dirty_untracked_rejected'; JobId = 'batch22-dirty-untracked'; Planned = 'src/untracked-planned.ts'; Setup = { param($dir) $p = Join-Path $dir 'src\untracked-planned.ts'; New-Item -ItemType Directory -Force -Path (Split-Path -Path $p -Parent) | Out-Null; [IO.File]::WriteAllText($p, "export const untracked = true;`n", (New-Object System.Text.UTF8Encoding($false))) }; Cleanup = { param($dir) Remove-Item -LiteralPath (Join-Path $dir 'src\untracked-planned.ts') -Force -ErrorAction SilentlyContinue } }
    )
    foreach ($dirty in $dirtyCases) {
        $markerPath = Join-Path $baseDir ($dirty.JobId + '.started')
        $jobDir = Join-Path $dataRoot ('jobs\' + $dirty.JobId)
        $dirtyDetails = [ordered]@{ exitCode = $null; output = ''; jobDirExists = $true; markerExists = $true }
        try {
            & $dirty.Setup $otherWt
            $dirtyResult = Invoke-StartTaskCase $dirty.JobId ('echo SHOULD_NOT_RUN> "' + $markerPath + '"') @{} @($dirty.Planned)
            $dirtyDetails.exitCode = $dirtyResult.ExitCode
            $dirtyDetails.output = $dirtyResult.Output
            $dirtyDetails.jobDirExists = (Test-Path -LiteralPath $jobDir)
            $dirtyDetails.markerExists = (Test-Path -LiteralPath $markerPath)
            Assert-True ($dirtyResult.ExitCode -ne 0) "expected non-zero exit, got $($dirtyResult.ExitCode)"
            Assert-True ($dirtyResult.Output -match 'Planned file conflicts with dirty worktree') "expected dirty worktree conflict message, got: $($dirtyResult.Output)"
            Assert-True (!$dirtyDetails.jobDirExists) 'job directory must not be created for rejected launch'
            Assert-True (!$dirtyDetails.markerExists) 'command must not run for rejected launch'
            Add-CaseResult $dirty.Name $true $dirtyDetails
        } catch {
            Add-CaseResult $dirty.Name $false $dirtyDetails $_.Exception.Message
        } finally {
            try { & $dirty.Cleanup $otherWt } catch { }
            if (Test-Path -LiteralPath $markerPath) { Remove-Item -LiteralPath $markerPath -Force -ErrorAction SilentlyContinue }
        }
    }

    # 7) Invalid scheduler batch context (MainSha mismatch) => reject, fall back to full C: guard scan.
    $badContextPath = Join-Path $dataRoot 'invalid-execution-context.json'
    $badMainSha = $script:mainSha.Substring(0, 39) + $(if ($script:mainSha[39] -eq '0') { '1' } else { '0' })
    $badContext = [ordered]@{
        contextVersion = 1
        runId = 'batch22-bad-context-run'
        Repo = $repoDir
        MainSha = $badMainSha
        CreatedAt = (Get-Date).ToString('o')
        SchedulerPid = $PID
    }
    [IO.File]::WriteAllText($badContextPath, (($badContext | ConvertTo-Json) + "`r`n"), (New-Object System.Text.UTF8Encoding($false)))
    $fallbackJob = 'batch22-context-fallback'
    $fallback = Invoke-StartTaskCase $fallbackJob 'echo batch22-context-fallback' @{
        FUND_BOLL_LEDGER_PARALLEL_CONTEXT = $badContextPath
        FUND_BOLL_LEDGER_PARALLEL_RUN_ID = 'batch22-bad-context-run'
    }
    $fallbackManifest = Get-Manifest $fallbackJob
    $fallbackContext = Get-Prop $fallbackManifest 'ParallelContext'
    $fallbackCDrive = Get-Prop $fallbackManifest 'CDriveGuard'
    $fallbackDetails = [ordered]@{
        exitCode = $fallback.ExitCode
        status = [string](Get-Prop $fallbackManifest 'Status')
        parallelContext = $fallbackContext
        cDriveGuardBaselineCaptured = ($null -ne (Get-Prop $fallbackCDrive 'Before'))
        writeScopeWarnings = @(Get-Prop $fallbackManifest 'WriteScopeWarnings')
        output = $fallback.Output
    }
    try {
        Assert-True ($fallback.ExitCode -eq 0) "expected exit 0 on fallback scan, got $($fallback.ExitCode); output=$($fallback.Output)"
        Assert-True ([string]$fallbackDetails.status -eq 'finished') "expected finished status, got $($fallbackDetails.status)"
        Assert-True ($null -ne $fallbackContext -and $fallbackContext.Accepted -eq $false -and $fallbackContext.CDriveGuardDeferred -eq $false) "expected rejected ParallelContext record, got $($fallbackContext | ConvertTo-Json -Compress)"
        Assert-True (([string]$fallbackContext.Reason) -match 'MainSha mismatch') "expected MainSha mismatch reason, got $($fallbackContext.Reason)"
        Assert-True ($fallbackDetails.cDriveGuardBaselineCaptured) 'fallback must capture the full C: guard baseline (Before snapshot)'
        Assert-True ($null -ne (Get-Prop $fallbackCDrive 'After') -and [string](Get-Prop (Get-Prop $fallbackCDrive 'Comparison') 'Status') -in @('unchanged', 'changed', 'unknown')) 'fallback must keep full C: guard after/compare'
        Assert-True (@($fallbackDetails.writeScopeWarnings | Where-Object { $_ -match 'Parallel context rejected' }).Count -eq 1) "expected Parallel context rejected warning, got $($fallbackDetails.writeScopeWarnings -join '; ')"
        $fallbackFetch = Get-Prop $fallbackManifest 'GitFetch'
        Assert-True ($null -ne $fallbackFetch -and $fallbackFetch.Deferred -ne $true -and $fallbackFetch.Skipped -ne $true) 'rejected context must not enable deferred finish mode'
        Add-CaseResult 'parallel_context_invalid_fallback' $true $fallbackDetails
    } catch {
        Add-CaseResult 'parallel_context_invalid_fallback' $false $fallbackDetails $_.Exception.Message
    }

    $lockFree = $false
    $lockPath = Join-Path $dataRoot 'worktree-init.lock'
    try {
        $lockStream = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
        $lockStream.Dispose()
        $lockFree = $true
    } catch {
        $lockFree = $false
    }
    $lockDetails = [ordered]@{ lockPath = $lockPath; lockFree = $lockFree }
    try {
        Assert-True $lockFree "worktree-init.lock still exclusively held at $lockPath"
        Add-CaseResult 'worktree_init_lock_released' $true $lockDetails
    } catch {
        Add-CaseResult 'worktree_init_lock_released' $false $lockDetails $_.Exception.Message
    }
} finally {
    try {
        $orphanProcesses = @(Get-CimInstance -ClassName Win32_Process -Filter "Name = 'powershell.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine -like "*$unknownChildMarker*" })
        foreach ($orphan in $orphanProcesses) {
            try { Stop-Process -Id ([int]$orphan.ProcessId) -Force -ErrorAction SilentlyContinue } catch { }
        }
        $holderCmds = @(Get-CimInstance -ClassName Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine -like "*hold-job-temp.cmd*" })
        foreach ($holderCmd in $holderCmds) {
            try { & taskkill.exe /F /T /PID ([int]$holderCmd.ProcessId) 2>$null | Out-Null } catch { }
        }
    } catch { }
    if (Test-Path -LiteralPath $baseDir) {
        Remove-Item -LiteralPath $baseDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    foreach ($globalDir in $createdGlobalDirs) {
        if (Test-Path -LiteralPath $globalDir) {
            $remaining = @(Get-ChildItem -LiteralPath $globalDir -Force -ErrorAction SilentlyContinue)
            if ($remaining.Count -eq 0) { Remove-Item -LiteralPath $globalDir -Force -ErrorAction SilentlyContinue }
        }
    }
}

$summary = [ordered]@{
    test = 'start-task-command-lifecycle'
    passed = ($script:failures.Count -eq 0)
    failedCount = $script:failures.Count
    failures = $script:failures
    results = $script:results
}
$json = $summary | ConvertTo-Json -Depth 10
Write-Output $json
if ($script:failures.Count -gt 0) { exit 1 }
exit 0
