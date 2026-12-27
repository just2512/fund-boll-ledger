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
    if ([IO.Path]::GetPathRoot($Path) -ne 'D:\') {
        throw "$Label must be on D: $Path"
    }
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

# 1) Clean only this job's temp directory.
$expectedTemp = Join-Path $jobDir 'tmp'
$tempDir = [string]$manifest.TempDir
if ($tempDir -and (Test-Path -LiteralPath $tempDir)) {
    $resolvedTemp = (Resolve-Path -LiteralPath $tempDir).Path.TrimEnd('\')
    if ($resolvedTemp -ieq $expectedTemp) {
        $files = @(Get-ChildItem -LiteralPath $resolvedTemp -Recurse -File -Force -ErrorAction SilentlyContinue)
        $bytes = ($files | Measure-Object -Property Length -Sum).Sum
        if ($null -eq $bytes) { $bytes = 0 }
        Remove-Item -LiteralPath $resolvedTemp -Recurse -Force
        $deleteList += "job temp: $resolvedTemp ($($files.Count) files, $bytes bytes)"
    } else {
        $unknownList += "job temp path not deleted (unexpected path): $resolvedTemp"
    }
} elseif ($tempDir) {
    $deleteList += "job temp already absent: $expectedTemp"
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
        Remove-Item -LiteralPath $resolved -Recurse -Force
        $deleteList += "build output: $resolved"
    }
}

# 3) Audit all local branches and safely delete only merged, clean, non-protected branches without open PRs.
$worktreesBefore = @(Parse-Worktrees $repoRoot)
$checkedOutBranches = @($worktreesBefore | ForEach-Object { $_.branch } | Where-Object { $_ -and $_ -ne '(detached)' })
$mergedBranches = @(& git -C $repoRoot branch --merged main --format='%(refname:short)' 2>$null)
if ($LASTEXITCODE -ne 0) { throw "Cannot list merged branches" }
$mergedSet = @{}
foreach ($mergedName in $mergedBranches) { if ($mergedName) { $mergedSet[$mergedName.Trim()] = $true } }
$allLocalBranches = @(& git -C $repoRoot for-each-ref refs/heads --format='%(refname:short)' 2>$null)
if ($LASTEXITCODE -ne 0) { throw "Cannot list local branches" }

$remoteUrl = (@(& git -C $repoRoot remote get-url origin 2>$null) -join '').Trim()
$repoSlug = ''
if ($remoteUrl -match 'github\.com[:/](.+?)(?:\.git)?$') { $repoSlug = $Matches[1] }
$ghAvailable = $null -ne (Get-Command gh -ErrorAction SilentlyContinue)

$deletedBranches = @()
$skippedBranches = @()
$branchAudit = @()
foreach ($rawBranch in $allLocalBranches) {
    $candidateBranch = $rawBranch.Trim()
    if (!$candidateBranch) { continue }
    $branchHead = (@(& git -C $repoRoot rev-parse --verify $candidateBranch 2>$null) -join '').Trim()
    $audit = [ordered]@{
        Branch = $candidateBranch
        Head = $branchHead
        MergedIntomain = [bool]$mergedSet.ContainsKey($candidateBranch)
        Status = 'keep'
        Reason = ''
    }
    if ($candidateBranch -eq 'main') {
        $audit.Reason = 'main branch'
        $branchAudit += [pscustomobject]$audit
        continue
    }
    $protectedReason = ''
    if ($ProtectedBranches -contains $candidateBranch) {
        $protectedReason = 'protected branch'
    } else {
        foreach ($prefix in $ProtectedPrefixes) {
            if ($candidateBranch.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
                $protectedReason = "protected prefix $prefix"
                break
            }
        }
    }
    if ($protectedReason) {
        $audit.Status = 'keep'
        $audit.Reason = $protectedReason
        $branchAudit += [pscustomobject]$audit
        continue
    }
    if (!$mergedSet.ContainsKey($candidateBranch)) {
        $audit.Status = 'keep'
        $audit.Reason = 'not merged into main'
        $branchAudit += [pscustomobject]$audit
        continue
    }
    if ($checkedOutBranches -contains $candidateBranch) {
        $audit.Status = 'keep'
        $audit.Reason = 'checked out in worktree'
        $skippedBranches += "checked out in worktree: $candidateBranch"
        $branchAudit += [pscustomobject]$audit
        continue
    }
    $unique = @(& git -C $repoRoot rev-list main..$candidateBranch 2>$null)
    if ($unique.Count -gt 0) {
        $audit.Status = 'keep'
        $audit.Reason = 'unique commits not in main'
        $skippedBranches += "unique commits not in main: $candidateBranch"
        $branchAudit += [pscustomobject]$audit
        continue
    }
    if (!$ghAvailable -or !$repoSlug) {
        $audit.Status = 'unknown'
        $audit.Reason = 'open PR lookup unavailable'
        $skippedBranches += "cannot verify open PR status: $candidateBranch"
        $unknownList += "branch skipped (no open PR check): $candidateBranch"
        $branchAudit += [pscustomobject]$audit
        continue
    }
    $prText = (@(& gh pr list --repo $repoSlug --head $candidateBranch --state open --json number 2>$null) -join "`n").Trim()
    $prExit = $LASTEXITCODE
    if ($prExit -ne 0 -or [string]::IsNullOrWhiteSpace($prText)) {
        $audit.Status = 'unknown'
        $audit.Reason = 'open PR lookup failed'
        $skippedBranches += "open PR lookup failed: $candidateBranch"
        $unknownList += "branch skipped (open PR lookup failed): $candidateBranch"
        $branchAudit += [pscustomobject]$audit
        continue
    }
    $prVerified = $false
    $hasOpenPr = $false
    if ($prText -eq '[]') {
        $prVerified = $true
    } else {
        try {
            $parsedPrs = $prText | ConvertFrom-Json
            if ($null -ne $parsedPrs -and @($parsedPrs).Count -gt 0) { $hasOpenPr = $true }
            $prVerified = $true
        } catch {
            $prVerified = $false
        }
    }
    if (!$prVerified) {
        $audit.Status = 'unknown'
        $audit.Reason = 'open PR lookup JSON invalid'
        $skippedBranches += "open PR lookup invalid: $candidateBranch"
        $unknownList += "branch skipped (open PR lookup invalid): $candidateBranch"
        $branchAudit += [pscustomobject]$audit
        continue
    }
    if ($hasOpenPr) {
        $audit.Status = 'keep'
        $audit.Reason = 'open PR'
        $skippedBranches += "open PR: $candidateBranch"
        $branchAudit += [pscustomobject]$audit
        continue
    }
    $deleteOutput = @(& git -C $repoRoot branch -d $candidateBranch 2>&1)
    if ($LASTEXITCODE -eq 0) {
        $audit.Status = 'deleted'
        $audit.Reason = 'merged into main, no open PR, no worktree checkout'
        $deletedBranches += $candidateBranch
        $deleteList += "branch: $candidateBranch"
    } else {
        $audit.Status = 'unknown'
        $audit.Reason = 'git branch -d refused'
        $skippedBranches += "git branch -d refused: $candidateBranch"
        $unknownList += "branch not deleted: $candidateBranch ($($deleteOutput -join ' '))"
    }
    $branchAudit += [pscustomobject]$audit
}

