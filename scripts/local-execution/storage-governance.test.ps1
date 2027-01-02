$ErrorActionPreference = 'Stop'

$startTaskPath = Join-Path $PSScriptRoot 'start-task.ps1'
$finishTaskPath = Join-Path $PSScriptRoot 'finish-task.ps1'
if (!(Test-Path -LiteralPath $startTaskPath)) { throw "start-task.ps1 missing: $startTaskPath" }
if (!(Test-Path -LiteralPath $finishTaskPath)) { throw "finish-task.ps1 missing: $finishTaskPath" }

$baseDir = Join-Path 'D:\fund-boll-ledger-data\local-execution-tests' ('run-' + [guid]::NewGuid().ToString('N'))
$repoDir = Join-Path $baseDir 'repo'
$wtRoot = Join-Path $baseDir 'worktrees'
$currentWt = Join-Path $wtRoot 'wt-current'
$dataRoot = Join-Path $baseDir 'data'
$fakeBin = Join-Path $baseDir 'bin'
$remoteUrl = (($baseDir -replace '\\', '/') + '/remote/github.com/just2512/fund-boll-ledger.git')
$script:results = @()
$script:failures = @()
$script:createdGlobalDirs = @()
$script:dummyProcess = $null
$script:junctions = @()

function Invoke-Checked([string]$FilePath, [string[]]$Arguments) {
    $previousErrorAction = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = @(& $FilePath @Arguments 2>&1 | ForEach-Object { [string]$_ })
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previousErrorAction
    }
    if ($code -ne 0) { throw "$FilePath failed with exit $code`: $($output -join ' ')" }
    return ($output -join "`n").Trim()
}

function Get-BranchStorageSlug([string]$BranchName) {
    $readable = ($BranchName -replace '[^A-Za-z0-9._-]', '_')
    if (!$readable) { $readable = 'branch' }
    if ($readable.Length -gt 64) { $readable = $readable.Substring(0, 64) }
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $digest = (($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($BranchName)) | ForEach-Object { $_.ToString('x2') }) -join '').Substring(0, 12)
    } finally { $sha.Dispose() }
    return "$readable-$digest"
}

function Write-JsonFile([string]$Path, $Value) {
    $json = $Value | ConvertTo-Json -Depth 10
    [IO.File]::WriteAllText($Path, $json + "`r`n", (New-Object System.Text.UTF8Encoding($false)))
}

function Read-JsonFile([string]$Path) {
    if (!(Test-Path -LiteralPath $Path)) { return $null }
    return [IO.File]::ReadAllText($Path) | ConvertFrom-Json
}

function Get-Prop([object]$Object, [string]$Name) {
    if ($null -eq $Object) { return $null }
    $prop = $Object.PSObject.Properties[$Name]
    if ($prop) { return $prop.Value }
    return $null
}

