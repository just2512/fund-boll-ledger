[CmdletBinding()]
param(
    [string]$TasksPath = 'D:\fund-boll-ledger-data\parallel-delivery\queue.json',
    [string]$Repo = 'D:\fund-boll-ledger',
    [string]$WorktreeRoot = 'D:\fund-boll-ledger-worktrees',
    [string]$DataRoot = 'D:\fund-boll-ledger-data',
    [string]$ExpectedMainSha = '',
    [string]$ClaudeExecutable = '',
    [int]$MaxConcurrency = 3,
    [int]$DefaultMaxAttempts = 3,
    [double]$RetryBaseDelaySeconds = 2,
    [double]$RetryMaxDelaySeconds = 30,
    [double]$TotalTimeoutSeconds = 1800
)

$ErrorActionPreference = 'Continue'
$startTaskPath = Join-Path $PSScriptRoot 'start-task.ps1'
if (!(Test-Path -LiteralPath $startTaskPath)) { throw "start-task.ps1 missing: $startTaskPath" }
if ($MaxConcurrency -lt 1) { throw 'MaxConcurrency must be >= 1' }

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

function Test-RetryableText([string]$Text) {
    if ([string]::IsNullOrWhiteSpace($Text)) { return $false }
    $patterns = @(
        'API Error', 'HTTP 403', 'HTTP 429', '\b403\b', '\b429\b', 'rate limit', 'rate_limit',
        'too many requests', 'temporarily unavailable', 'temporary', 'timeout', 'timed out',
        '\b524\b', '\b503\b', '\b502\b', 'connection reset', 'ECONNRESET', 'overloaded', 'fetch failed'
    )
    foreach ($pattern in $patterns) {
        if ($Text -match $pattern) { return $true }
    }
    return $false
}

