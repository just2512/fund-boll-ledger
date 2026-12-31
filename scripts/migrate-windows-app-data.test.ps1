Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$scriptPath = Join-Path $PSScriptRoot 'migrate-windows-app-data.ps1'
if (-not (Test-Path -LiteralPath $scriptPath -PathType Leaf)) {
    throw "迁移脚本不存在：$scriptPath"
}

$tempBase = 'D:\fund-boll-ledger-data\tmp\batch29'
$tempRoot = Join-Path $tempBase ('migrate-test-' + [guid]::NewGuid().ToString('N'))
if (-not (Test-Path -LiteralPath 'D:\fund-boll-ledger-data\tmp' -PathType Container)) {
    [void][System.IO.Directory]::CreateDirectory('D:\fund-boll-ledger-data\tmp')
}
[void][System.IO.Directory]::CreateDirectory($tempRoot)

$script:NoProcess = 'batch29-nonexistent-process-xyz'
$script:Passed = 0
$script:Failed = 0

function Write-CaseLog {
    param([string]$Message)
    Write-Host "[migrate-test] $Message"
}

function Assert-True {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) {
        throw "断言失败：$Message"
    }
}

function Assert-Equal {
    param($Expected, $Actual, [string]$Message)
    if ($Expected -ne $Actual) {
        throw "断言失败：$Message（期望=$Expected，实际=$Actual）"
    }
}

function Invoke-TestCase {
    param(
        [Parameter(Mandatory = $true)][string]$Name,
        [Parameter(Mandatory = $true)][scriptblock]$Body
    )
    try {
        & $Body
        $script:Passed++
        Write-CaseLog "PASS: $Name"
    } catch {
        $script:Failed++
        Write-CaseLog "FAIL: $Name — $($_.Exception.Message)"
    }
}

function Invoke-MigrationScript {
    param([Parameter(Mandatory = $true)][string[]]$ScriptArguments)
    $display = $ScriptArguments -join ' '
    Write-CaseLog "  run: migrate-windows-app-data.ps1 $display"
    $previousErrorAction = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $scriptPath @ScriptArguments 2>&1 | Out-String
        $exitCode = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previousErrorAction
    }
    return [pscustomobject]@{
        ExitCode = $exitCode
        Output = $output
    }
}

function New-FixtureFiles {
    param(
        [Parameter(Mandatory = $true)][string]$Root,
        [int]$Seed = 1
    )
    $indexedDb = Join-Path $Root 'EBWebView\Default\IndexedDB\http_tauri.localhost_0.indexeddb.leveldb'
    [void][System.IO.Directory]::CreateDirectory($indexedDb)
    [System.IO.File]::WriteAllText((Join-Path $Root 'Local State'), "local-state-$Seed")
    [System.IO.File]::WriteAllText((Join-Path $Root 'top.txt'), "top-$Seed")
    [System.IO.File]::WriteAllText((Join-Path $indexedDb 'MANIFEST-000001'), "manifest-$Seed")
    [System.IO.File]::WriteAllBytes((Join-Path $indexedDb '000003.log'), [byte[]](0..255))
}

function Get-FileSha256Hex {
    param([Parameter(Mandatory = $true)][string]$Path)
    $sha256 = [System.Security.Cryptography.SHA256]::Create()
    try {
        $stream = [System.IO.File]::OpenRead($Path)
        try {
            $hashBytes = $sha256.ComputeHash($stream)
        } finally {
            $stream.Dispose()
        }
    } finally {
        $sha256.Dispose()
    }
    return ([System.BitConverter]::ToString($hashBytes) -replace '-', '').ToLowerInvariant()
}