function New-CargoTargetDir([string]$Root, [string]$BranchName, [string]$Content = 'artifact') {
    $target = Join-Path $Root ('cargo-target\' + (Get-BranchStorageSlug $BranchName))
    New-Item -ItemType Directory -Force -Path $target | Out-Null
    [IO.File]::WriteAllText((Join-Path $target 'artifact.bin'), $Content, (New-Object System.Text.UTF8Encoding($false)))
    return $target
}

function Set-FakeGhState([string[]]$OpenBranches, [object[]]$ClosedPrs, [bool]$OpenFail = $false, [bool]$ClosedFail = $false) {
    $openJson = @()
    foreach ($name in $OpenBranches) { $openJson += [ordered]@{ headRefName = $name } }
    $closedJson = @()
    foreach ($pr in $ClosedPrs) { $closedJson += [ordered]@{ headRefName = $pr.Name; mergedAt = $pr.MergedAt } }
    [IO.File]::WriteAllText((Join-Path $fakeBin 'open.json'), (ConvertTo-Json -InputObject @($openJson) -Depth 5) + "`n", (New-Object System.Text.UTF8Encoding($false)))
    [IO.File]::WriteAllText((Join-Path $fakeBin 'closed.json'), (ConvertTo-Json -InputObject @($closedJson) -Depth 5) + "`n", (New-Object System.Text.UTF8Encoding($false)))
    foreach ($flag in @(@('open-fail', $OpenFail), @('closed-fail', $ClosedFail))) {
        $flagPath = Join-Path $fakeBin ($flag[0] + '.flag')
        if ($flag[1]) { [IO.File]::WriteAllText($flagPath, 'fail') }
        elseif (Test-Path -LiteralPath $flagPath) { Remove-Item -LiteralPath $flagPath -Force }
    }
}

function New-TestJobManifest([string]$Root, [string]$JobId, [string]$Worktree, [string]$Branch, [string]$Status = 'active') {
    $jobDir = Join-Path $Root ('jobs\' + $JobId)
    $tmpDir = Join-Path $jobDir 'tmp'
    New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null
    [IO.File]::WriteAllText((Join-Path $tmpDir 'sentinel.txt'), 'temp', (New-Object System.Text.UTF8Encoding($false)))
    $manifest = [ordered]@{
        Task = 'StorageGovernanceTest'
        JobId = $JobId
        Status = $Status
        OwnerPid = $PID
        OwnerProcess = $null
        StartedAt = (Get-Date).ToString('o')
        EndedAt = $null
        Repo = $repoDir
        Worktree = $Worktree
        Branch = $Branch
        HeadSha = ''
        BaseMainSha = ''
        PlannedFiles = @()
        Command = ''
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
        TempDir = $tmpDir
        Environment = [ordered]@{
            TEMP = $tmpDir
            TMP = $tmpDir
            CLAUDE_CODE_TMPDIR = $tmpDir
            npm_config_cache = (Join-Path $Root 'cache\npm')
            PLAYWRIGHT_BROWSERS_PATH = (Join-Path $Root 'cache\ms-playwright')
            CARGO_HOME = 'D:\ProgramData\cargo'
            RUSTUP_HOME = 'D:\ProgramData\rustup'
            CARGO_TARGET_DIR = (Join-Path $Root ('cargo-target\' + (Get-BranchStorageSlug $Branch)))
            ANDROID_HOME = $null
            ANDROID_SDK_ROOT = $null
            ANDROID_USER_HOME = (Join-Path $Root 'android\user')
            GRADLE_USER_HOME = (Join-Path $Root 'android\gradle')
            GRADLE_OPTS = ('-Djava.io.tmpdir=' + $tmpDir)
        }
    }
    Write-JsonFile (Join-Path $jobDir 'manifest.json') $manifest
    return $jobId
}

function Invoke-FinishTaskCase([string]$JobId, [string]$DataRootPath, [string]$WorktreeRootPath) {
    $savedPath = $env:PATH
    $env:PATH = $fakeBin + ';' + $savedPath
    $errorText = ''
    try {
        $params = @{
            JobId = $JobId
            Repo = $repoDir
            WorktreeRoot = $WorktreeRootPath
            DataRoot = $DataRootPath
        }
        & $finishTaskPath @params | Out-Null
    } catch {
        $errorText = $_.Exception.Message
    } finally {
        $env:PATH = $savedPath
    }
    $manifest = Read-JsonFile (Join-Path $DataRootPath ('jobs\' + $JobId + '\manifest.json'))
    return [pscustomobject]@{
        Error = $errorText
        Manifest = $manifest
        Keep = @(Get-Prop (Get-Prop $manifest 'Lists') 'KEEP')
        Delete = @(Get-Prop (Get-Prop $manifest 'Lists') 'DELETE')
        Unknown = @(Get-Prop (Get-Prop $manifest 'Lists') 'UNKNOWN')
    }
}

function Add-CaseResult([string]$Name, [bool]$Passed, [object]$Details, [string]$ErrorText = '') {
    $script:results += [pscustomobject][ordered]@{ name = $Name; passed = $Passed; error = $ErrorText; details = $Details }
    if (!$Passed) { $script:failures += "$Name`: $ErrorText" }
}

function Assert-True([bool]$Condition, [string]$Message) {
    if (!$Condition) { throw $Message }
}

function Add-BranchWorktree([string]$Branch, [string]$Folder, [switch]$NoCommit) {
    $wt = Join-Path $wtRoot $Folder
    Invoke-Checked 'git' @('-C', $repoDir, 'worktree', 'add', '-b', $Branch, $wt, 'main') | Out-Null
    if (!$NoCommit) {
        [IO.File]::WriteAllText((Join-Path $wt 'branch.txt'), $Branch, (New-Object System.Text.UTF8Encoding($false)))
        Invoke-Checked 'git' @('-C', $wt, 'add', 'branch.txt') | Out-Null
        Invoke-Checked 'git' @('-C', $wt, 'commit', '-m', "commit for $Branch") | Out-Null
    }
    return $wt
}

try {
    New-Item -ItemType Directory -Force -Path $baseDir, $wtRoot, $fakeBin, (Join-Path $dataRoot 'cache\npm'), (Join-Path $dataRoot 'cache\ms-playwright'), (Join-Path $dataRoot 'android\user'), (Join-Path $dataRoot 'android\gradle') | Out-Null
    foreach ($globalDir in @('D:\ProgramData\cargo', 'D:\ProgramData\rustup')) {
        if (!(Test-Path -LiteralPath $globalDir)) {
            New-Item -ItemType Directory -Force -Path $globalDir | Out-Null
            $script:createdGlobalDirs += $globalDir
        }
    }

    # Fake gh: responds to --state open/closed queries with controlled JSON so tests stay offline.
    $ghCmdTemplate = @"
@echo off
setlocal
set "ARGS=%*"
echo %ARGS% | findstr /C:"--state closed" >nul
if errorlevel 1 goto open_query
if exist "__CLOSED_FAIL__" exit /b 1
type "__CLOSED_JSON__"
exit /b 0
:open_query
if exist "__OPEN_FAIL__" exit /b 1
type "__OPEN_JSON__"
exit /b 0
"@
    $ghCmd = $ghCmdTemplate.Replace('__CLOSED_FAIL__', (Join-Path $fakeBin 'closed-fail.flag'))
    $ghCmd = $ghCmd.Replace('__CLOSED_JSON__', (Join-Path $fakeBin 'closed.json'))
    $ghCmd = $ghCmd.Replace('__OPEN_FAIL__', (Join-Path $fakeBin 'open-fail.flag'))
    $ghCmd = $ghCmd.Replace('__OPEN_JSON__', (Join-Path $fakeBin 'open.json'))
    [IO.File]::WriteAllText((Join-Path $fakeBin 'gh.cmd'), $ghCmd, [Text.Encoding]::ASCII)

    # Fixture repository with a local bare remote whose path matches the GitHub slug regex.
    Invoke-Checked 'git' @('init', $repoDir) | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'symbolic-ref', 'HEAD', 'refs/heads/main') | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'config', 'user.email', 'governance-test@example.invalid') | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'config', 'user.name', 'Governance Test') | Out-Null
    [IO.File]::WriteAllText((Join-Path $repoDir 'README.md'), "governance fixture`n", (New-Object System.Text.UTF8Encoding($false)))
    Invoke-Checked 'git' @('-C', $repoDir, 'add', 'README.md') | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'commit', '-m', 'init') | Out-Null
    $remoteDir = Split-Path -Parent $remoteUrl
    New-Item -ItemType Directory -Force -Path $remoteDir | Out-Null
    Invoke-Checked 'git' @('init', '--bare', $remoteUrl) | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'remote', 'add', 'origin', $remoteUrl) | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'push', '-u', 'origin', 'main') | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'worktree', 'add', '-b', 'current-branch', $currentWt, 'main') | Out-Null

    # Case 1: start-task -> finish records real C: baseline/after evidence and all write-scope env paths on D.
    Set-FakeGhState @() @()
    $mainSha = (Invoke-Checked 'git' @('-C', $repoDir, 'rev-parse', 'main')).Trim()
    $startArgs = @(
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $startTaskPath,
        '-Task', 'StorageGovernanceCDriveGuard',
        '-ExpectedMainSha', $mainSha,
        '-Repo', $repoDir,
        '-WorktreeRoot', $wtRoot,
        '-DataRoot', $dataRoot,
        '-JobId', 'governance-c-guard',
        '-Command', 'echo governance-c-guard'
    )
    $savedPath = $env:PATH
    $env:PATH = $fakeBin + ';' + $savedPath
    Push-Location -LiteralPath $currentWt
    try {
        $startOutput = @(& powershell.exe @startArgs 2>&1 | ForEach-Object { [string]$_ })
        $startExit = $LASTEXITCODE
    } finally {
        Pop-Location
        $env:PATH = $savedPath
    }
    $cGuardManifest = Read-JsonFile (Join-Path $dataRoot 'jobs\governance-c-guard\manifest.json')
    $cGuardDetails = [ordered]@{
        exitCode = $startExit
        status = [string](Get-Prop $cGuardManifest 'Status')
        writeScopeEnv = @(Get-Prop $cGuardManifest 'WriteScopeEnv')
        writeScopeWarnings = @(Get-Prop $cGuardManifest 'WriteScopeWarnings')
        cDriveGuard = Get-Prop $cGuardManifest 'CDriveGuard'
        tempExists = (Test-Path -LiteralPath (Join-Path $dataRoot 'jobs\governance-c-guard\tmp'))
    }
    try {
        Assert-True ($startExit -eq 0) "expected start-task exit 0, got $startExit; output=$($startOutput -join ' ')"
        Assert-True ($cGuardDetails.status -eq 'finished') "expected finished, got $($cGuardDetails.status)"
        Assert-True (@($cGuardDetails.writeScopeEnv).Count -ge 10) 'expected write-scope env audit entries'
        Assert-True (@($cGuardDetails.writeScopeEnv | Where-Object { $_.OnD -ne $true }).Count -eq 0) 'expected every enforced write-scope env path on D'
        Assert-True ($null -ne $cGuardDetails.cDriveGuard) 'expected CDriveGuard record in manifest'
        Assert-True ($null -ne (Get-Prop $cGuardDetails.cDriveGuard 'Before')) 'expected C: baseline snapshot'
        Assert-True ($null -ne (Get-Prop $cGuardDetails.cDriveGuard 'After')) 'expected C: after snapshot'
        $comparison = Get-Prop $cGuardDetails.cDriveGuard 'Comparison'
        $comparisonStatus = [string](Get-Prop $comparison 'Status')
        Assert-True ($comparisonStatus -in @('unchanged', 'changed', 'unknown')) "unexpected C: guard status $comparisonStatus"
        Assert-True (!$cGuardDetails.tempExists) 'expected job temp removed by finish'
        Add-CaseResult 'c_drive_guard_and_write_scope' $true $cGuardDetails
    } catch {
        Add-CaseResult 'c_drive_guard_and_write_scope' $false $cGuardDetails $_.Exception.Message
    }

    # Shared cache / protected data sentinels that must survive every cleanup path.
    foreach ($sentinel in @(
        (Join-Path $dataRoot 'cache\npm\keep.txt'),
        (Join-Path $dataRoot 'cache\ms-playwright\keep.txt'),
        (Join-Path $dataRoot 'android\user\keep.txt'),
        (Join-Path $dataRoot 'android\gradle\keep.txt')
    )) {
        [IO.File]::WriteAllText($sentinel, 'keep', (New-Object System.Text.UTF8Encoding($false)))
    }

    # Merged branch with a real commit merged into main, worktree + hashed target + legacy target.
    $mergedLegacyWt = Add-BranchWorktree 'governance/merged-legacy' 'wt-merged-legacy'
    Invoke-Checked 'git' @('-C', $repoDir, 'merge', '--no-ff', 'governance/merged-legacy', '-m', 'merge governance/merged-legacy') | Out-Null
    Invoke-Checked 'git' @('-C', $repoDir, 'push', 'origin', 'main') | Out-Null
    $mergedLegacyTarget = New-CargoTargetDir $dataRoot 'governance/merged-legacy'
    $legacyTarget = Join-Path $dataRoot 'cargo-target\governance_merged-legacy'
    New-Item -ItemType Directory -Force -Path $legacyTarget | Out-Null
    [IO.File]::WriteAllText((Join-Path $legacyTarget 'legacy.bin'), 'legacy', (New-Object System.Text.UTF8Encoding($false)))

    # Open PR branch: merged into main, clean worktree, target exists.
    $openPrWt = Add-BranchWorktree 'open-pr-branch' 'wt-open-pr' -NoCommit
    $openPrTarget = New-CargoTargetDir $dataRoot 'open-pr-branch'

    # Unmerged branch with a unique commit.
    $unmergedWt = Add-BranchWorktree 'unmerged-branch' 'wt-unmerged'
    $unmergedTarget = New-CargoTargetDir $dataRoot 'unmerged-branch'

    # Abandoned: PR closed without merge, unique commit, clean worktree.
    $abandonedWt = Add-BranchWorktree 'abandoned-branch' 'wt-abandoned'
    $abandonedTarget = New-CargoTargetDir $dataRoot 'abandoned-branch'
    Invoke-Checked 'git' @('-C', $repoDir, 'branch', 'abandoned-no-wt', 'unmerged-branch') | Out-Null
    $abandonedNoWtTarget = New-CargoTargetDir $dataRoot 'abandoned-no-wt'

    # Active job holds a branch reference but branch is merged and not checked out.
    Invoke-Checked 'git' @('-C', $repoDir, 'branch', 'active-ref-branch', 'main') | Out-Null
    $activeRefTarget = New-CargoTargetDir $dataRoot 'active-ref-branch'
    $activeOtherJob = New-TestJobManifest $dataRoot 'governance-active-other' (Join-Path $baseDir 'fake-active-wt') 'active-ref-branch' 'active'
    $activeOtherManifestPath = Join-Path $dataRoot ('jobs\' + $activeOtherJob + '\manifest.json')
    $activeOtherObj = [IO.File]::ReadAllText($activeOtherManifestPath) | ConvertFrom-Json
    $activeOtherObj.Environment.CARGO_TARGET_DIR = $activeRefTarget
    Write-JsonFile $activeOtherManifestPath $activeOtherObj

    # In-use target: dummy process command line references the target path; branch is merged.
    Invoke-Checked 'git' @('-C', $repoDir, 'branch', 'inuse-branch', 'main') | Out-Null
    $inuseTarget = New-CargoTargetDir $dataRoot 'inuse-branch'
    $dummyInfo = New-Object System.Diagnostics.ProcessStartInfo
    $dummyInfo.FileName = 'powershell.exe'
    $dummyInfo.Arguments = '-NoProfile -Command "Start-Sleep -Seconds 120; # ' + $inuseTarget + '"'
    $dummyInfo.UseShellExecute = $false
    $dummyInfo.CreateNoWindow = $true
    $script:dummyProcess = [System.Diagnostics.Process]::Start($dummyInfo)
    Start-Sleep -Milliseconds 700

    # Dirty merged worktree must be kept.
    $dirtyWt = Add-BranchWorktree 'dirty-merged' 'wt-dirty' -NoCommit
    $dirtyTarget = New-CargoTargetDir $dataRoot 'dirty-merged'
    [IO.File]::WriteAllText((Join-Path $dirtyWt 'untracked.txt'), 'dirty', (New-Object System.Text.UTF8Encoding($false)))

    # Reparse point target must be kept (junction to a protected directory).
    $reparseWt = Add-BranchWorktree 'reparse-merged' 'wt-reparse' -NoCommit
    $reparseSource = Join-Path $baseDir 'reparse-protected'
    New-Item -ItemType Directory -Force -Path $reparseSource | Out-Null
    [IO.File]::WriteAllText((Join-Path $reparseSource 'protected.bin'), 'protected', (New-Object System.Text.UTF8Encoding($false)))
    $reparseTarget = Join-Path $dataRoot ('cargo-target\' + (Get-BranchStorageSlug 'reparse-merged'))
    $mklinkArgs = 'mklink /J "' + $reparseTarget + '" "' + $reparseSource + '"'
    $mklinkOutput = @(& cmd.exe /c $mklinkArgs 2>&1)
    $reparseCreated = ($LASTEXITCODE -eq 0) -and (Test-Path -LiteralPath $reparseTarget)
    if ($reparseCreated) { $script:junctions += $reparseTarget }

    # Current job cargo target: normal finish must preserve it for incremental builds.
    $currentTarget = New-CargoTargetDir $dataRoot 'current-branch' 'current-job-cache'

    Set-FakeGhState @('open-pr-branch') @(
        @{ Name = 'abandoned-branch'; MergedAt = $null },
        @{ Name = 'abandoned-no-wt'; MergedAt = $null },
        @{ Name = 'governance/merged-legacy'; MergedAt = '2026-12-28T00:00:00Z' },
        @{ Name = 'unmerged-branch'; MergedAt = '2026-12-28T00:00:00Z' }
    )
    $currentJob = New-TestJobManifest $dataRoot 'governance-run1' $currentWt 'current-branch' 'active'
    $run1 = Invoke-FinishTaskCase $currentJob $dataRoot $wtRoot
    $run1Details = [ordered]@{
        error = $run1.Error
        status = [string](Get-Prop $run1.Manifest 'Status')
        deletedBranches = @(Get-Prop (Get-Prop $run1.Manifest 'BranchCleanup') 'Deleted')
        abandoned = @(Get-Prop (Get-Prop $run1.Manifest 'BranchCleanup') 'Abandoned')
        historicalTargets = @(Get-Prop (Get-Prop $run1.Manifest 'Cleanup') 'HistoricalTargets')
        keep = $run1.Keep
        delete = $run1.Delete
        unknown = $run1.Unknown
        cDriveStatus = [string](Get-Prop (Get-Prop (Get-Prop $run1.Manifest 'CDriveGuard') 'Comparison') 'Status')
        facts = [ordered]@{
            mergedLegacyBranchExists = [bool](@(& git -C $repoDir branch --list 'governance/merged-legacy')).Count
            mergedLegacyWtExists = (Test-Path -LiteralPath $mergedLegacyWt)
            mergedLegacyTargetExists = (Test-Path -LiteralPath $mergedLegacyTarget)
            legacyTargetExists = (Test-Path -LiteralPath $legacyTarget)
            openPrBranchExists = [bool](@(& git -C $repoDir branch --list 'open-pr-branch')).Count
            openPrWtExists = (Test-Path -LiteralPath $openPrWt)
            openPrTargetExists = (Test-Path -LiteralPath $openPrTarget)
            unmergedBranchExists = [bool](@(& git -C $repoDir branch --list 'unmerged-branch')).Count
            unmergedWtExists = (Test-Path -LiteralPath $unmergedWt)
            unmergedTargetExists = (Test-Path -LiteralPath $unmergedTarget)
            abandonedBranchExists = [bool](@(& git -C $repoDir branch --list 'abandoned-branch')).Count
            abandonedWtExists = (Test-Path -LiteralPath $abandonedWt)
            abandonedTargetExists = (Test-Path -LiteralPath $abandonedTarget)
            abandonedNoWtBranchExists = [bool](@(& git -C $repoDir branch --list 'abandoned-no-wt')).Count
            abandonedNoWtTargetExists = (Test-Path -LiteralPath $abandonedNoWtTarget)
            activeRefBranchExists = [bool](@(& git -C $repoDir branch --list 'active-ref-branch')).Count
            activeRefTargetExists = (Test-Path -LiteralPath $activeRefTarget)
            inuseBranchExists = [bool](@(& git -C $repoDir branch --list 'inuse-branch')).Count
            inuseTargetExists = (Test-Path -LiteralPath $inuseTarget)
            dirtyBranchExists = [bool](@(& git -C $repoDir branch --list 'dirty-merged')).Count
            dirtyWtExists = (Test-Path -LiteralPath $dirtyWt)
            dirtyTargetExists = (Test-Path -LiteralPath $dirtyTarget)
            reparseCreated = $reparseCreated
            reparseTargetExists = (Test-Path -LiteralPath $reparseTarget)
            reparseProtectedFileExists = (Test-Path -LiteralPath (Join-Path $reparseSource 'protected.bin'))
            currentTargetKept = (Test-Path -LiteralPath (Join-Path $currentTarget 'artifact.bin'))
            sharedCacheKept = (Test-Path -LiteralPath (Join-Path $dataRoot 'cache\npm\keep.txt'))
            playwrightCacheKept = (Test-Path -LiteralPath (Join-Path $dataRoot 'cache\ms-playwright\keep.txt'))
            androidKeepKept = (Test-Path -LiteralPath (Join-Path $dataRoot 'android\user\keep.txt'))
            jobTempExists = (Test-Path -LiteralPath (Join-Path $dataRoot ('jobs\' + $currentJob + '\tmp')))
        }
    }
    try {
        Assert-True ([string]::IsNullOrEmpty($run1.Error)) "finish threw: $($run1.Error)"
        Assert-True ($run1Details.status -eq 'finished') "expected finished, got $($run1Details.status)"
        $facts = $run1Details.facts
        Assert-True (!$facts.mergedLegacyBranchExists -and !$facts.mergedLegacyWtExists -and !$facts.mergedLegacyTargetExists) 'merged branch/worktree/hashed target should be recycled'
        Assert-True ($facts.legacyTargetExists) 'legacy-slug target must be kept'
        Assert-True ($facts.openPrBranchExists -and $facts.openPrWtExists -and $facts.openPrTargetExists) 'open PR branch/worktree/target must be kept'
        Assert-True ($facts.unmergedBranchExists -and $facts.unmergedWtExists -and $facts.unmergedTargetExists) 'unmerged branch/worktree/target must be kept'
        Assert-True ($facts.abandonedBranchExists) 'abandoned unmerged branch ref must be kept'
        Assert-True (!$facts.abandonedWtExists -and !$facts.abandonedTargetExists) 'abandoned closed-PR worktree and target should be cleaned'
        Assert-True ($facts.abandonedNoWtBranchExists -and !$facts.abandonedNoWtTargetExists) 'abandoned branch without worktree keeps ref but cleans target'
        Assert-True ($facts.activeRefBranchExists -and $facts.activeRefTargetExists) 'active job branch reference must keep branch and target'
        Assert-True (!$facts.inuseBranchExists -and $facts.inuseTargetExists) 'merged branch can be deleted while in-use cargo target stays'
        Assert-True ($facts.dirtyBranchExists -and $facts.dirtyWtExists -and $facts.dirtyTargetExists) 'dirty merged worktree must be kept'
        if ($facts.reparseCreated) {
            Assert-True ($facts.reparseTargetExists -and $facts.reparseProtectedFileExists) 'reparse cargo target and its protected target must be kept'
        }
        Assert-True ($facts.currentTargetKept) 'normal finish must keep current branch cargo target'
        Assert-True ($facts.sharedCacheKept -and $facts.playwrightCacheKept -and $facts.androidKeepKept) 'shared caches must be kept'
        Assert-True (!$facts.jobTempExists) 'job temp should be removed'
        Assert-True (@(@($run1Details.abandoned) | Where-Object { $_.Branch -eq 'abandoned-branch' }).Count -gt 0) 'expected abandoned branch audit entry'
        Assert-True (@(@($run1Details.unknown) | Where-Object { $_ -match 'active job reference' }).Count -gt 0) 'expected active job branch KEEP evidence'
        Assert-True (@(@($run1Details.unknown) | Where-Object { $_ -match 'historical cargo target kept \(UNKNOWN\)' }).Count -gt 0) 'expected in-use cargo target KEEP evidence'
        Assert-True (@(@($run1Details.keep) | Where-Object { $_ -match 'abandoned branch kept' }).Count -gt 0) 'expected abandoned branch kept evidence'
        Assert-True (@(@($run1Details.keep) | Where-Object { $_ -match 'legacy historical cargo target' }).Count -gt 0) 'expected legacy target KEEP evidence'
        Add-CaseResult 'safe_recycle_and_protections' $true $run1Details
    } catch {
        Add-CaseResult 'safe_recycle_and_protections' $false $run1Details $_.Exception.Message
    } finally {
        if ($null -ne $script:dummyProcess) {
            try { if (!$script:dummyProcess.HasExited) { $script:dummyProcess.Kill() } } catch { }
            try { $script:dummyProcess.Dispose() } catch { }
            $script:dummyProcess = $null
        }
    }

    # Case 2: missing/corrupt other job manifest blocks historical worktree/branch/target deletion (UNKNOWN/KEEP).
    $dataRoot2 = Join-Path $baseDir 'data2'
    New-Item -ItemType Directory -Force -Path (Join-Path $dataRoot2 'jobs\corrupt-job'), (Join-Path $dataRoot2 'cache\npm') | Out-Null
    $blockedWt = Add-BranchWorktree 'blocked-merged' 'wt-blocked' -NoCommit
    $blockedTarget = New-CargoTargetDir $dataRoot2 'blocked-merged'
    $job2 = New-TestJobManifest $dataRoot2 'governance-run2' $currentWt 'current-branch' 'active'
    Set-FakeGhState @() @()
    $run2 = Invoke-FinishTaskCase $job2 $dataRoot2 $wtRoot
    $run2Details = [ordered]@{
        error = $run2.Error
        status = [string](Get-Prop $run2.Manifest 'Status')
        blockedBranchExists = [bool](@(& git -C $repoDir branch --list 'blocked-merged')).Count
        blockedWtExists = (Test-Path -LiteralPath $blockedWt)
        blockedTargetExists = (Test-Path -LiteralPath $blockedTarget)
        unknown = $run2.Unknown
    }
    try {
        Assert-True ([string]::IsNullOrEmpty($run2.Error)) "finish threw: $($run2.Error)"
        Assert-True ($run2Details.blockedBranchExists -and $run2Details.blockedWtExists -and $run2Details.blockedTargetExists) 'corrupt other manifest must block historical cleanup'
        Assert-True (($run2Details.unknown | Where-Object { $_ -match 'other job manifest missing' }).Count -gt 0) 'expected corrupt manifest UNKNOWN evidence'
        Add-CaseResult 'corrupt_manifest_blocks_cleanup' $true $run2Details
    } catch {
        Add-CaseResult 'corrupt_manifest_blocks_cleanup' $false $run2Details $_.Exception.Message
    }

    # Case 3: closed PR query failure leaves an unmerged branch's abandoned state UNKNOWN and keeps storage.
    $dataRoot3 = Join-Path $baseDir 'data3'
    New-Item -ItemType Directory -Force -Path (Join-Path $dataRoot3 'cache\npm') | Out-Null
    $unknownAbandonedWt = Add-BranchWorktree 'unknown-abandoned' 'wt-unknown-abandoned'
    $unknownAbandonedTarget = New-CargoTargetDir $dataRoot3 'unknown-abandoned'
    $job3 = New-TestJobManifest $dataRoot3 'governance-run3' $currentWt 'current-branch' 'active'
    Set-FakeGhState @() @() -ClosedFail $true
    $run3 = Invoke-FinishTaskCase $job3 $dataRoot3 $wtRoot
    $run3Branch = @(Get-Prop (Get-Prop $run3.Manifest 'BranchCleanup') 'AllLocalBranches' | Where-Object { $_.Branch -eq 'unknown-abandoned' } | Select-Object -First 1)
    $run3Details = [ordered]@{
        error = $run3.Error
        status = [string](Get-Prop $run3.Manifest 'Status')
        closedPrQuery = Get-Prop $run3.Manifest 'ClosedPrQuery'
        unknownAbandonedBranchExists = [bool](@(& git -C $repoDir branch --list 'unknown-abandoned')).Count
        unknownAbandonedWtExists = (Test-Path -LiteralPath $unknownAbandonedWt)
        unknownAbandonedTargetExists = (Test-Path -LiteralPath $unknownAbandonedTarget)
        branchAudit = $run3Branch
        worktreeCleanup = @(Get-Prop (Get-Prop $run3.Manifest 'WorktreeCleanup') 'AllCandidates' | Where-Object { $_.Branch -eq 'unknown-abandoned' })
    }
    try {
        Assert-True ([string]::IsNullOrEmpty($run3.Error)) "finish threw: $($run3.Error)"
        Assert-True ($run3Details.unknownAbandonedBranchExists -and $run3Details.unknownAbandonedWtExists -and $run3Details.unknownAbandonedTargetExists) 'closed PR query failure must keep abandoned candidate storage'
        Assert-True ((Get-Prop $run3Details.closedPrQuery 'Ok') -eq $false) 'expected ClosedPrQuery Ok=false evidence'
        Assert-True ($run3Branch.Count -gt 0 -and [string]$run3Branch[0].Lifecycle -eq 'unknown') "expected branch lifecycle unknown, got $($run3Branch[0].Lifecycle)"
        Add-CaseResult 'closed_pr_query_unknown_keeps_storage' $true $run3Details
    } catch {
        Add-CaseResult 'closed_pr_query_unknown_keeps_storage' $false $run3Details $_.Exception.Message
    }
} finally {
    if ($null -ne $script:dummyProcess) {
        try { if (!$script:dummyProcess.HasExited) { $script:dummyProcess.Kill() } } catch { }
    }
    foreach ($junction in $script:junctions) {
        try { & cmd.exe /c ('rmdir "' + $junction + '"') 2>$null | Out-Null } catch { }
    }
    if (Test-Path -LiteralPath $baseDir) {
        Remove-Item -LiteralPath $baseDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    foreach ($globalDir in $script:createdGlobalDirs) {
        if (Test-Path -LiteralPath $globalDir) {
            $remaining = @(Get-ChildItem -LiteralPath $globalDir -Force -ErrorAction SilentlyContinue)
            if ($remaining.Count -eq 0) { Remove-Item -LiteralPath $globalDir -Force -ErrorAction SilentlyContinue }
        }
    }
}

$summary = [ordered]@{
    test = 'local-execution-storage-governance'
    passed = ($script:failures.Count -eq 0)
    failedCount = $script:failures.Count
    failures = $script:failures
    results = $script:results
}
Write-Output ($summary | ConvertTo-Json -Depth 10)
if ($script:failures.Count -gt 0) { exit 1 }
exit 0