# 4) Audit state after cleanup and build KEEP/UNKNOWN lists.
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
    if ($null -ne $manifest.CommandExitCode) { $resultValue = "CommandExitCode=$($manifest.CommandExitCode)" } else { $resultValue = 'no-command' }
}

$manifest | Add-Member -NotePropertyName Status -NotePropertyValue 'finished' -Force
$manifest | Add-Member -NotePropertyName EndedAt -NotePropertyValue (Get-Date).ToString('o') -Force
$manifest | Add-Member -NotePropertyName HeadShaAtEnd -NotePropertyValue $headSha -Force
$manifest | Add-Member -NotePropertyName BranchAtEnd -NotePropertyValue $branch -Force
$manifest | Add-Member -NotePropertyName ChangedFilesAtEnd -NotePropertyValue @($statusLines) -Force
$manifest | Add-Member -NotePropertyName Result -NotePropertyValue $resultValue -Force
$manifest | Add-Member -NotePropertyName Cleanup -NotePropertyValue ([ordered]@{
    JobTemp = $expectedTemp
    CleanBuildOutputs = [bool]$CleanBuildOutputs
}) -Force
$manifest | Add-Member -NotePropertyName BranchCleanup -NotePropertyValue ([ordered]@{
    Deleted = @($deletedBranches)
    Skipped = @($skippedBranches)
    Protected = @($ProtectedBranches)
    ProtectedPrefixes = @($ProtectedPrefixes)
    AllLocalBranches = @($branchAudit)
}) -Force
$manifest | Add-Member -NotePropertyName WorktreesAfter -NotePropertyValue @($worktreesAfter) -Force
$manifest | Add-Member -NotePropertyName Lists -NotePropertyValue ([ordered]@{
    KEEP = @($keepList)
    DELETE = @($deleteList)
    UNKNOWN = @($unknownList)
}) -Force
Write-JsonFile $manifestPath $manifest

Write-Host "JOB_FINISHED $JobId"
Write-Host "Worktree: $worktree"
Write-Host "Branch: $branch @ $headSha"
Write-Host "Changed entries: $($statusLines.Count)"
Write-Host "Local branch audit:"
if ($branchAudit.Count -eq 0) { Write-Host '  (none)' } else { $branchAudit | ForEach-Object { Write-Host "  $($_.Branch): $($_.Status) - $($_.Reason)" } }
Write-Host "KEEP:"
if ($keepList.Count -eq 0) { Write-Host '  (none)' } else { $keepList | ForEach-Object { Write-Host "  $_" } }
Write-Host "DELETE:"
if ($deleteList.Count -eq 0) { Write-Host '  (none)' } else { $deleteList | ForEach-Object { Write-Host "  $_" } }
Write-Host "UNKNOWN:"
if ($unknownList.Count -eq 0) { Write-Host '  (none)' } else { $unknownList | ForEach-Object { Write-Host "  $_" } }
