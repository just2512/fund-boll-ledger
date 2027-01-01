param(
    [string]$SourcePath = 'C:\Users\Jerry\AppData\Local\com.just2512.fundbollledger',
    [string]$TargetPath = 'D:\fund-boll-ledger-data\app-data\com.just2512.fundbollledger',
    [string]$ManifestPath = 'D:\fund-boll-ledger-data\app-data\com.just2512.fundbollledger.migration-manifest.json',
    [string[]]$ProcessNames = @('fund-boll-ledger'),
    [string]$ProcessSnapshotPath = '',
    [ValidateSet('Inspect', 'Migrate', 'RemoveSource')]
    [string]$Action = 'Migrate',
    [switch]$ConfirmSourceRemoval,
    [switch]$AcceptVerifiedPostUseTarget,
    [string]$PostUseVerificationEvidencePath = ''
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$script:DefaultRemovalSource = 'C:\Users\Jerry\AppData\Local\com.just2512.fundbollledger'
$script:TestRemovalRoot = 'D:\fund-boll-ledger-data\tmp'

function Write-Log {
    param([Parameter(Mandatory = $true)][string]$Message)
    Write-Host "[migrate-windows-app-data] $Message"
}

function Get-FullPath {
    param([Parameter(Mandatory = $true)][string]$Path)
    if ([string]::IsNullOrWhiteSpace($Path)) {
        throw '路径不能为空。'
    }
    return [System.IO.Path]::GetFullPath($Path)
}

function Get-ComparablePath {
    param([Parameter(Mandatory = $true)][string]$Path)
    $full = Get-FullPath -Path $Path
    if ($full.Length -gt 3) {
        return $full.TrimEnd('\')
    }
    return $full
}

function Test-PathContains {
    param(
        [Parameter(Mandatory = $true)][string]$Parent,
        [Parameter(Mandatory = $true)][string]$Child
    )
    $prefix = $Parent.TrimEnd('\') + '\'
    return $Child.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)
}

function Assert-TargetOnDDrive {
    param([Parameter(Mandatory = $true)][string]$TargetFull)
    $root = [System.IO.Path]::GetPathRoot($TargetFull)
    if (-not ($root -ieq 'D:\')) {
        throw "目标路径必须在 D:\ 下：$TargetFull"
    }
}

function Assert-PathsNotSameOrNested {
    param(
        [Parameter(Mandatory = $true)][string]$SourceFull,
        [Parameter(Mandatory = $true)][string]$TargetFull
    )
    $source = $SourceFull.TrimEnd('\')
    $target = $TargetFull.TrimEnd('\')
    if ($source -ieq $target) {
        throw "源路径与目标路径相同：$SourceFull"
    }
    if ((Test-PathContains -Parent $source -Child $target) -or (Test-PathContains -Parent $target -Child $source)) {
        throw "源路径与目标路径不得互相嵌套：源=$SourceFull，目标=$TargetFull"
    }
}

function Get-NormalizedPathText {
    param([string]$Text)
    if ($null -eq $Text) {
        return ''
    }
    $normalized = $Text -replace '/', '\'
    $normalized = $normalized -replace '\\+', '\'
    return $normalized.ToLowerInvariant()
}

function Get-ProcessSnapshot {
    param([string]$SnapshotPath)
    if (-not [string]::IsNullOrWhiteSpace($SnapshotPath)) {
        if (-not (Test-Path -LiteralPath $SnapshotPath -PathType Leaf)) {
            throw "进程快照注入文件不存在：$SnapshotPath"
        }
        $raw = [System.IO.File]::ReadAllText($SnapshotPath)
        try {
            $parsed = $raw | ConvertFrom-Json
        } catch {
            throw "进程快照不是有效 JSON：$SnapshotPath（$($_.Exception.Message)）"
        }
        $items = @()
        if ($null -ne $parsed) {
            $processesProp = $parsed.PSObject.Properties['processes']
            if ($null -ne $processesProp) {
                $items = @($processesProp.Value)
            } else {
                $items = @($parsed)
            }
        }
        $result = New-Object System.Collections.ArrayList
        foreach ($entry in $items) {
            if ($null -eq $entry) {
                continue
            }
            $name = ''
            $commandLine = ''
            $processId = 0
            $parentProcessId = 0
            $nameProp = $entry.PSObject.Properties['name']
            if ($null -ne $nameProp -and $null -ne $nameProp.Value) { $name = [string]$nameProp.Value }
            $cmdProp = $entry.PSObject.Properties['commandLine']
            if ($null -ne $cmdProp -and $null -ne $cmdProp.Value) { $commandLine = [string]$cmdProp.Value }
            $pidProp = $entry.PSObject.Properties['processId']
            if ($null -ne $pidProp -and $null -ne $pidProp.Value) { $processId = [int]$pidProp.Value }
            $ppidProp = $entry.PSObject.Properties['parentProcessId']
            if ($null -ne $ppidProp -and $null -ne $ppidProp.Value) { $parentProcessId = [int]$ppidProp.Value }
            [void]$result.Add([pscustomobject]@{
                name = $name
                commandLine = $commandLine
                processId = $processId
                parentProcessId = $parentProcessId
            })
        }
        return @($result.ToArray())
    }

    $live = @(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop)
    $result = New-Object System.Collections.ArrayList
    foreach ($entry in $live) {
        [void]$result.Add([pscustomobject]@{
            name = [string]$entry.Name
            commandLine = [string]$entry.CommandLine
            processId = [int]$entry.ProcessId
            parentProcessId = [int]$entry.ParentProcessId
        })
    }
    return @($result.ToArray())
}

function Get-SelfProcessChainIds {
    param($Processes)
    $ids = New-Object System.Collections.Generic.HashSet[int]
    if ($null -eq $Processes) {
        return $ids
    }
    $byId = @{}
    foreach ($process in $Processes) {
        $byId[[int]$process.processId] = $process
    }
    $current = [int]$PID
    $guard = 0
    while ($byId.ContainsKey($current) -and $guard -lt 64) {
        [void]$ids.Add($current)
        $current = [int]$byId[$current].parentProcessId
        $guard++
    }
    return $ids
}

function Assert-NoRunningProcess {
    param(
        [string[]]$Names,
        [string[]]$ProfilePaths,
        [string]$SnapshotPath
    )
    $processes = @(Get-ProcessSnapshot -SnapshotPath $SnapshotPath)
    $excludedIds = New-Object System.Collections.Generic.HashSet[int]
    if ([string]::IsNullOrWhiteSpace($SnapshotPath)) {
        $excludedIds = Get-SelfProcessChainIds -Processes $processes
    }

    if ($null -ne $Names) {
        foreach ($name in $Names) {
            if ([string]::IsNullOrWhiteSpace($name)) {
                continue
            }
            $expectedName = ($name -replace '\.exe$', '')
            foreach ($process in $processes) {
                if ($excludedIds.Contains([int]$process.processId)) {
                    continue
                }
                $processName = ([string]$process.name) -replace '\.exe$', ''
                if ($processName -ieq $expectedName) {
                    throw "检测到运行中的进程 $name（PID=$($process.processId)），请先关闭应用后重试。"
                }
            }
        }
    }

    if ($null -ne $ProfilePaths) {
        $normalizedPaths = New-Object System.Collections.ArrayList
        foreach ($path in $ProfilePaths) {
            if ([string]::IsNullOrWhiteSpace($path)) {
                continue
            }
            $normalized = (Get-NormalizedPathText -Text $path).TrimEnd('\')
            if (-not [string]::IsNullOrEmpty($normalized)) {
                [void]$normalizedPaths.Add($normalized)
            }
        }
        foreach ($process in $processes) {
            if ($excludedIds.Contains([int]$process.processId)) {
                continue
            }
            $commandText = Get-NormalizedPathText -Text ([string]$process.commandLine)
            if ([string]::IsNullOrEmpty($commandText)) {
                continue
            }
            foreach ($normalizedPath in $normalizedPaths) {
                if ($commandText.Contains($normalizedPath)) {
                    throw "检测到进程 $($process.name)（PID=$($process.processId)）命令行引用了项目 profile 路径，拒绝执行。命令：$($process.commandLine)"
                }
            }
        }
    }
}

function Get-FilesList {
    param($Manifest)
    if ($null -eq $Manifest) {
        return @()
    }
    $prop = $Manifest.PSObject.Properties['files']
    if ($null -eq $prop -or $null -eq $prop.Value) {
        return @()
    }
    return @($prop.Value)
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

function Assert-ManifestStructure {
    param($Manifest, [Parameter(Mandatory = $true)][string]$Label)
    if ($null -eq $Manifest) {
        throw "$Label 为空。"
    }
    foreach ($name in @('fileCount', 'totalBytes', 'files')) {
        if ($null -eq $Manifest.PSObject.Properties[$name]) {
            throw "$Label 缺少字段 $name。"
        }
    }
}

function Get-DirectoryManifest {
    param([Parameter(Mandatory = $true)][string]$RootPath)
    $root = (Get-FullPath -Path $RootPath).TrimEnd('\')
    $items = @(Get-ChildItem -LiteralPath $root -Recurse -File -Force -ErrorAction Stop | Sort-Object -Property FullName)
    $files = New-Object System.Collections.ArrayList
    $totalBytes = [int64]0
    foreach ($item in $items) {
        $relative = $item.FullName.Substring($root.Length).TrimStart('\')
        $hash = Get-FileSha256Hex -Path $item.FullName
        [void]$files.Add([pscustomobject]@{
            relativePath = $relative
            size = [int64]$item.Length
            sha256 = $hash
        })
        $totalBytes += [int64]$item.Length
    }
    return [pscustomobject]@{
        fileCount = [int]$files.Count
        totalBytes = $totalBytes
        files = @($files.ToArray())
    }
}

function Test-ManifestsEqual {
    param(
        $Expected,
        $Actual,
        [Parameter(Mandatory = $true)][string]$Label
    )
    Assert-ManifestStructure -Manifest $Expected -Label "$Label（期望清单）"
    Assert-ManifestStructure -Manifest $Actual -Label "$Label（实际清单）"
    if ([int]$Expected.fileCount -ne [int]$Actual.fileCount) {
        throw "$Label 文件数不一致：期望 $($Expected.fileCount)，实际 $($Actual.fileCount)"
    }
    if ([int64]$Expected.totalBytes -ne [int64]$Actual.totalBytes) {
        throw "$Label 总字节不一致：期望 $($Expected.totalBytes)，实际 $($Actual.totalBytes)"
    }
    $expectedByPath = @{}
    foreach ($file in (Get-FilesList -Manifest $Expected)) {
        $expectedByPath[[string]$file.relativePath] = $file
    }
    $actualByPath = @{}
    foreach ($file in (Get-FilesList -Manifest $Actual)) {
        $actualByPath[[string]$file.relativePath] = $file
    }
    foreach ($key in @($expectedByPath.Keys)) {
        if (-not $actualByPath.ContainsKey($key)) {
            throw "$Label 缺少文件：$key"
        }
        $expectedFile = $expectedByPath[$key]
        $actualFile = $actualByPath[$key]
        if ([int64]$expectedFile.size -ne [int64]$actualFile.size) {
            throw "$Label 文件大小不一致：$key（期望 $($expectedFile.size)，实际 $($actualFile.size)）"
        }
        if ([string]$expectedFile.sha256 -ne [string]$actualFile.sha256) {
            throw "$Label 文件 SHA-256 不一致：$key"
        }
    }
    foreach ($key in @($actualByPath.Keys)) {
        if (-not $expectedByPath.ContainsKey($key)) {
            throw "$Label 存在多余文件：$key"
        }
    }
}

function Read-ManifestFile {
    param([Parameter(Mandatory = $true)][string]$Path)
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw "迁移清单不存在：$Path"
    }
    $raw = [System.IO.File]::ReadAllText($Path)
    try {
        $parsed = $raw | ConvertFrom-Json
    } catch {
        throw "迁移清单不是有效 JSON：$Path（$($_.Exception.Message)）"
    }
    if ($null -eq $parsed) {
        throw "迁移清单为空：$Path"
    }
    return $parsed
}

function Write-ManifestFile {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][string]$SourceFull,
        [Parameter(Mandatory = $true)][string]$TargetFull,
        [Parameter(Mandatory = $true)]$SourceManifest,
        [Parameter(Mandatory = $true)]$TargetManifest
    )
    $parent = Split-Path -Parent $Path
    if (-not [string]::IsNullOrEmpty($parent)) {
        [void][System.IO.Directory]::CreateDirectory($parent)
    }
    $payload = [ordered]@{
        version = 1
        generatedAt = (Get-Date).ToString('o')
        sourcePath = $SourceFull
        targetPath = $TargetFull
        source = $SourceManifest
        target = $TargetManifest
    }
    $json = $payload | ConvertTo-Json -Depth 8
    $encoding = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($Path, $json, $encoding)
}

function Get-PathSummary {
    param([Parameter(Mandatory = $true)][string]$RootPath)
    if (Test-Path -LiteralPath $RootPath -PathType Leaf) {
        throw "路径不是目录：$RootPath"
    }
    if (-not (Test-Path -LiteralPath $RootPath -PathType Container)) {
        return [pscustomobject]@{
            exists = $false
            fileCount = 0
            totalBytes = [int64]0
            files = @()
        }
    }
    $manifest = Get-DirectoryManifest -RootPath $RootPath
    return [pscustomobject]@{
        exists = $true
        fileCount = $manifest.fileCount
        totalBytes = $manifest.totalBytes
        files = $manifest.files
    }
}

function Invoke-Inspect {
    param(
        [Parameter(Mandatory = $true)][string]$SourceFull,
        [Parameter(Mandatory = $true)][string]$TargetFull,
        [Parameter(Mandatory = $true)][string]$ManifestFull
    )
    $result = [pscustomobject]@{
        action = 'Inspect'
        sourcePath = $SourceFull
        targetPath = $TargetFull
        manifestPath = $ManifestFull
        source = Get-PathSummary -RootPath $SourceFull
        target = Get-PathSummary -RootPath $TargetFull
    }
    Write-Output ($result | ConvertTo-Json -Depth 8)
}

function Invoke-Migrate {
    param(
        [Parameter(Mandatory = $true)][string]$SourceFull,
        [Parameter(Mandatory = $true)][string]$TargetFull,
        [Parameter(Mandatory = $true)][string]$ManifestFull,
        [string[]]$Names,
        [string]$SnapshotPath
    )
    Assert-TargetOnDDrive -TargetFull $TargetFull
    Assert-PathsNotSameOrNested -SourceFull $SourceFull -TargetFull $TargetFull
    if (-not (Test-Path -LiteralPath $SourceFull -PathType Container)) {
        throw "源目录不存在：$SourceFull"
    }
    Assert-NoRunningProcess -Names $Names -ProfilePaths @($SourceFull, $TargetFull) -SnapshotPath $SnapshotPath

    Write-Log "盘点源目录：$SourceFull"
    $sourceManifest = Get-DirectoryManifest -RootPath $SourceFull
    Write-Log "源文件数=$($sourceManifest.fileCount)，总字节=$($sourceManifest.totalBytes)"

    $targetExistedEmpty = $false
    if (Test-Path -LiteralPath $TargetFull) {
        if (-not (Test-Path -LiteralPath $TargetFull -PathType Container)) {
            throw "目标路径已存在但不是目录：$TargetFull"
        }
        $existingTargetManifest = Get-DirectoryManifest -RootPath $TargetFull
        if ($existingTargetManifest.fileCount -eq 0) {
            Write-Log "目标目录已存在但为空，继续迁移：$TargetFull"
            $targetExistedEmpty = $true
        } else {
            Test-ManifestsEqual -Expected $sourceManifest -Actual $existingTargetManifest -Label '目标目录'
            Write-ManifestFile -Path $ManifestFull -SourceFull $SourceFull -TargetFull $TargetFull `
                -SourceManifest $sourceManifest -TargetManifest $existingTargetManifest
            Write-Log "目标目录已存在且与源完全一致，幂等成功，不重复复制。清单：$ManifestFull"
            return
        }
    }

    $targetParent = Split-Path -Parent $TargetFull
    if (-not [string]::IsNullOrEmpty($targetParent)) {
        [void][System.IO.Directory]::CreateDirectory($targetParent)
    }

    $staging = $TargetFull.TrimEnd('\') + '.migrating-' + [guid]::NewGuid().ToString('N')
    $stagingCreated = $false
    $targetCreated = $false
    $emptyTargetRemoved = $false
    try {
        Write-Log "复制到同盘暂存目录：$staging"
        Copy-Item -LiteralPath $SourceFull -Destination $staging -Recurse -Force -ErrorAction Stop
        $stagingCreated = $true

        Write-Log '校验暂存目录（文件数/大小/SHA-256）...'
        $stagingManifest = Get-DirectoryManifest -RootPath $staging
        Test-ManifestsEqual -Expected $sourceManifest -Actual $stagingManifest -Label '暂存目录'

        if ($targetExistedEmpty) {
            Remove-Item -LiteralPath $TargetFull -Recurse -Force -ErrorAction Stop
            $emptyTargetRemoved = $true
        }
        Move-Item -LiteralPath $staging -Destination $TargetFull -ErrorAction Stop
        $stagingCreated = $false
        $targetCreated = $true

        Write-Log '校验目标目录（文件数/大小/SHA-256）...'
        $targetManifest = Get-DirectoryManifest -RootPath $TargetFull
        Test-ManifestsEqual -Expected $sourceManifest -Actual $targetManifest -Label '目标目录'

        Write-ManifestFile -Path $ManifestFull -SourceFull $SourceFull -TargetFull $TargetFull `
            -SourceManifest $sourceManifest -TargetManifest $targetManifest
        Write-Log "迁移完成：文件数=$($targetManifest.fileCount)，总字节=$($targetManifest.totalBytes)，清单：$ManifestFull"
    } catch {
        Write-Log "迁移失败，开始回滚：$($_.Exception.Message)"
        if ($stagingCreated -and (Test-Path -LiteralPath $staging)) {
            Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue
        }
        if ($targetCreated -and (Test-Path -LiteralPath $TargetFull)) {
            Remove-Item -LiteralPath $TargetFull -Recurse -Force -ErrorAction SilentlyContinue
        }
        if ($emptyTargetRemoved -and -not (Test-Path -LiteralPath $TargetFull)) {
            [void][System.IO.Directory]::CreateDirectory($TargetFull)
        }
        throw
    }
}

function Assert-AllowedRemovalSource {
    param([Parameter(Mandatory = $true)][string]$SourceFull)
    $source = $SourceFull.TrimEnd('\')
    $defaultSource = (Get-ComparablePath -Path $script:DefaultRemovalSource).TrimEnd('\')
    if ($source -ieq $defaultSource) {
        return
    }
    $testRoot = (Get-ComparablePath -Path $script:TestRemovalRoot).TrimEnd('\')
    if ($source -ine $testRoot -and (Test-PathContains -Parent $testRoot -Child $source)) {
        return
    }
    throw "RemoveSource 拒绝删除非项目专属源目录：$SourceFull（仅允许默认 C 盘项目目录或 D:\fund-boll-ledger-data\tmp 下的测试注入源）"
}

function Assert-ManifestMatchesPaths {
    param(
        $Manifest,
        [Parameter(Mandatory = $true)][string]$SourceFull,
        [Parameter(Mandatory = $true)][string]$TargetFull
    )
    $manifestSource = $Manifest.PSObject.Properties['sourcePath']
    $manifestTarget = $Manifest.PSObject.Properties['targetPath']
    if ($null -eq $manifestSource -or [string]::IsNullOrWhiteSpace([string]$manifestSource.Value)) {
        throw '迁移清单缺少 sourcePath。'
    }
    if ($null -eq $manifestTarget -or [string]::IsNullOrWhiteSpace([string]$manifestTarget.Value)) {
        throw '迁移清单缺少 targetPath。'
    }
    if ((Get-ComparablePath -Path ([string]$manifestSource.Value)) -ine (Get-ComparablePath -Path $SourceFull)) {
        throw "迁移清单 sourcePath 与本次 -SourcePath 不一致：$($manifestSource.Value) != $SourceFull"
    }
    if ((Get-ComparablePath -Path ([string]$manifestTarget.Value)) -ine (Get-ComparablePath -Path $TargetFull)) {
        throw "迁移清单 targetPath 与本次 -TargetPath 不一致：$($manifestTarget.Value) != $TargetFull"
    }
    $sourceProp = $Manifest.PSObject.Properties['source']
    $targetProp = $Manifest.PSObject.Properties['target']
    if ($null -eq $sourceProp -or $null -eq $targetProp) {
        throw '迁移清单缺少 source 或 target 清单。'
    }
}

function Get-ManifestDiffStats {
    param($Expected, $Actual)
    $expectedByPath = @{}
    foreach ($file in (Get-FilesList -Manifest $Expected)) {
        $expectedByPath[[string]$file.relativePath] = $file
    }
    $actualByPath = @{}
    foreach ($file in (Get-FilesList -Manifest $Actual)) {
        $actualByPath[[string]$file.relativePath] = $file
    }
    $extra = 0
    $changed = 0
    $missing = 0
    foreach ($key in @($expectedByPath.Keys)) {
        if (-not $actualByPath.ContainsKey($key)) {
            $missing++
            continue
        }
        $expectedFile = $expectedByPath[$key]
        $actualFile = $actualByPath[$key]
        if ([int64]$expectedFile.size -ne [int64]$actualFile.size -or [string]$expectedFile.sha256 -ne [string]$actualFile.sha256) {
            $changed++
        }
    }
    foreach ($key in @($actualByPath.Keys)) {
        if (-not $expectedByPath.ContainsKey($key)) {
            $extra++
        }
    }
    return [pscustomobject]@{
        extra = $extra
        changed = $changed
        missing = $missing
    }
}

function Assert-TargetHasWebViewLedgerData {
    param([Parameter(Mandatory = $true)][string]$TargetFull)
    $indexedDb = Join-Path -Path $TargetFull -ChildPath 'EBWebView\Default\IndexedDB'
    if (-not (Test-Path -LiteralPath $indexedDb -PathType Container)) {
        throw "目标目录缺少 WebView2 IndexedDB 目录，拒绝 post-use 清理：$indexedDb"
    }
    $dbFiles = @(Get-ChildItem -LiteralPath $indexedDb -Recurse -File -Force -ErrorAction Stop |
        Where-Object { $_.Extension -in @('.ldb', '.log', '.db', '.sqlite', '.sqlite3') })
    if ($dbFiles.Count -eq 0) {
        throw "目标目录 IndexedDB 下未发现账本数据库文件，拒绝 post-use 清理：$indexedDb"
    }
}

function Assert-PostUseVerificationEvidence {
    param([Parameter(Mandatory = $true)][string]$Path)
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw "post-use 验证证据不存在：$Path"
    }
    $raw = [System.IO.File]::ReadAllText($Path)
    try {
        $parsed = $raw | ConvertFrom-Json
    } catch {
        throw "post-use 验证证据不是有效 JSON：$Path（$($_.Exception.Message)）"
    }
    if ($null -eq $parsed) {
        throw "post-use 验证证据为空：$Path"
    }
    $allPassProp = $parsed.PSObject.Properties['allPass']
    if ($null -eq $allPassProp -or -not ($allPassProp.Value -is [bool]) -or -not [bool]$allPassProp.Value) {
        throw "post-use 验证证据 allPass 必须为 true：$Path"
    }
    $checksProp = $parsed.PSObject.Properties['checks']
    if ($null -eq $checksProp -or $null -eq $checksProp.Value) {
        throw "post-use 验证证据缺少 checks：$Path"
    }
    $checkEntries = @($checksProp.Value.PSObject.Properties)
    if ($checkEntries.Count -eq 0) {
        throw "post-use 验证证据 checks 为空：$Path"
    }
    foreach ($check in $checkEntries) {
        if (-not ($check.Value -is [bool]) -or -not [bool]$check.Value) {
            throw "post-use 验证证据检查项未通过：$($check.Name)（$Path）"
        }
    }
}

function Invoke-RemoveSource {
    param(
        [Parameter(Mandatory = $true)][string]$SourceFull,
        [Parameter(Mandatory = $true)][string]$TargetFull,
        [Parameter(Mandatory = $true)][string]$ManifestFull,
        [string[]]$Names,
        [string]$SnapshotPath,
        [bool]$Confirm,
        [bool]$PostUseMode,
        [string]$VerificationEvidencePath
    )
    if (-not $Confirm) {
        throw 'RemoveSource 必须显式传入 -ConfirmSourceRemoval。'
    }
    Assert-TargetOnDDrive -TargetFull $TargetFull
    Assert-AllowedRemovalSource -SourceFull $SourceFull
    Assert-PathsNotSameOrNested -SourceFull $SourceFull -TargetFull $TargetFull
    if (-not (Test-Path -LiteralPath $SourceFull -PathType Container)) {
        throw "源目录不存在：$SourceFull"
    }
    if (-not (Test-Path -LiteralPath $TargetFull -PathType Container)) {
        throw "目标目录不存在，拒绝删除源：$TargetFull"
    }
    Assert-NoRunningProcess -Names $Names -ProfilePaths @($SourceFull, $TargetFull) -SnapshotPath $SnapshotPath

    $manifest = Read-ManifestFile -Path $ManifestFull
    Assert-ManifestMatchesPaths -Manifest $manifest -SourceFull $SourceFull -TargetFull $TargetFull
    $manifestSource = $manifest.PSObject.Properties['source'].Value
    $manifestTarget = $manifest.PSObject.Properties['target'].Value

    Write-Log '核对迁移清单与当前源目录一致性...'
    $currentSource = Get-DirectoryManifest -RootPath $SourceFull
    Test-ManifestsEqual -Expected $manifestSource -Actual $currentSource -Label '当前源目录'
    if ($PostUseMode) {
        Write-Log 'post-use 模式：源已与 manifest.source 逐文件一致；校验 D 目标 WebView2/账本数据与验证证据...'
        Assert-TargetHasWebViewLedgerData -TargetFull $TargetFull
        if (-not [string]::IsNullOrWhiteSpace($VerificationEvidencePath)) {
            Assert-PostUseVerificationEvidence -Path $VerificationEvidencePath
        }
        $currentTarget = Get-DirectoryManifest -RootPath $TargetFull
        $diff = Get-ManifestDiffStats -Expected $manifestTarget -Actual $currentTarget
        Write-Log "post-use 目标差异统计（相对 manifest.target，仅记录不修改目标）：extra=$($diff.extra) changed=$($diff.changed) missing=$($diff.missing)"
        if (-not [string]::IsNullOrWhiteSpace($VerificationEvidencePath)) {
            Write-Log "post-use 验证证据已通过：$VerificationEvidencePath（allPass=true，checks 全为 true）"
        } else {
            Write-Log 'post-use 模式未提供验证证据 JSON（由 -AcceptVerifiedPostUseTarget 显式确认）'
        }
    } else {
        Write-Log '核对迁移清单、当前源目录、当前目标目录三者一致性...'
        $currentTarget = Get-DirectoryManifest -RootPath $TargetFull
        Test-ManifestsEqual -Expected $manifestTarget -Actual $currentTarget -Label '当前目标目录'
        Test-ManifestsEqual -Expected $manifestSource -Actual $manifestTarget -Label '清单源/目标'
    }

    $sourcePrefix = $SourceFull.TrimEnd('\') + '\'
    $manifestFiles = Get-FilesList -Manifest $manifestSource
    foreach ($file in $manifestFiles) {
        $relative = [string]$file.relativePath
        $fileFull = [System.IO.Path]::GetFullPath((Join-Path -Path $SourceFull -ChildPath $relative))
        if (-not $fileFull.StartsWith($sourcePrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw "清单文件路径越界，拒绝删除：$relative"
        }
        if (-not (Test-Path -LiteralPath $fileFull -PathType Leaf)) {
            throw "清单内文件不存在，拒绝继续：$relative"
        }
        Remove-Item -LiteralPath $fileFull -Force -ErrorAction Stop
    }

    $directories = @(Get-ChildItem -LiteralPath $SourceFull -Recurse -Directory -Force -ErrorAction SilentlyContinue |
        Sort-Object -Property @{ Expression = { $_.FullName.Length } } -Descending)
    foreach ($directory in $directories) {
        $children = @(Get-ChildItem -LiteralPath $directory.FullName -Force -ErrorAction SilentlyContinue)
        if ($children.Count -eq 0) {
            Remove-Item -LiteralPath $directory.FullName -Force -ErrorAction Stop
        }
    }
    $remaining = @(Get-ChildItem -LiteralPath $SourceFull -Force -ErrorAction SilentlyContinue)
    if ($remaining.Count -eq 0) {
        Remove-Item -LiteralPath $SourceFull -Force -ErrorAction Stop
        Write-Log "已删除清单内 $($manifestFiles.Count) 个文件并清理空源目录：$SourceFull"
    } else {
        Write-Log "已删除清单内 $($manifestFiles.Count) 个文件；源目录仍有清单外内容，已保留：$SourceFull"
    }
}

try {
    $sourceFull = Get-ComparablePath -Path $SourcePath
    $targetFull = Get-ComparablePath -Path $TargetPath
    $manifestFull = Get-FullPath -Path $ManifestPath

    switch ($Action) {
        'Inspect' {
            Invoke-Inspect -SourceFull $sourceFull -TargetFull $targetFull -ManifestFull $manifestFull
        }
        'Migrate' {
            Invoke-Migrate -SourceFull $sourceFull -TargetFull $targetFull -ManifestFull $manifestFull -Names $ProcessNames `
                -SnapshotPath $ProcessSnapshotPath
        }
        'RemoveSource' {
            Invoke-RemoveSource -SourceFull $sourceFull -TargetFull $targetFull -ManifestFull $manifestFull `
                -Names $ProcessNames -SnapshotPath $ProcessSnapshotPath -Confirm ([bool]$ConfirmSourceRemoval) `
                -PostUseMode ([bool]$AcceptVerifiedPostUseTarget) -VerificationEvidencePath $PostUseVerificationEvidencePath
        }
    }
} catch {
    [Console]::Error.WriteLine("[migrate-windows-app-data] ERROR: " + $_.Exception.Message)
    exit 1
}
exit 0