function Get-TreeSnapshot {
    param([Parameter(Mandatory = $true)][string]$Root)
    $full = (Resolve-Path -LiteralPath $Root).Path
    if ($full.Length -gt 3) {
        $full = $full.TrimEnd('\')
    }
    $lines = New-Object System.Collections.ArrayList
    $items = @(Get-ChildItem -LiteralPath $full -Recurse -File -Force -ErrorAction Stop | Sort-Object -Property FullName)
    foreach ($item in $items) {
        $relative = $item.FullName.Substring($full.Length).TrimStart('\')
        $hash = Get-FileSha256Hex -Path $item.FullName
        [void]$lines.Add("$relative|$($item.Length)|$hash")
    }
    return ($lines.ToArray() -join "`n")
}

function Get-StagingDirs {
    param([Parameter(Mandatory = $true)][string]$Target)
    $parent = Split-Path -Parent $Target
    if ([string]::IsNullOrEmpty($parent) -or -not (Test-Path -LiteralPath $parent -PathType Container)) {
        return @()
    }
    $leaf = Split-Path -Leaf $Target
    return @(Get-ChildItem -LiteralPath $parent -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -like ($leaf + '.migrating-*') })
}

function New-MigratedPair {
    param([Parameter(Mandatory = $true)][string]$CaseName)
    $caseDir = Join-Path $tempRoot $CaseName
    $source = Join-Path $caseDir 'source'
    $target = Join-Path $caseDir 'target'
    $manifest = Join-Path $caseDir 'migration-manifest.json'
    New-FixtureFiles -Root $source -Seed 7
    $result = Invoke-MigrationScript -ScriptArguments @(
        '-Action', 'Migrate',
        '-SourcePath', $source,
        '-TargetPath', $target,
        '-ManifestPath', $manifest,
        '-ProcessNames', $script:NoProcess
    )
    Assert-Equal 0 $result.ExitCode "夹具 Migrate 失败：$($result.Output)"
    return [pscustomobject]@{
        CaseDir = $caseDir
        Source = $source
        Target = $target
        Manifest = $manifest
    }
}

try {
    Invoke-TestCase -Name 'Inspect 输出文件数/字节/逐文件 SHA-256 清单且不写源' -Body {
        $caseDir = Join-Path $tempRoot 'inspect'
        $source = Join-Path $caseDir 'source'
        $target = Join-Path $caseDir 'target-not-created'
        $manifest = Join-Path $caseDir 'should-not-be-written.json'
        New-FixtureFiles -Root $source -Seed 3
        $before = Get-TreeSnapshot -Root $source

        $result = Invoke-MigrationScript -ScriptArguments @(
            '-Action', 'Inspect',
            '-SourcePath', $source,
            '-TargetPath', $target,
            '-ManifestPath', $manifest,
            '-ProcessNames', $script:NoProcess
        )
        Assert-Equal 0 $result.ExitCode "Inspect 应成功：$($result.Output)"
        $inspect = $result.Output.Trim() | ConvertFrom-Json
        Assert-Equal 'Inspect' $inspect.action 'action'
        Assert-True ([bool]$inspect.source.exists) 'source.exists 应为 true'
        Assert-Equal 4 ([int]$inspect.source.fileCount) 'source.fileCount'
        Assert-Equal 4 (@($inspect.source.files).Count) 'source.files 数量'

        $expectedHashes = @{}
        $expectedBytes = [int64]0
        $sourceFull = (Resolve-Path -LiteralPath $source).Path.TrimEnd('\')
        $files = @(Get-ChildItem -LiteralPath $sourceFull -Recurse -File -Force | Sort-Object -Property FullName)
        foreach ($file in $files) {
            $relative = $file.FullName.Substring($sourceFull.Length).TrimStart('\')
            $expectedHashes[$relative] = Get-FileSha256Hex -Path $file.FullName
            $expectedBytes += [int64]$file.Length
        }
        Assert-Equal $expectedBytes ([int64]$inspect.source.totalBytes) 'source.totalBytes'
        foreach ($entry in @($inspect.source.files)) {
            Assert-True ($expectedHashes.ContainsKey([string]$entry.relativePath)) "未知文件 $($entry.relativePath)"
            Assert-Equal $expectedHashes[[string]$entry.relativePath] ([string]$entry.sha256) "SHA-256 $($entry.relativePath)"
        }
        Assert-True (-not [bool]$inspect.target.exists) '不存在的目标应报告 exists=false'
        Assert-Equal 0 ([int]$inspect.target.fileCount) 'target.fileCount'
        Assert-True (-not (Test-Path -LiteralPath $manifest)) 'Inspect 不应写迁移清单'
        Assert-Equal $before (Get-TreeSnapshot -Root $source) 'Inspect 不应修改源'
    }

    Invoke-TestCase -Name 'Migrate 首次复制、逐文件校验并生成清单' -Body {
        $caseDir = Join-Path $tempRoot 'migrate-first'
        $source = Join-Path $caseDir 'source'
        $target = Join-Path $caseDir 'target'
        $manifest = Join-Path $caseDir 'migration-manifest.json'
        New-FixtureFiles -Root $source -Seed 11
        $sourceBefore = Get-TreeSnapshot -Root $source

        $result = Invoke-MigrationScript -ScriptArguments @(
            '-Action', 'Migrate',
            '-SourcePath', $source,
            '-TargetPath', $target,
            '-ManifestPath', $manifest,
            '-ProcessNames', $script:NoProcess
        )
        Assert-Equal 0 $result.ExitCode "Migrate 应成功：$($result.Output)"
        Assert-True (Test-Path -LiteralPath $target -PathType Container) '目标目录应存在'
        Assert-Equal $sourceBefore (Get-TreeSnapshot -Root $target) '目标内容应与源一致'
        Assert-Equal $sourceBefore (Get-TreeSnapshot -Root $source) '迁移不得修改源'
        Assert-Equal 0 (@(Get-StagingDirs -Target $target)).Count '不应残留暂存目录'
        Assert-True (Test-Path -LiteralPath $manifest -PathType Leaf) '迁移清单应生成'

        $saved = Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json
        Assert-Equal 4 ([int]$saved.source.fileCount) '清单 source.fileCount'
        Assert-Equal 4 ([int]$saved.target.fileCount) '清单 target.fileCount'
        Assert-Equal ([int64]$saved.source.totalBytes) ([int64]$saved.target.totalBytes) '清单源/目标总字节'
        Assert-Equal 4 (@($saved.source.files).Count) '清单 source.files 数量'
        Assert-Equal 4 (@($saved.target.files).Count) '清单 target.files 数量'
        foreach ($entry in @($saved.target.files)) {
            Assert-Equal 64 ([string]$entry.sha256).Length "SHA-256 长度 $($entry.relativePath)"
        }
    }

    Invoke-TestCase -Name 'Migrate 目标一致时幂等重复执行' -Body {
        $pair = New-MigratedPair -CaseName 'migrate-idempotent'
        $beforeSource = Get-TreeSnapshot -Root $pair.Source
        $beforeTarget = Get-TreeSnapshot -Root $pair.Target
        $manifestBefore = Get-Content -LiteralPath $pair.Manifest -Raw

        $result = Invoke-MigrationScript -ScriptArguments @(
            '-Action', 'Migrate',
            '-SourcePath', $pair.Source,
            '-TargetPath', $pair.Target,
            '-ManifestPath', $pair.Manifest,
            '-ProcessNames', $script:NoProcess
        )
        Assert-Equal 0 $result.ExitCode "幂等 Migrate 应成功：$($result.Output)"
        Assert-Equal $beforeSource (Get-TreeSnapshot -Root $pair.Source) '重复迁移不得修改源'
        Assert-Equal $beforeTarget (Get-TreeSnapshot -Root $pair.Target) '重复迁移不得修改目标'
        Assert-Equal 0 (@(Get-StagingDirs -Target $pair.Target)).Count '不应残留暂存目录'
        Assert-True ((Get-Content -LiteralPath $pair.Manifest -Raw).Length -gt 0) '清单应保留'
        Assert-True ($manifestBefore.Length -gt 0) '原清单应非空'
    }

    Invoke-TestCase -Name 'Migrate 目标冲突时拒绝且不修改目标与源' -Body {
        $caseDir = Join-Path $tempRoot 'migrate-conflict'
        $source = Join-Path $caseDir 'source'
        $target = Join-Path $caseDir 'target'
        $manifest = Join-Path $caseDir 'migration-manifest.json'
        New-FixtureFiles -Root $source -Seed 5
        New-FixtureFiles -Root $target -Seed 99
        $sourceBefore = Get-TreeSnapshot -Root $source
        $targetBefore = Get-TreeSnapshot -Root $target

        $result = Invoke-MigrationScript -ScriptArguments @(
            '-Action', 'Migrate',
            '-SourcePath', $source,
            '-TargetPath', $target,
            '-ManifestPath', $manifest,
            '-ProcessNames', $script:NoProcess
        )
        Assert-True ($result.ExitCode -ne 0) '冲突目标必须非零退出'
        Assert-Equal $targetBefore (Get-TreeSnapshot -Root $target) '冲突时目标不得被修改'
        Assert-Equal $sourceBefore (Get-TreeSnapshot -Root $source) '冲突时源不得被修改'
        Assert-True (-not (Test-Path -LiteralPath $manifest)) '冲突失败时不得写清单'
        Assert-Equal 0 (@(Get-StagingDirs -Target $target)).Count '冲突时不应建暂存目录'
    }

    Invoke-TestCase -Name 'Migrate 源缺失时拒绝' -Body {
        $caseDir = Join-Path $tempRoot 'migrate-missing-source'
        $source = Join-Path $caseDir 'missing-source'
        $target = Join-Path $caseDir 'target'
        $manifest = Join-Path $caseDir 'migration-manifest.json'

        $result = Invoke-MigrationScript -ScriptArguments @(
            '-Action', 'Migrate',
            '-SourcePath', $source,
            '-TargetPath', $target,
            '-ManifestPath', $manifest,
            '-ProcessNames', $script:NoProcess
        )
        Assert-True ($result.ExitCode -ne 0) '源缺失必须非零退出'
        Assert-True (-not (Test-Path -LiteralPath $target)) '源缺失不得创建目标'
    }

    Invoke-TestCase -Name 'Migrate 拒绝源/目标互相嵌套' -Body {
        $caseDir = Join-Path $tempRoot 'migrate-nested'
        $source = Join-Path $caseDir 'source'
        New-FixtureFiles -Root $source -Seed 13
        $sourceBefore = Get-TreeSnapshot -Root $source

        $nestedTarget = Join-Path $source 'nested-target'
        $result1 = Invoke-MigrationScript -ScriptArguments @(
            '-Action', 'Migrate',
            '-SourcePath', $source,
            '-TargetPath', $nestedTarget,
            '-ManifestPath', (Join-Path $caseDir 'manifest-1.json'),
            '-ProcessNames', $script:NoProcess
        )
        Assert-True ($result1.ExitCode -ne 0) '目标嵌套在源内必须非零退出'
        Assert-True (-not (Test-Path -LiteralPath $nestedTarget)) '嵌套目标不得创建'
        Assert-Equal $sourceBefore (Get-TreeSnapshot -Root $source) '嵌套拒绝不得修改源'

        $outer = Join-Path $caseDir 'outer-target'
        $innerSource = Join-Path $outer 'inner-source'
        New-FixtureFiles -Root $innerSource -Seed 17
        $outerBefore = Get-TreeSnapshot -Root $outer
        $result2 = Invoke-MigrationScript -ScriptArguments @(
            '-Action', 'Migrate',
            '-SourcePath', $innerSource,
            '-TargetPath', $outer,
            '-ManifestPath', (Join-Path $caseDir 'manifest-2.json'),
            '-ProcessNames', $script:NoProcess
        )
        Assert-True ($result2.ExitCode -ne 0) '源嵌套在目标内必须非零退出'
        Assert-Equal $outerBefore (Get-TreeSnapshot -Root $outer) '嵌套拒绝不得修改目标'
    }

    Invoke-TestCase -Name 'Migrate 复制失败时非零退出、无暂存/目标残留且源不变' -Body {
        $caseDir = Join-Path $tempRoot 'migrate-locked'
        $source = Join-Path $caseDir 'source'
        $target = Join-Path $caseDir 'target'
        $manifest = Join-Path $caseDir 'migration-manifest.json'
        New-FixtureFiles -Root $source -Seed 19
        $sourceBefore = Get-TreeSnapshot -Root $source
        $lockedFile = Join-Path $source 'top.txt'
        $lockStream = $null
        try {
            $lockStream = [System.IO.File]::Open($lockedFile, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::None)
            $result = Invoke-MigrationScript -ScriptArguments @(
                '-Action', 'Migrate',
                '-SourcePath', $source,
                '-TargetPath', $target,
                '-ManifestPath', $manifest,
                '-ProcessNames', $script:NoProcess
            )
        } finally {
            if ($null -ne $lockStream) {
                $lockStream.Dispose()
            }
        }
        Assert-True ($result.ExitCode -ne 0) '独占锁文件必须导致非零退出'
        Assert-True (-not (Test-Path -LiteralPath $target)) '失败后不得留下目标目录'
        Assert-Equal 0 (@(Get-StagingDirs -Target $target)).Count '失败后不得留下暂存目录'
        Assert-Equal $sourceBefore (Get-TreeSnapshot -Root $source) '失败后源必须保持不变'
        Assert-True (-not (Test-Path -LiteralPath $manifest)) '失败时不得写清单'
    }

    Invoke-TestCase -Name 'RemoveSource 缺少 -ConfirmSourceRemoval 时拒绝' -Body {
        $pair = New-MigratedPair -CaseName 'remove-needs-confirm'
        $sourceBefore = Get-TreeSnapshot -Root $pair.Source

        $result = Invoke-MigrationScript -ScriptArguments @(
            '-Action', 'RemoveSource',
            '-SourcePath', $pair.Source,
            '-TargetPath', $pair.Target,
            '-ManifestPath', $pair.Manifest,
            '-ProcessNames', $script:NoProcess
        )
        Assert-True ($result.ExitCode -ne 0) '未确认必须非零退出'
        Assert-Equal $sourceBefore (Get-TreeSnapshot -Root $pair.Source) '未确认不得删除源文件'
    }

    Invoke-TestCase -Name 'RemoveSource 源出现清单外文件时拒绝' -Body {
        $pair = New-MigratedPair -CaseName 'remove-extra-source-file'
        $extra = Join-Path $pair.Source 'extra-not-in-manifest.txt'
        [System.IO.File]::WriteAllText($extra, 'extra')
        $sourceBefore = Get-TreeSnapshot -Root $pair.Source

        $result = Invoke-MigrationScript -ScriptArguments @(
            '-Action', 'RemoveSource',
            '-ConfirmSourceRemoval',
            '-SourcePath', $pair.Source,
            '-TargetPath', $pair.Target,
            '-ManifestPath', $pair.Manifest,
            '-ProcessNames', $script:NoProcess
        )
        Assert-True ($result.ExitCode -ne 0) '源含清单外文件必须非零退出'
        Assert-Equal $sourceBefore (Get-TreeSnapshot -Root $pair.Source) '拒绝时不得删除任何源文件'
    }

    Invoke-TestCase -Name 'RemoveSource 目标与清单不一致时拒绝' -Body {
        $pair = New-MigratedPair -CaseName 'remove-target-drift'
        $targetFile = Join-Path $pair.Target 'top.txt'
        [System.IO.File]::WriteAllText($targetFile, 'drifted-content')
        $sourceBefore = Get-TreeSnapshot -Root $pair.Source
        $targetBefore = Get-TreeSnapshot -Root $pair.Target

        $result = Invoke-MigrationScript -ScriptArguments @(
            '-Action', 'RemoveSource',
            '-ConfirmSourceRemoval',
            '-SourcePath', $pair.Source,
            '-TargetPath', $pair.Target,
            '-ManifestPath', $pair.Manifest,
            '-ProcessNames', $script:NoProcess
        )
        Assert-True ($result.ExitCode -ne 0) '目标不一致必须非零退出'
        Assert-Equal $sourceBefore (Get-TreeSnapshot -Root $pair.Source) '拒绝时不得删除源文件'
        Assert-Equal $targetBefore (Get-TreeSnapshot -Root $pair.Target) '拒绝时不得修改目标'
    }

    Invoke-TestCase -Name 'RemoveSource 三者一致时仅删除注入测试源并保留目标' -Body {
        $pair = New-MigratedPair -CaseName 'remove-success'
        $sentinel = Join-Path $pair.CaseDir 'sentinel.txt'
        [System.IO.File]::WriteAllText($sentinel, 'keep-me')
        $targetBefore = Get-TreeSnapshot -Root $pair.Target
        $manifestBefore = Get-Content -LiteralPath $pair.Manifest -Raw

        $result = Invoke-MigrationScript -ScriptArguments @(
            '-Action', 'RemoveSource',
            '-ConfirmSourceRemoval',
            '-SourcePath', $pair.Source,
            '-TargetPath', $pair.Target,
            '-ManifestPath', $pair.Manifest,
            '-ProcessNames', $script:NoProcess
        )
        Assert-Equal 0 $result.ExitCode "RemoveSource 应成功：$($result.Output)"
        Assert-True (-not (Test-Path -LiteralPath $pair.Source)) '注入的测试源应被清理'
        Assert-Equal $targetBefore (Get-TreeSnapshot -Root $pair.Target) '目标必须保持不变'
        Assert-True (Test-Path -LiteralPath $pair.Manifest -PathType Leaf) '迁移清单应保留'
        Assert-Equal $manifestBefore (Get-Content -LiteralPath $pair.Manifest -Raw) '迁移清单内容不得改变'
        Assert-True (Test-Path -LiteralPath $sentinel -PathType Leaf) '源目录之外的兄弟文件不得被触碰'
    }
} finally {
    if (Test-Path -LiteralPath $tempRoot) {
        Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}

Write-Host "[migrate-test] 结果：通过=$($script:Passed)，失败=$($script:Failed)"
if ($script:Failed -gt 0) {
    exit 1
}
exit 0
