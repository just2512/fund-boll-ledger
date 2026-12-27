[CmdletBinding()]
param(
    [string]$JobId = '',
    [string]$Repo = 'D:\fund-boll-ledger',
    [string]$WorktreeRoot = 'D:\fund-boll-ledger-worktrees',
    [string]$DataRoot = 'D:\fund-boll-ledger-data',
    [string[]]$ProtectedBranches = @(
        'backup/p5-thirdparty-local-20261213',
        'evidence/p1-szse80-crossborder',
        'feat/p1-official-classification-audit-20261206'
    ),
    [string[]]$ProtectedPrefixes = @('backup/', 'evidence/'),
    [switch]$CleanBuildOutputs,
    [string]$Result = ''
)

$ErrorActionPreference = 'Stop'

function Assert-OnD([string]$Path, [string]$Label) {
    if ([IO.Path]::GetPathRoot($Path) -ne 'D:\') { throw "$Label must be on D: $Path" }
}

function Write-JsonFile([string]$Path, $Value) {
    $json = $Value | ConvertTo-Json -Depth 10
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [IO.File]::WriteAllText($Path, $json + "`r`n", $utf8NoBom)
}

function Parse-Worktrees([string]$RepoRoot) {
    $result = @()
    $current = @{}
    foreach ($line in @(& git -C $RepoRoot worktree list --porcelain)) {
        if ([string]::IsNullOrWhiteSpace($line)) {
            if ($current.Count -gt 0) { $result += [pscustomobject]$current; $current = @{} }
            continue
        }
        if ($line -like 'worktree *') { $current.path = ($line.Substring(9).Trim() -replace '/', '\') }
        elseif ($line -like 'HEAD *') { $current.head = $line.Substring(5).Trim() }
        elseif ($line -like 'branch refs/heads/*') { $current.branch = $line.Substring(18).Trim() }
        elseif ($line -like 'detached') { $current.branch = '(detached)' }
    }
    if ($current.Count -gt 0) { $result += [pscustomobject]$current }
    return $result
}

function Test-ProcessAlive([object]$ProcessId) {
    $id = 0
    if ($null -eq $ProcessId -or ![int]::TryParse([string]$ProcessId, [ref]$id) -or $id -le 0) { return $false }
    try { return $null -ne (Get-Process -Id $id -ErrorAction Stop) } catch { return $false }
}

function Test-ProtectedBranch([string]$BranchName) {
    if ($ProtectedBranches -contains $BranchName) { return 'protected branch' }
    foreach ($prefix in $ProtectedPrefixes) {
        if ($BranchName.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { return "protected prefix $prefix" }
    }
    return $null
}

function Get-OpenPrState([string]$BranchName, [string]$RepoSlug, [string]$GhPath) {
    if (!$RepoSlug -or !$GhPath) { return 'unknown' }
    try {
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $GhPath
        $psi.Arguments = 'pr list --repo "' + $RepoSlug + '" --head "' + $BranchName + '" --state open --json number'
        $psi.UseShellExecute = $false
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.CreateNoWindow = $true
        $process = [System.Diagnostics.Process]::Start($psi)
        if (!$process.WaitForExit(15000)) {
            try { $process.Kill() } catch { }
            return 'unknown'
        }
        $text = $process.StandardOutput.ReadToEnd().Trim()
        $null = $process.StandardError.ReadToEnd()
        if ($process.ExitCode -ne 0) { return 'unknown' }
        if ([string]::IsNullOrWhiteSpace($text)) { return 'unknown' }
        if ($text -match '^\[\s*\]$') { return 'none' }
        try { $parsed = $text | ConvertFrom-Json } catch { return 'unknown' }
        if ($null -ne $parsed -and @($parsed).Count -gt 0) { return 'open' }
        return 'unknown'
    } catch {
        return 'unknown'
    }
}

foreach ($pair in @(@($Repo, 'Repo'), @($WorktreeRoot, 'WorktreeRoot'), @($DataRoot, 'DataRoot'))) {
    if (!(Test-Path -LiteralPath $pair[0])) { throw "$($pair[1]) does not exist: $($pair[0])" }
    Assert-OnD ((Resolve-Path -LiteralPath $pair[0]).Path) $pair[1]
}
$repoRoot = (Resolve-Path -LiteralPath $Repo).Path.TrimEnd('\')
$wtRoot = (Resolve-Path -LiteralPath $WorktreeRoot).Path.TrimEnd('\')
$dataRoot = (Resolve-Path -LiteralPath $DataRoot).Path.TrimEnd('\')
$jobsRoot = Join-Path $dataRoot 'jobs'
Assert-OnD $jobsRoot 'JobsRoot'

$currentTop = @(& git -C (Get-Location).Path rev-parse --show-toplevel 2>$null)
$currentPath = ''
if ($LASTEXITCODE -eq 0 -and $currentTop.Count -gt 0) {
    $currentPath = (Resolve-Path -LiteralPath $currentTop[0].Trim()).Path.TrimEnd('\')
}

if (!$JobId) {
    $matches = @()
    foreach ($jobEntry in @(Get-ChildItem -LiteralPath $jobsRoot -Directory -ErrorAction SilentlyContinue)) {
        $manifestFile = Join-Path $jobEntry.FullName 'manifest.json'
        if (!(Test-Path -LiteralPath $manifestFile)) { continue }
        try { $candidate = [IO.File]::ReadAllText($manifestFile) | ConvertFrom-Json } catch { continue }
        if ($candidate.Status -eq 'active' -and $candidate.Worktree -ieq $currentPath) { $matches += $candidate }
    }
    if ($matches.Count -eq 0) { throw "No active job for $currentPath; pass -JobId." }
    if ($matches.Count -gt 1) { throw "Multiple active jobs for $currentPath; pass -JobId." }
    $JobId = $matches[0].JobId
}
if ($JobId -notmatch '^[A-Za-z0-9._-]+$') { throw "Invalid JobId: $JobId" }
$jobDir = Join-Path $jobsRoot $JobId
if (!(Test-Path -LiteralPath $jobDir)) { throw "Job directory not found: $jobDir" }
$jobDir = (Resolve-Path -LiteralPath $jobDir).Path.TrimEnd('\')
if (!$jobDir.StartsWith($jobsRoot + '\', [StringComparison]::OrdinalIgnoreCase)) { throw "Invalid job directory: $jobDir" }
$manifestPath = Join-Path $jobDir 'manifest.json'
if (!(Test-Path -LiteralPath $manifestPath)) { throw "Manifest not found: $manifestPath" }
$manifest = [IO.File]::ReadAllText($manifestPath) | ConvertFrom-Json

$worktree = [string]$manifest.Worktree
if (!(Test-Path -LiteralPath $worktree)) { throw "Manifest worktree missing: $worktree" }
$worktree = (Resolve-Path -LiteralPath $worktree).Path.TrimEnd('\')
Assert-OnD $worktree 'Worktree'
if ($worktree -ne $repoRoot -and !$worktree.StartsWith($wtRoot + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw "Manifest worktree outside allowed roots: $worktree"
}

$headSha = (@(& git -C $worktree rev-parse HEAD 2>$null) -join '').Trim()
$branch = (@(& git -C $worktree branch --show-current 2>$null) -join '').Trim()
$statusLines = @(& git -C $worktree status --porcelain)

$deleteList = @()
$keepList = @()
$unknownList = @()
$cleanupErrors = @()
$deletedBranches = @()
$deletedWorktrees = @()
$worktreeCleanup = @()
$skippedBranches = @()
$branchAudit = @()

# 1) Clean only this job's temp directory, and refuse if another process still owns it.
$expectedTemp = Join-Path $jobDir 'tmp'
$tempDir = [string]$manifest.TempDir
if ($tempDir -and (Test-Path -LiteralPath $tempDir)) {
    $resolvedTemp = (Resolve-Path -LiteralPath $tempDir).Path.TrimEnd('\')
    if ($resolvedTemp -ieq $expectedTemp) {
        $ownerId = $manifest.OwnerPid
        $ownerAlive = Test-ProcessAlive $ownerId
        $ownerIsSelf = ($null -ne $ownerId -and [string]$ownerId -eq [string]$PID)
        if ($ownerAlive -and !$ownerIsSelf) {
            $msg = "job temp kept (UNKNOWN): owner process $ownerId is still running"
            $unknownList += $msg
            $cleanupErrors += $msg
        } else {
            try {
                $files = @(Get-ChildItem -LiteralPath $resolvedTemp -Recurse -File -Force -ErrorAction SilentlyContinue)
                $bytes = ($files | Measure-Object -Property Length -Sum).Sum
                if ($null -eq $bytes) { $bytes = 0 }
                Remove-Item -LiteralPath $resolvedTemp -Recurse -Force -ErrorAction Stop
                $deleteList += "job temp: $resolvedTemp ($($files.Count) files, $bytes bytes)"
            } catch {
                $msg = "job temp cleanup failed: $resolvedTemp ($($_.Exception.Message))"
                $unknownList += $msg
                $cleanupErrors += $msg
            }
        }
    } else {
        $msg = "job temp path not deleted (unexpected path): $resolvedTemp"
        $unknownList += $msg
        $cleanupErrors += $msg
    }
} elseif ($tempDir) {
    $deleteList += "job temp already absent: $expectedTemp"
}

# Report other active jobs without touching their temp directories, and remember their worktrees.
$activeJobWorktrees = @()
foreach ($jobEntry in @(Get-ChildItem -LiteralPath $jobsRoot -Directory -ErrorAction SilentlyContinue)) {
    if ($jobEntry.Name -eq $JobId) { continue }
    $otherManifestPath = Join-Path $jobEntry.FullName 'manifest.json'
    if (!(Test-Path -LiteralPath $otherManifestPath)) { continue }
    try { $otherManifest = [IO.File]::ReadAllText($otherManifestPath) | ConvertFrom-Json } catch { continue }
    if ($otherManifest.Status -eq 'active') {
        $unknownList += "other active job not touched (UNKNOWN): $($otherManifest.JobId)"
        if ($otherManifest.Worktree) { $activeJobWorktrees += [string]$otherManifest.Worktree }
    }
}

# 2) Optionally clean rebuildable build outputs in the current worktree only.
if ($CleanBuildOutputs) {
    foreach ($relative in @('dist', 'coverage', 'test-results', 'playwright-report', 'src-tauri\target')) {
        $target = Join-Path $worktree $relative
        if (!(Test-Path -LiteralPath $target)) { continue }
        $item = Get-Item -LiteralPath $target -Force
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            $unknownList += "symlink build output not deleted: $target"
            continue
        }
        $resolved = (Resolve-Path -LiteralPath $target).Path.TrimEnd('\')
        if (!$resolved.StartsWith($worktree + '\', [StringComparison]::OrdinalIgnoreCase)) {
            $unknownList += "build output outside worktree not deleted: $resolved"
            continue
        }
        try {
            Remove-Item -LiteralPath $resolved -Recurse -Force -ErrorAction Stop
            $deleteList += "build output: $resolved"
        } catch {
            $msg = "build output cleanup failed: $resolved ($($_.Exception.Message))"
            $unknownList += $msg
            $cleanupErrors += $msg
        }
    }
}

# 3) Safely recycle historical worktrees. Never force remove, reset, or clean.
$remoteUrl = (@(& git -C $repoRoot remote get-url origin 2>$null) -join '').Trim()
$repoSlug = ''
if ($remoteUrl -match 'github\.com[:/](.+?)(?:\.git)?$') { $repoSlug = $Matches[1] }
$ghCommand = Get-Command gh -ErrorAction SilentlyContinue
$ghPath = if ($ghCommand) { $ghCommand.Source } else { '' }
$originMainOk = $false
try {
    & git -C $repoRoot rev-parse --verify origin/main *> $null
    $originMainOk = ($LASTEXITCODE -eq 0)
} catch { $originMainOk = $false }

foreach ($wt in @(Parse-Worktrees $repoRoot)) {
    $wtPath = [string]$wt.path
    $entry = [ordered]@{ Path = $wtPath; Branch = [string]$wt.branch; Head = [string]$wt.head; Status = 'keep'; Reason = '' }
    if (!$wtPath) { continue }
    if ($wtPath -ieq $worktree -or ($currentPath -and $wtPath -ieq $currentPath)) {
        $entry.Reason = 'current worktree'
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    if (!$wtPath.StartsWith($wtRoot + '\', [StringComparison]::OrdinalIgnoreCase)) {
        $entry.Reason = 'outside WorktreeRoot'
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    if (!$wt.branch -or $wt.branch -eq '(detached)') {
        $entry.Reason = 'detached or missing branch'
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    if ($activeJobWorktrees -contains $wtPath) {
        $entry.Status = 'unknown'; $entry.Reason = 'active job worktree'
        $unknownList += "worktree skipped (active job): $wtPath [$($wt.branch)]"
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    $protectedReason = Test-ProtectedBranch $wt.branch
    if ($protectedReason) {
        $entry.Reason = $protectedReason
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    if (!(Test-Path -LiteralPath $wtPath)) {
        $entry.Status = 'unknown'; $entry.Reason = 'worktree path missing'
        $unknownList += "worktree path missing: $wtPath"
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    $wtStatus = @(& git -C $wtPath status --porcelain 2>$null)
    if ($LASTEXITCODE -ne 0) {
        $entry.Status = 'unknown'; $entry.Reason = 'worktree status failed'
        $unknownList += "worktree status failed: $wtPath"
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    if ($wtStatus.Count -gt 0) {
        $entry.Reason = 'dirty worktree (tracked/untracked changes)'
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    if (!$originMainOk) {
        $entry.Status = 'unknown'; $entry.Reason = 'origin/main unavailable'
        $unknownList += "worktree skipped (origin/main unavailable): $wtPath [$($wt.branch)]"
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    & git -C $repoRoot merge-base --is-ancestor $wt.branch origin/main *> $null
    if ($LASTEXITCODE -ne 0) {
        $entry.Reason = 'branch not merged into origin/main'
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    $unique = @(& git -C $repoRoot rev-list "origin/main..$($wt.branch)" 2>$null)
    if ($unique.Count -gt 0) {
        $entry.Reason = 'unique commits not in origin/main'
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    $prState = Get-OpenPrState $wt.branch $repoSlug $ghPath
    if ($prState -eq 'unknown') {
        $entry.Status = 'unknown'; $entry.Reason = 'open PR state unknown'
        $unknownList += "worktree skipped (open PR state UNKNOWN): $wtPath [$($wt.branch)]"
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    if ($prState -eq 'open') {
        $entry.Reason = 'open PR'
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    $removeOutput = @(& git -C $repoRoot worktree remove $wtPath 2>&1)
    if ($LASTEXITCODE -ne 0 -or (Test-Path -LiteralPath $wtPath)) {
        $entry.Status = 'unknown'; $entry.Reason = "worktree remove failed: $($removeOutput -join ' ')"
        $unknownList += "worktree remove failed: $wtPath [$($wt.branch)]"
        $cleanupErrors += "worktree remove failed: $wtPath ($($removeOutput -join ' '))"
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    $deletedWorktrees += $wtPath
    $deleteList += "worktree: $wtPath [$($wt.branch)]"
    $branchDeleteOutput = @(& git -C $repoRoot branch -d $wt.branch 2>&1)
    if ($LASTEXITCODE -eq 0) {
        $entry.Status = 'deleted'; $entry.Reason = 'clean, merged into origin/main, no open PR'
        $deletedBranches += $wt.branch
        $deleteList += "branch: $($wt.branch)"
    } else {
        $entry.Status = 'unknown'; $entry.Reason = "worktree removed; branch -d refused: $($branchDeleteOutput -join ' ')"
        $unknownList += "worktree removed but branch not deleted: $($wt.branch)"
        $cleanupErrors += "branch -d refused after worktree remove: $($wt.branch)"
    }
    $worktreeCleanup += [pscustomobject]$entry
}

# 4) Audit all remaining local branches and safely delete merged, non-protected branches without open PRs.
$mergedBranches = @()
if ($originMainOk) {
    $mergedBranches = @(& git -C $repoRoot branch --merged origin/main --format='%(refname:short)' 2>$null)
    if ($LASTEXITCODE -ne 0) { throw 'Cannot list merged branches' }
}
$mergedSet = @{}
foreach ($mergedName in $mergedBranches) { if ($mergedName) { $mergedSet[$mergedName.Trim()] = $true } }
$allLocalBranches = @(& git -C $repoRoot for-each-ref refs/heads --format='%(refname:short)' 2>$null)
if ($LASTEXITCODE -ne 0) { throw 'Cannot list local branches' }
$checkedOutNow = @((Parse-Worktrees $repoRoot) | ForEach-Object { $_.branch } | Where-Object { $_ })

foreach ($rawBranch in $allLocalBranches) {
    $candidateBranch = $rawBranch.Trim()
    if (!$candidateBranch) { continue }
    $branchHead = (@(& git -C $repoRoot rev-parse --verify $candidateBranch 2>$null) -join '').Trim()
    $audit = [ordered]@{
        Branch = $candidateBranch
        Head = $branchHead
        MergedIntoOriginMain = [bool]$mergedSet.ContainsKey($candidateBranch)
        Status = 'keep'
        Reason = ''
    }
    if ($candidateBranch -eq 'main') {
        $audit.Reason = 'main branch'
        $branchAudit += [pscustomobject]$audit
        continue
    }
    $protectedReason = Test-ProtectedBranch $candidateBranch
    if ($protectedReason) {
        $audit.Reason = $protectedReason
        $branchAudit += [pscustomobject]$audit
        continue
    }
    if (!$originMainOk) {
        $audit.Status = 'unknown'; $audit.Reason = 'origin/main unavailable'
        $unknownList += "branch skipped (origin/main unavailable): $candidateBranch"
        $branchAudit += [pscustomobject]$audit
        continue
    }
    if (!$mergedSet.ContainsKey($candidateBranch)) {
        $audit.Reason = 'not merged into origin/main'
        $branchAudit += [pscustomobject]$audit
        continue
    }
    if ($checkedOutNow -contains $candidateBranch) {
        $audit.Reason = 'checked out in worktree'
        $skippedBranches += "checked out in worktree: $candidateBranch"
        $branchAudit += [pscustomobject]$audit
        continue
    }
    $unique = @(& git -C $repoRoot rev-list "origin/main..$candidateBranch" 2>$null)
    if ($unique.Count -gt 0) {
        $audit.Reason = 'unique commits not in origin/main'
        $skippedBranches += "unique commits not in origin/main: $candidateBranch"
        $branchAudit += [pscustomobject]$audit
        continue
    }
    $prState = Get-OpenPrState $candidateBranch $repoSlug $ghPath
    if ($prState -eq 'unknown') {
        $audit.Status = 'unknown'; $audit.Reason = 'open PR state unknown'
        $skippedBranches += "open PR state unknown: $candidateBranch"
        $unknownList += "branch skipped (open PR state UNKNOWN): $candidateBranch"
        $branchAudit += [pscustomobject]$audit
        continue
    }
    if ($prState -eq 'open') {
        $audit.Reason = 'open PR'
        $skippedBranches += "open PR: $candidateBranch"
        $branchAudit += [pscustomobject]$audit
        continue
    }
    $deleteOutput = @(& git -C $repoRoot branch -d $candidateBranch 2>&1)
    if ($LASTEXITCODE -eq 0) {
        $audit.Status = 'deleted'; $audit.Reason = 'merged into origin/main, no open PR, no worktree checkout'
        $deletedBranches += $candidateBranch
        $deleteList += "branch: $candidateBranch"
    } else {
        $audit.Status = 'unknown'; $audit.Reason = 'git branch -d refused'
        $skippedBranches += "git branch -d refused: $candidateBranch"
        $unknownList += "branch not deleted: $candidateBranch ($($deleteOutput -join ' '))"
        $cleanupErrors += "git branch -d refused: $candidateBranch"
    }
    $branchAudit += [pscustomobject]$audit
}

# 5) Audit state after cleanup and build KEEP/UNKNOWN lists.
$worktreesAfter = @()
foreach ($wt in @(Parse-Worktrees $repoRoot)) {
    $exists = Test-Path -LiteralPath $wt.path
    $dirty = $null
    if ($exists) { $dirty = @(& git -C $wt.path status --porcelain 2>$null).Count }
    $worktreesAfter += [pscustomobject]@{
        path = $wt.path; branch = $wt.branch; head = $wt.head; exists = $exists; changedEntries = $dirty
    }
    if ($exists) { $keepList += "worktree: $($wt.path) [$($wt.branch)]" } else { $unknownList += "worktree path missing: $($wt.path)" }
}
foreach ($protected in $ProtectedBranches) { $keepList += "protected branch: $protected" }
foreach ($prefix in $ProtectedPrefixes) { $keepList += "protected branch prefix: $prefix" }
$mainStatus = @(& git -C $repoRoot status --porcelain)
$keepList += "main worktree: $repoRoot (untracked/changed entries: $($mainStatus.Count))"
foreach ($protectedPath in @(
    'C:\Users\Jerry\AppData\Local\com.just2512.fundbollledger\EBWebView',
    'C:\Users\Jerry\.claude',
    'C:\Users\Jerry\.claude.json',
    'D:\fund-boll-ledger-data\claude',
    'D:\fund-boll-ledger-data\recovery',
    'D:\fund-boll-ledger\artifacts'
)) {
    if (Test-Path -LiteralPath $protectedPath) { $keepList += "protected data: $protectedPath" }
}
$legacyTemp = Join-Path $dataRoot 'tmp'
if (Test-Path -LiteralPath $legacyTemp) { $unknownList += "legacy shared temp remains untouched: $legacyTemp" }
foreach ($skip in $skippedBranches) { $unknownList += "branch skip: $skip" }

$resultValue = $Result
if (!$resultValue) {
    if ($manifest.PSObject.Properties['ClaudeExitCode'] -and $null -ne $manifest.ClaudeExitCode) {
        $resultValue = "ClaudeExitCode=$($manifest.ClaudeExitCode)"
    } elseif ($null -ne $manifest.CommandExitCode) {
        $resultValue = "CommandExitCode=$($manifest.CommandExitCode)"
    } else {
        $resultValue = 'no-command'
    }
}
$statusValue = if ($cleanupErrors.Count -gt 0) { 'cleanup_failed' } else { 'finished' }

$manifest | Add-Member -NotePropertyName Status -NotePropertyValue $statusValue -Force
$manifest | Add-Member -NotePropertyName EndedAt -NotePropertyValue (Get-Date).ToString('o') -Force
$manifest | Add-Member -NotePropertyName HeadShaAtEnd -NotePropertyValue $headSha -Force
$manifest | Add-Member -NotePropertyName BranchAtEnd -NotePropertyValue $branch -Force
$manifest | Add-Member -NotePropertyName ChangedFilesAtEnd -NotePropertyValue @($statusLines) -Force
$manifest | Add-Member -NotePropertyName Result -NotePropertyValue $resultValue -Force
$manifest | Add-Member -NotePropertyName Cleanup -NotePropertyValue ([ordered]@{
    JobTemp = $expectedTemp
    CleanBuildOutputs = [bool]$CleanBuildOutputs
    Errors = @($cleanupErrors)
}) -Force
$manifest | Add-Member -NotePropertyName BranchCleanup -NotePropertyValue ([ordered]@{
    Deleted = @($deletedBranches)
    Skipped = @($skippedBranches)
    Protected = @($ProtectedBranches)
    ProtectedPrefixes = @($ProtectedPrefixes)
    AllLocalBranches = @($branchAudit)
}) -Force
$manifest | Add-Member -NotePropertyName WorktreeCleanup -NotePropertyValue ([ordered]@{
    Deleted = @($deletedWorktrees)
    AllCandidates = @($worktreeCleanup)
}) -Force
$manifest | Add-Member -NotePropertyName WorktreesAfter -NotePropertyValue @($worktreesAfter) -Force
$manifest | Add-Member -NotePropertyName Lists -NotePropertyValue ([ordered]@{
    KEEP = @($keepList)
    DELETE = @($deleteList)
    UNKNOWN = @($unknownList)
}) -Force
Write-JsonFile $manifestPath $manifest

if ($cleanupErrors.Count -gt 0) {
    Write-Host "JOB_CLEANUP_FAILED $JobId"
} else {
    Write-Host "JOB_FINISHED $JobId"
}
Write-Host "Worktree: $worktree"
Write-Host "Branch: $branch @ $headSha"
Write-Host "Changed entries: $($statusLines.Count)"
Write-Host "Worktree cleanup audit:"
if ($worktreeCleanup.Count -eq 0) { Write-Host '  (none)' } else { $worktreeCleanup | ForEach-Object { Write-Host "  $($_.Path) [$($_.Branch)]: $($_.Status) - $($_.Reason)" } }
Write-Host "Local branch audit:"
if ($branchAudit.Count -eq 0) { Write-Host '  (none)' } else { $branchAudit | ForEach-Object { Write-Host "  $($_.Branch): $($_.Status) - $($_.Reason)" } }
Write-Host "KEEP:"
if ($keepList.Count -eq 0) { Write-Host '  (none)' } else { $keepList | ForEach-Object { Write-Host "  $_" } }
Write-Host "DELETE:"
if ($deleteList.Count -eq 0) { Write-Host '  (none)' } else { $deleteList | ForEach-Object { Write-Host "  $_" } }
Write-Host "UNKNOWN:"
if ($unknownList.Count -eq 0) { Write-Host '  (none)' } else { $unknownList | ForEach-Object { Write-Host "  $_" } }

if ($cleanupErrors.Count -gt 0) {
    throw "Cleanup failed for job ${JobId}: $($cleanupErrors -join '; ')"
}