foreach ($pair in @(@($Repo, 'Repo'), @($WorktreeRoot, 'WorktreeRoot'), @($DataRoot, 'DataRoot'))) {
    if (!(Test-Path -LiteralPath $pair[0])) { throw "$($pair[1]) does not exist: $($pair[0])" }
    Assert-OnD ((Resolve-Path -LiteralPath $pair[0]).Path) $pair[1]
}
if (!(Test-Path -LiteralPath $TasksPath)) { throw "Task queue not found: $TasksPath" }
$repoRoot = (Resolve-Path -LiteralPath $Repo).Path.TrimEnd('\')
$wtRoot = (Resolve-Path -LiteralPath $WorktreeRoot).Path.TrimEnd('\')
$dataRoot = (Resolve-Path -LiteralPath $DataRoot).Path.TrimEnd('\')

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
    $null = $events.Add($entry)
    try {
        [IO.File]::AppendAllText($schedulerLog, ($entry.Time + ' ' + $Type + ' ' + $TaskId + ' ' + $Message + "`r`n"), (New-Object System.Text.UTF8Encoding($false)))
    } catch { }
}

function Fail-Task([object]$Task, [string]$Reason) {
    if ($Task.Status -in @('Pass', 'Fail')) { return }
    $Task.Status = 'Fail'
    $Task.Error = $Reason
    $Task.EndedAt = (Get-Date).ToString('o')
    Add-SchedulerEvent 'task_fail' $Task.Id $Reason
}

Add-SchedulerEvent 'scheduler_start' '' "runId=$runId main=$mainSha tasks=$TasksPath"

$repoSlug = ''
$remoteUrl = ((& git -C $repoRoot remote get-url origin 2>$null) -join '').Trim()
if ($remoteUrl -match 'github\.com[:/](.+?)(?:\.git)?$') { $repoSlug = $Matches[1] }
$openPrQuery = [ordered]@{ Ok = $false; Reason = ''; Branches = @{} }
if ($repoSlug) {
    $ghCommand = Get-Command gh -ErrorAction SilentlyContinue
    if ($ghCommand) {
        try {
            $prOutput = @(& $ghCommand.Source pr list --repo $repoSlug --state open --limit 200 --json headRefName,headRefOid,number 2>$null)
            $prExit = $LASTEXITCODE
            if ($prExit -eq 0) {
                $prText = ($prOutput -join "`n").Trim()
                if (!$prText) { $prText = '[]' }
                $parsedPrs = $prText | ConvertFrom-Json
                $branches = @{}
                foreach ($pr in @($parsedPrs)) {
                    if ($pr.headRefName) { $branches[[string]$pr.headRefName] = [ordered]@{ Number = $pr.number; Head = [string]$pr.headRefOid } }
                }
                $openPrQuery.Ok = $true
                $openPrQuery.Branches = $branches
            } else {
                $openPrQuery.Reason = "gh pr list exit $prExit"
            }
        } catch { $openPrQuery.Reason = $_.Exception.Message }
    } else { $openPrQuery.Reason = 'gh unavailable' }
} else { $openPrQuery.Reason = 'origin is not a GitHub remote' }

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
        TestCommand = [string](Get-TaskValue $inputTask @('testCommand', 'TestCommand') '')
        CiWaitCommand = [string](Get-TaskValue $inputTask @('ciWaitCommand', 'CiWaitCommand') '')
        AllowDirty = [bool](Get-TaskValue $inputTask @('allowDirty', 'AllowDirty') $false)
        ReuseExistingWorktree = [bool](Get-TaskValue $inputTask @('reuseExistingWorktree', 'ReuseExistingWorktree') $false)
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
        TestExitCode = $null
        CiExitCode = $null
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
    }
    $null = $tasks.Add($task)
}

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
    if (!$task.Prompt.Trim()) {
        $task.ValidationError = 'missing_prompt'
        Fail-Task $task $task.ValidationError
        continue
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
foreach ($task in @($tasks)) {
    if ($task.ValidationError -and $task.Status -eq 'Pending') { Fail-Task $task $task.ValidationError }
    if ($openPrQuery.Ok -and $openPrQuery.Branches.ContainsKey($task.Branch) -and !$task.AllowExistingOpenPr -and !$task.ValidationError) {
        Fail-Task $task "branch_has_open_pr:$($task.Branch)"
    }
}
Add-SchedulerEvent 'queue_loaded' '' ("tasks=" + $tasks.Count + " valid=" + @($tasks | Where-Object { $_.Status -eq 'Pending' }).Count)

$deadline = (Get-Date).AddSeconds($TotalTimeoutSeconds)
$script:powershellExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'

function Start-WorkerAttempt([object]$Task) {
    if ((Get-Date) -gt $deadline) { Fail-Task $Task 'total_timeout'; return }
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
            $addOut = @(& git -C $repoRoot worktree add -b $Task.Branch $Task.Worktree $Task.BaseSha 2>&1)
            if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $Task.Worktree)) {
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
    $Task.Attempts += 1
    $script:attemptSeq += 1
    $safeId = ($Task.Id -replace '[^A-Za-z0-9._-]', '_')
    if ($safeId.Length -gt 48) { $safeId = $safeId.Substring(0, 48) }
    $jobId = "pd-$safeId-$runShort-a$($Task.Attempts)"
    if ($jobId.Length -gt 100) { $jobId = $jobId.Substring(0, 100) }
    $promptFile = Join-Path $promptDir ("task-$safeId-attempt-$($Task.Attempts).md")
    $metaFile = $promptFile + '.json'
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
    $dirtyNow = @(& git -C $Task.Worktree status --porcelain 2>$null)
    $allowDirtyNow = [bool]($Task.AllowDirty -or ($Task.Attempts -gt 1 -and $dirtyNow.Count -gt 0))
    $plannedLiteral = @($Task.PlannedFiles | ForEach-Object { ConvertTo-PsSingleQuoted $_ }) -join ', '
    $launcherLines = @(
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
        '}',
        $(if ($ClaudeExecutable) { ('  $argMap.ClaudeCommand = ' + (ConvertTo-PsSingleQuoted $ClaudeExecutable)) } else { '# default claude command' }),
        '& $startTask @argMap',
        '$code = if ($null -eq $LASTEXITCODE) { 0 } else { [int]$LASTEXITCODE }',
        'exit $code'
    )
    [IO.File]::WriteAllText($launcherPath, ($launcherLines -join "`r`n") + "`r`n", (New-Object System.Text.UTF8Encoding($false)))
    $workerLog = Join-Path $logDir ("worker-$safeId-a$($Task.Attempts).out.log")
    $workerErrLog = Join-Path $logDir ("worker-$safeId-a$($Task.Attempts).err.log")
    $argString = '-NoProfile -ExecutionPolicy Bypass -File "' + $launcherPath + '"'
    $Task.CurrentJobId = $jobId
    $Task.WorkerLog = $workerLog
    $Task.WorkerErrLog = $workerErrLog
    $Task.StartedAt = (Get-Date).ToString('o')
    try {
        $capture = Get-ProcessCapture $script:powershellExe $argString $Task.Worktree
    } catch {
        Fail-Task $Task ("worker_launch_failed:" + $_.Exception.Message); return
    }
    $Task.RunState = $capture
    $Task.Status = 'Running'
    $Task.Error = ''
    $Task.NextRetryAt = $null
    Add-SchedulerEvent 'worker_start' $Task.Id ("attempt=$($Task.Attempts) jobId=$jobId worktree=$($Task.Worktree)")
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
    Add-SchedulerEvent 'verify_start' $Task.Id ("kind=$Kind attempt=$($Task.Attempts)")
}

