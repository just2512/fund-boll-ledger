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

function Write-JsonFile {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)]$Value
    )
    $parent = Split-Path -Parent $Path
    if (-not [string]::IsNullOrEmpty($parent)) {
        [void][System.IO.Directory]::CreateDirectory($parent)
    }
    $json = $Value | ConvertTo-Json -Depth 8
    $encoding = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($Path, $json, $encoding)
}

function New-ProcessSnapshot {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][object[]]$Processes
    )
    Write-JsonFile -Path $Path -Value ([ordered]@{ processes = @($Processes) })
}

function New-EvidenceFile {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][bool]$AllPass,
        [Parameter(Mandatory = $true)]$Checks
    )
    Write-JsonFile -Path $Path -Value ([ordered]@{ allPass = $AllPass; checks = $Checks })
}

function Invoke-MigratedPostUseCase {
    param([Parameter(Mandatory = $true)][string]$CaseName)
    $pair = New-MigratedPair -CaseName $CaseName
    $evidence = Join-Path $pair.CaseDir 'persistence-after-restart.json'
    New-EvidenceFile -Path $evidence -AllPass $true -Checks ([ordered]@{
        ledgerDigestMatches = $true
        filterConfigMatches = $true
    })
    return [pscustomobject]@{
        CaseDir = $pair.CaseDir
        Source = $pair.Source
        Target = $pair.Target
        Manifest = $pair.Manifest
        Evidence = $evidence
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

    Invoke-TestCase -Name 'Migrate 进程命令行引用源 profile 路径（WebView2/正斜杠）时拒绝' -Body {
        $caseDir = Join-Path $tempRoot 'process-cmdline-source'
        $source = Join-Path $caseDir 'source'
        $target = Join-Path $caseDir 'target'
        $manifest = Join-Path $caseDir 'migration-manifest.json'
        $snapshot = Join-Path $caseDir 'processes.json'
        New-FixtureFiles -Root $source -Seed 23
        $sourceBefore = Get-TreeSnapshot -Root $source
        $sourceWithForwardSlashes = ((Resolve-Path -LiteralPath $source).Path.Replace('\', '/')).ToUpperInvariant()
        New-ProcessSnapshot -Path $snapshot -Processes @([ordered]@{
            name = 'msedgewebview2.exe'
            processId = 4242
            parentProcessId = 1000
            commandLine = '"C:\Program Files (x86)\Microsoft\EdgeWebView\Application\msedgewebview2.exe" --user-data-dir="' + $sourceWithForwardSlashes + '" --webview-exe-name=fund-boll-ledger.exe'
        })

        $result = Invoke-MigrationScript -ScriptArguments @(
            '-Action', 'Migrate',
            '-SourcePath', $source,
            '-TargetPath', $target,
            '-ManifestPath', $manifest,
            '-ProcessNames', $script:NoProcess,
            '-ProcessSnapshotPath', $snapshot
        )
        Assert-True ($result.ExitCode -ne 0) '命令行引用源 profile 必须非零退出'
        Assert-True ($result.Output -match 'profile') "应输出 profile 原因：$($result.Output)"
        Assert-True (-not (Test-Path -LiteralPath $target)) '拒绝时不得创建目标'
        Assert-Equal $sourceBefore (Get-TreeSnapshot -Root $source) '拒绝时不得修改源'
    }

    Invoke-TestCase -Name 'Migrate 进程名匹配（注入快照）时拒绝' -Body {
        $caseDir = Join-Path $tempRoot 'process-name'
        $source = Join-Path $caseDir 'source'
        $target = Join-Path $caseDir 'target'
        $manifest = Join-Path $caseDir 'migration-manifest.json'
        $snapshot = Join-Path $caseDir 'processes.json'
        New-FixtureFiles -Root $source -Seed 29
        $sourceBefore = Get-TreeSnapshot -Root $source
        New-ProcessSnapshot -Path $snapshot -Processes @([ordered]@{
            name = 'fund-boll-ledger.exe'
            processId = 4243
            parentProcessId = 1000
            commandLine = 'D:\fund-boll-ledger-data\app-install\fund-boll-ledger.exe'
        })

        $result = Invoke-MigrationScript -ScriptArguments @(
            '-Action', 'Migrate',
            '-SourcePath', $source,
            '-TargetPath', $target,
            '-ManifestPath', $manifest,
            '-ProcessSnapshotPath', $snapshot
        )
        Assert-True ($result.ExitCode -ne 0) '进程名匹配必须非零退出'
        Assert-True ($result.Output -match 'fund-boll-ledger') "应输出进程名原因：$($result.Output)"
        Assert-True (-not (Test-Path -LiteralPath $target)) '拒绝时不得创建目标'
        Assert-Equal $sourceBefore (Get-TreeSnapshot -Root $source) '拒绝时不得修改源'
    }

    Invoke-TestCase -Name 'RemoveSource 进程命令行引用目标 profile 路径时拒绝且不删除源' -Body {
        $pair = New-MigratedPair -CaseName 'process-cmdline-target'
        $snapshot = Join-Path $pair.CaseDir 'processes.json'
        $sourceBefore = Get-TreeSnapshot -Root $pair.Source
        $targetBefore = Get-TreeSnapshot -Root $pair.Target
        $targetWithForwardSlashes = ((Resolve-Path -LiteralPath $pair.Target).Path.Replace('\', '/')).ToLowerInvariant()
        New-ProcessSnapshot -Path $snapshot -Processes @([ordered]@{
            name = 'msedgewebview2.exe'
            processId = 4244
            parentProcessId = 1000
            commandLine = 'msedgewebview2.exe --user-data-dir=' + $targetWithForwardSlashes + ' --embedded-browser-webview=1'
        })

        $result = Invoke-MigrationScript -ScriptArguments @(
            '-Action', 'RemoveSource',
            '-ConfirmSourceRemoval',
            '-AcceptVerifiedPostUseTarget',
            '-SourcePath', $pair.Source,
            '-TargetPath', $pair.Target,
            '-ManifestPath', $pair.Manifest,
            '-ProcessNames', $script:NoProcess,
            '-ProcessSnapshotPath', $snapshot
        )
        Assert-True ($result.ExitCode -ne 0) '命令行引用目标 profile 必须非零退出'
        Assert-Equal $sourceBefore (Get-TreeSnapshot -Root $pair.Source) '拒绝时不得删除源'
        Assert-Equal $targetBefore (Get-TreeSnapshot -Root $pair.Target) '拒绝时不得修改目标'
    }

    Invoke-TestCase -Name 'RemoveSource post-use 模式缺少 -ConfirmSourceRemoval 时拒绝' -Body {
        $pair = Invoke-MigratedPostUseCase -CaseName 'postuse-needs-confirm'
        $sourceBefore = Get-TreeSnapshot -Root $pair.Source

        $result = Invoke-MigrationScript -ScriptArguments @(
            '-Action', 'RemoveSource',
            '-AcceptVerifiedPostUseTarget',
            '-PostUseVerificationEvidencePath', $pair.Evidence,
            '-SourcePath', $pair.Source,
            '-TargetPath', $pair.Target,
            '-ManifestPath', $pair.Manifest,
            '-ProcessNames', $script:NoProcess
        )
        Assert-True ($result.ExitCode -ne 0) 'post-use 缺少确认必须非零退出'
        Assert-Equal $sourceBefore (Get-TreeSnapshot -Root $pair.Source) '未确认不得删除源'
    }

    Invoke-TestCase -Name 'RemoveSource post-use 模式目标缺少 IndexedDB 时拒绝' -Body {
        $pair = Invoke-MigratedPostUseCase -CaseName 'postuse-no-indexeddb'
        $indexedDb = Join-Path $pair.Target 'EBWebView\Default\IndexedDB'
        Remove-Item -LiteralPath $indexedDb -Recurse -Force
        $sourceBefore = Get-TreeSnapshot -Root $pair.Source
        $targetBefore = Get-TreeSnapshot -Root $pair.Target

        $result = Invoke-MigrationScript -ScriptArguments @(
            '-Action', 'RemoveSource',
            '-ConfirmSourceRemoval',
            '-AcceptVerifiedPostUseTarget',
            '-PostUseVerificationEvidencePath', $pair.Evidence,
            '-SourcePath', $pair.Source,
            '-TargetPath', $pair.Target,
            '-ManifestPath', $pair.Manifest,
            '-ProcessNames', $script:NoProcess
        )
        Assert-True ($result.ExitCode -ne 0) '目标缺少 IndexedDB 必须非零退出'
        Assert-True ($result.Output -match 'IndexedDB') "应输出 IndexedDB 原因：$($result.Output)"
        Assert-Equal $sourceBefore (Get-TreeSnapshot -Root $pair.Source) '拒绝时不得删除源'
        Assert-Equal $targetBefore (Get-TreeSnapshot -Root $pair.Target) '拒绝时不得修改目标'
    }

    Invoke-TestCase -Name 'RemoveSource post-use 模式目标不在 D 盘时拒绝' -Body {
        $caseDir = Join-Path $tempRoot 'postuse-target-not-d'
        $source = Join-Path $caseDir 'source'
        New-FixtureFiles -Root $source -Seed 31
        $sourceBefore = Get-TreeSnapshot -Root $source

        $result = Invoke-MigrationScript -ScriptArguments @(
            '-Action', 'RemoveSource',
            '-ConfirmSourceRemoval',
            '-AcceptVerifiedPostUseTarget',
            '-SourcePath', $source,
            '-TargetPath', 'C:\Users\Jerry\AppData\Local\com.just2512.fundbollledger-unused-target',
            '-ManifestPath', (Join-Path $caseDir 'manifest.json'),
            '-ProcessNames', $script:NoProcess
        )
        Assert-True ($result.ExitCode -ne 0) '目标不在 D 盘必须非零退出'
        Assert-Equal $sourceBefore (Get-TreeSnapshot -Root $source) '拒绝时不得删除源'
    }

    Invoke-TestCase -Name 'RemoveSource post-use 模式证据 allPass=false 或 checks 含 false 时拒绝' -Body {
        $pair = Invoke-MigratedPostUseCase -CaseName 'postuse-bad-evidence'
        [System.IO.File]::WriteAllText((Join-Path $pair.Target 'top.txt'), 'drifted-after-use')
        $sourceBefore = Get-TreeSnapshot -Root $pair.Source
        $targetBefore = Get-TreeSnapshot -Root $pair.Target

        $allPassFalse = Join-Path $pair.CaseDir 'evidence-allpass-false.json'
        New-EvidenceFile -Path $allPassFalse -AllPass $false -Checks ([ordered]@{ ledgerDigestMatches = $true })
        $result1 = Invoke-MigrationScript -ScriptArguments @(
            '-Action', 'RemoveSource',
            '-ConfirmSourceRemoval',
            '-AcceptVerifiedPostUseTarget',
            '-PostUseVerificationEvidencePath', $allPassFalse,
            '-SourcePath', $pair.Source,
            '-TargetPath', $pair.Target,
            '-ManifestPath', $pair.Manifest,
            '-ProcessNames', $script:NoProcess
        )
        Assert-True ($result1.ExitCode -ne 0) 'allPass=false 必须非零退出'
        Assert-True ($result1.Output -match 'allPass') "应输出 allPass 原因：$($result1.Output)"
        Assert-Equal $sourceBefore (Get-TreeSnapshot -Root $pair.Source) 'allPass=false 不得删除源'
        Assert-Equal $targetBefore (Get-TreeSnapshot -Root $pair.Target) 'allPass=false 不得修改目标'

        $checkFalse = Join-Path $pair.CaseDir 'evidence-check-false.json'
        New-EvidenceFile -Path $checkFalse -AllPass $true -Checks ([ordered]@{
            ledgerDigestMatches = $true
            historyCacheCount = $false
        })
        $result2 = Invoke-MigrationScript -ScriptArguments @(
            '-Action', 'RemoveSource',
            '-ConfirmSourceRemoval',
            '-AcceptVerifiedPostUseTarget',
            '-PostUseVerificationEvidencePath', $checkFalse,
            '-SourcePath', $pair.Source,
            '-TargetPath', $pair.Target,
            '-ManifestPath', $pair.Manifest,
            '-ProcessNames', $script:NoProcess
        )
        Assert-True ($result2.ExitCode -ne 0) 'checks 含 false 必须非零退出'
        Assert-True ($result2.Output -match 'historyCacheCount') "应输出失败检查项：$($result2.Output)"
        Assert-Equal $sourceBefore (Get-TreeSnapshot -Root $pair.Source) 'checks=false 不得删除源'
        Assert-Equal $targetBefore (Get-TreeSnapshot -Root $pair.Target) 'checks=false 不得修改目标'
    }

    Invoke-TestCase -Name 'RemoveSource post-use 模式证据文件缺失时拒绝' -Body {
        $pair = Invoke-MigratedPostUseCase -CaseName 'postuse-missing-evidence'
        [System.IO.File]::WriteAllText((Join-Path $pair.Target 'top.txt'), 'drifted-after-use')
        $sourceBefore = Get-TreeSnapshot -Root $pair.Source

        $result = Invoke-MigrationScript -ScriptArguments @(
            '-Action', 'RemoveSource',
            '-ConfirmSourceRemoval',
            '-AcceptVerifiedPostUseTarget',
            '-PostUseVerificationEvidencePath', (Join-Path $pair.CaseDir 'not-exists.json'),
            '-SourcePath', $pair.Source,
            '-TargetPath', $pair.Target,
            '-ManifestPath', $pair.Manifest,
            '-ProcessNames', $script:NoProcess
        )
        Assert-True ($result.ExitCode -ne 0) '证据缺失必须非零退出'
        Assert-Equal $sourceBefore (Get-TreeSnapshot -Root $pair.Source) '拒绝时不得删除源'
    }

    Invoke-TestCase -Name 'RemoveSource post-use 模式源文件变化时拒绝' -Body {
        $pair = Invoke-MigratedPostUseCase -CaseName 'postuse-source-changed'
        [System.IO.File]::WriteAllText((Join-Path $pair.Target 'top.txt'), 'drifted-after-use')
        [System.IO.File]::WriteAllText((Join-Path $pair.Source 'top.txt'), 'source-changed-after-manifest')
        $sourceBefore = Get-TreeSnapshot -Root $pair.Source
        $targetBefore = Get-TreeSnapshot -Root $pair.Target

        $result = Invoke-MigrationScript -ScriptArguments @(
            '-Action', 'RemoveSource',
            '-ConfirmSourceRemoval',
            '-AcceptVerifiedPostUseTarget',
            '-PostUseVerificationEvidencePath', $pair.Evidence,
            '-SourcePath', $pair.Source,
            '-TargetPath', $pair.Target,
            '-ManifestPath', $pair.Manifest,
            '-ProcessNames', $script:NoProcess
        )
        Assert-True ($result.ExitCode -ne 0) '源变化必须非零退出'
        Assert-Equal $sourceBefore (Get-TreeSnapshot -Root $pair.Source) '拒绝时不得删除源'
        Assert-Equal $targetBefore (Get-TreeSnapshot -Root $pair.Target) '拒绝时不得修改目标'
    }

    Invoke-TestCase -Name 'RemoveSource post-use 模式成功：删除注入测试源、保留已使用的 D 目标' -Body {
        $pair = Invoke-MigratedPostUseCase -CaseName 'postuse-success'
        $targetTop = Join-Path $pair.Target 'top.txt'
        [System.IO.File]::WriteAllText($targetTop, 'drifted-after-real-use')
        [System.IO.File]::WriteAllText((Join-Path $pair.Target 'extra-post-use.txt'), 'extra-after-use')
        Remove-Item -LiteralPath (Join-Path $pair.Target 'Local State') -Force
        $levelDb = Join-Path $pair.Target 'EBWebView\Default\IndexedDB\http_tauri.localhost_0.indexeddb.leveldb'
        [System.IO.File]::WriteAllBytes((Join-Path $levelDb '000004.ldb'), [byte[]](1..64))
        $sentinel = Join-Path $pair.CaseDir 'sentinel.txt'
        [System.IO.File]::WriteAllText($sentinel, 'keep-me')
        $targetBefore = Get-TreeSnapshot -Root $pair.Target
        $manifestBefore = Get-Content -LiteralPath $pair.Manifest -Raw

        $result = Invoke-MigrationScript -ScriptArguments @(
            '-Action', 'RemoveSource',
            '-ConfirmSourceRemoval',
            '-AcceptVerifiedPostUseTarget',
            '-PostUseVerificationEvidencePath', $pair.Evidence,
            '-SourcePath', $pair.Source,
            '-TargetPath', $pair.Target,
            '-ManifestPath', $pair.Manifest,
            '-ProcessNames', $script:NoProcess
        )
        Assert-Equal 0 $result.ExitCode "post-use RemoveSource 应成功：$($result.Output)"
        Assert-True ($result.Output -match 'extra=2') "应记录 extra 差异统计：$($result.Output)"
        Assert-True ($result.Output -match 'changed=1') "应记录 changed 差异统计：$($result.Output)"
        Assert-True ($result.Output -match 'missing=1') "应记录 missing 差异统计：$($result.Output)"
        Assert-True (-not (Test-Path -LiteralPath $pair.Source)) '注入的测试源应被清理'
        Assert-Equal $targetBefore (Get-TreeSnapshot -Root $pair.Target) 'D 目标必须保持不变'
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