function Finish-TaskPass([object]$Task) {
    if ($Task.Status -in @('Pass', 'Fail')) { return }
    $Task.Status = 'Pass'
    $Task.EndedAt = (Get-Date).ToString('o')
    Add-SchedulerEvent 'task_pass' $Task.Id ("commit=$($Task.CommitSha) changed=$($Task.ChangedFiles.Count)")
}

function Complete-WorkerAttempt([object]$Task) {
    $capture = $Task.RunState
    if ($null -eq $capture -or $null -eq $capture.Process) { return }
    $result = $null
    try {
        if (!$capture.Process.HasExited) { return }
        $capture.Process.WaitForExit()
        $exitCode = [int]$capture.Process.ExitCode
        $stdout = ''
        $stderr = ''
        try { if ($capture.OutTask) { $stdout = [string]$capture.OutTask.Result } } catch { }
        try { if ($capture.ErrTask) { $stderr = [string]$capture.ErrTask.Result } } catch { }
        try { [IO.File]::WriteAllText($Task.WorkerLog, $stdout, (New-Object System.Text.UTF8Encoding($false))) } catch { }
        try { [IO.File]::WriteAllText($Task.WorkerErrLog, $stderr, (New-Object System.Text.UTF8Encoding($false))) } catch { }
        $result = [pscustomobject]@{ ExitCode = $exitCode; StdOut = $stdout; StdErr = $stderr }
    } catch {
        $result = [pscustomobject]@{ ExitCode = 1; StdOut = ''; StdErr = $_.Exception.Message }
    }
    $Task.RunState = $null
    $Task.WorkerExitCode = $result.ExitCode
    $manifestPath = Join-Path $dataRoot ('jobs\' + $Task.CurrentJobId + '\manifest.json')
    $manifestStatus = $null
    if (Test-Path -LiteralPath $manifestPath) {
        try {
            $manifest = [IO.File]::ReadAllText($manifestPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
            $manifestStatus = [string]$manifest.Status
        } catch { }
    }
    $Task.ManifestStatus = $manifestStatus
    $head = ((& git -C $Task.Worktree rev-parse --verify HEAD 2>$null) -join '').Trim()
    $changed = @()
    if ($head -and $head -ne $Task.BaseHead) {
        $changed = @(& git -C $Task.Worktree diff --name-only ($Task.BaseHead + '..HEAD') 2>$null | Where-Object { $_ } | ForEach-Object { Normalize-RepoPath ([string]$_) })
    }
    $dirtyLines = @(& git -C $Task.Worktree status --porcelain 2>$null | Where-Object { $_ } | ForEach-Object { [string]$_ })
    $productionFiles = @($changed | Where-Object { Test-ProductionChangedFile $_ })
    $Task.ChangedFiles = $changed
    $Task.ProductionFiles = $productionFiles
    $Task.DirtyFiles = $dirtyLines
    $newCommit = [bool]($head -and $head -ne $Task.BaseHead)
    if ($newCommit) { $Task.CommitSha = $head }
    Add-SchedulerEvent 'worker_exit' $Task.Id ("attempt=$($Task.Attempts) exit=$($Task.WorkerExitCode) manifest=$manifestStatus head=$head changed=$($changed.Count) production=$($productionFiles.Count) dirty=$($dirtyLines.Count)")

    $logText = ($result.StdOut + "`n" + $result.StdErr + "`n" + (Read-TextTail (Join-Path $dataRoot ('jobs\' + $Task.CurrentJobId + '\logs\lifecycle.log'))) + "`n" + (Read-TextTail $Task.WorkerLog) + "`n" + (Read-TextTail $Task.WorkerErrLog))
    $attemptFailed = ($Task.WorkerExitCode -ne 0) -or ($manifestStatus -and $manifestStatus -notin @('finished')) -or !$newCommit -or ($productionFiles.Count -eq 0) -or ($dirtyLines.Count -gt 0)
    $retryable = ($Task.WorkerExitCode -ne 0 -or ($manifestStatus -and $manifestStatus -notin @('finished'))) -and (Test-RetryableText $logText)
    if ($attemptFailed -and $retryable -and !$newCommit -and $Task.Attempts -lt $Task.MaxAttempts) {
        $delay = $Task.RetryBaseDelaySeconds * [Math]::Pow(2, $Task.Attempts - 1)
        if ($delay -gt $RetryMaxDelaySeconds) { $delay = $RetryMaxDelaySeconds }
        if ($delay -lt 0) { $delay = 0 }
        $retryRecord = [ordered]@{
            Attempt = $Task.Attempts
            ExitCode = $Task.WorkerExitCode
            ManifestStatus = $manifestStatus
            DelaySeconds = $delay
            Reason = 'transient_api_or_worker_failure'
            NextRetryAt = (Get-Date).AddSeconds($delay).ToString('o')
        }
        $Task.Retries += [pscustomobject]$retryRecord
        $Task.NextRetryAt = (Get-Date).AddSeconds($delay)
        $Task.Status = 'Retrying'
        Add-SchedulerEvent 'retry_scheduled' $Task.Id ("after_attempt=$($Task.Attempts) delay=$delay exit=$($Task.WorkerExitCode)")
        return
    }
    if ($attemptFailed) {
        if ($Task.WorkerExitCode -ne 0 -or ($manifestStatus -and $manifestStatus -notin @('finished'))) {
            Fail-Task $Task ("worker_failed:exit=$($Task.WorkerExitCode);manifest=$manifestStatus")
        } elseif (!$newCommit) {
            Fail-Task $Task 'no_production_commit:no_new_commit'
        } elseif ($productionFiles.Count -eq 0) {
            Fail-Task $Task ('no_production_commit:changed=' + ($changed -join ','))
        } else {
            Fail-Task $Task ('uncommitted_changes:' + ($dirtyLines -join ';'))
        }
        return
    }
    if ($Task.TestCommand) {
        Start-Verification $Task 'test' $Task.TestCommand
    } elseif ($Task.CiWaitCommand) {
        Start-Verification $Task 'ciwait' $Task.CiWaitCommand
    } else {
        Finish-TaskPass $Task
    }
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
    $Task.VerifyState = $null
    if ($kind -eq 'test') {
        $Task.TestExitCode = $exitCode
        Add-SchedulerEvent 'verify_exit' $Task.Id ("kind=test exit=$exitCode")
        if ($exitCode -ne 0) { Fail-Task $Task "test_failed:exit=$exitCode"; return }
        if ($Task.CiWaitCommand) { Start-Verification $Task 'ciwait' $Task.CiWaitCommand; return }
        Finish-TaskPass $Task
        return
    }
    $Task.CiExitCode = $exitCode
    Add-SchedulerEvent 'verify_exit' $Task.Id ("kind=ciwait exit=$exitCode")
    if ($exitCode -ne 0) { Fail-Task $Task "ci_wait_failed:exit=$exitCode"; return }
    Finish-TaskPass $Task
}

function Get-RunningWorkerCount {
    return @($tasks | Where-Object { $_.Status -eq 'Running' }).Count
}

function Step-Dependencies {
    foreach ($task in $tasks) {
        if ($task.Status -ne 'Pending') { continue }
        $blockedFail = $null
        $waiting = $false
        foreach ($depId in $task.DependsOn) {
            $dep = $tasks | Where-Object { $_.Id -eq $depId } | Select-Object -First 1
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
                    if ($task.Status -eq 'Running' -and $task.RunState -and $task.RunState.Process -and !$task.RunState.Process.HasExited) {
                        try { & taskkill.exe /F /T /PID $task.RunState.Process.Id 2>$null | Out-Null } catch { }
                    }
                    if ($task.Status -eq 'Verifying' -and $task.VerifyState -and $task.VerifyState.Capture -and $task.VerifyState.Capture.Process -and !$task.VerifyState.Capture.Process.HasExited) {
                        try { & taskkill.exe /F /T /PID $task.VerifyState.Capture.Process.Id 2>$null | Out-Null } catch { }
                    }
                    Fail-Task $task 'total_timeout'
                }
            }
            break
        }
        foreach ($task in $tasks) {
            if ($task.Status -eq 'Running') { Complete-WorkerAttempt $task }
            elseif ($task.Status -eq 'Verifying') { Poll-Verification $task }
        }
        Step-Dependencies
        foreach ($task in $tasks) {
            if ($task.Status -eq 'Retrying' -and $task.NextRetryAt -and (Get-Date) -ge $task.NextRetryAt) {
                if ((Get-RunningWorkerCount) -lt $MaxConcurrency) {
                    Add-SchedulerEvent 'retry_start' $task.Id ("attempt=" + ($task.Attempts + 1))
                    Start-WorkerAttempt $task
                }
            }
        }
        $dispatched = $true
        while ($dispatched) {
            $dispatched = $false
            if ((Get-RunningWorkerCount) -ge $MaxConcurrency) { break }
            foreach ($task in $tasks) {
                if ($task.Status -ne 'Pending') { continue }
                $depsOk = $true
                foreach ($depId in $task.DependsOn) {
                    $dep = $tasks | Where-Object { $_.Id -eq $depId } | Select-Object -First 1
                    if (!$dep -or $dep.Status -ne 'Pass') { $depsOk = $false; break }
                }
                if (!$depsOk) { continue }
                Start-WorkerAttempt $task
                $dispatched = $true
                break
            }
        }
        $active = @($tasks | Where-Object { $_.Status -in @('Pending', 'Retrying', 'Running', 'Verifying') })
        if ($active.Count -eq 0) { break }
        Start-Sleep -Milliseconds 120
    }
} catch {
    foreach ($task in $tasks) {
        if ($task.Status -in @('Pending', 'Retrying', 'Running', 'Verifying')) { Fail-Task $task ("scheduler_exception:" + $_.Exception.Message) }
    }
    Add-SchedulerEvent 'scheduler_exception' '' $_.Exception.Message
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
    OpenPrQuery = $openPrQuery
    AllPass = $allPass
    Tasks = @($tasks | ForEach-Object {
        [ordered]@{
            Id = $_.Id
            Title = $_.Title
            Status = $_.Status
            Branch = $_.Branch
            Worktree = $_.Worktree
            Attempts = $_.Attempts
            MaxAttempts = $_.MaxAttempts
            CommitSha = $_.CommitSha
            BaseHead = $_.BaseHead
            ChangedFiles = @($_.ChangedFiles)
            ProductionFiles = @($_.ProductionFiles)
            DirtyFiles = @($_.DirtyFiles)
            WorkerExitCode = $_.WorkerExitCode
            ManifestStatus = $_.ManifestStatus
            TestExitCode = $_.TestExitCode
            CiExitCode = $_.CiExitCode
            Retries = @($_.Retries)
            Error = $_.Error
            StartedAt = $_.StartedAt
            EndedAt = $_.EndedAt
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
