param(
    [string]$InstallPath = 'C:\Users\Jerry\AppData\Local\基金阶梯账本',
    [switch]$ConfirmLegacyRemoval,
    [string[]]$ProcessNames = @('fund-boll-ledger'),
    [string]$ProcessSnapshotPath = '',
    [string]$RegistrySnapshotPath = '',
    [string[]]$ShortcutDirectories = @(),
    [string]$TestUninstallerPath = '',
    [int]$UninstallTimeoutSeconds = 120,
    [int]$PostUninstallSettleSeconds = 15
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$script:DefaultLegacyInstall = 'C:\Users\Jerry\AppData\Local\基金阶梯账本'
$script:TestRoot = 'D:\fund-boll-ledger-data\tmp'
$script:SharedTauriPath = 'C:\Users\Jerry\AppData\Local\tauri'
$script:ExpectedDisplayName = '基金阶梯账本'
$script:KnownFiles = @('fund-boll-ledger.exe', 'uninstall.exe')
$script:ProjectProfilePaths = @(
    'C:\Users\Jerry\AppData\Local\com.just2512.fundbollledger',
    'D:\fund-boll-ledger-data\app-data\com.just2512.fundbollledger'
)

function Write-Log {
    param([Parameter(Mandatory = $true)][string]$Message)
    Write-Host "[cleanup-windows-legacy-install] $Message"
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

function Test-UnderTestRoot {
    param([Parameter(Mandatory = $true)][string]$PathFull)
    $testRoot = (Get-ComparablePath -Path $script:TestRoot)
    return (Test-PathContains -Parent $testRoot -Child $PathFull)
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

function Get-NormalizedPathText {
    param([string]$Text)
    if ($null -eq $Text) {
        return ''
    }
    $normalized = $Text -replace '/', '\'
    $normalized = $normalized -replace '\\+', '\'
    return $normalized.ToLowerInvariant()
}

function Get-NormalizedRegistryPath {
    param([string]$Value)
    if ($null -eq $Value) {
        return ''
    }
    $trimmed = $Value.Trim()
    if ($trimmed.StartsWith('"')) {
        $end = $trimmed.IndexOf('"', 1)
        if ($end -gt 0) {
            $trimmed = $trimmed.Substring(1, $end - 1)
        } else {
            $trimmed = $trimmed.Trim('"')
        }
    } else {
        $exeIndex = $trimmed.IndexOf('.exe', [System.StringComparison]::OrdinalIgnoreCase)
        if ($exeIndex -ge 0) {
            $trimmed = $trimmed.Substring(0, $exeIndex + 4)
        }
    }
    if ([string]::IsNullOrWhiteSpace($trimmed)) {
        return ''
    }
    try {
        return Get-ComparablePath -Path $trimmed
    } catch {
        return $trimmed.TrimEnd('\')
    }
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
                    throw "检测到进程 $($process.name)（PID=$($process.processId)）命令行引用了项目 profile/旧安装路径，拒绝执行。命令：$($process.commandLine)"
                }
            }
        }
    }
}

function Assert-AllowedLegacyInstallPath {
    param([Parameter(Mandatory = $true)][string]$InstallFull)
    $install = Get-ComparablePath -Path $InstallFull
    $defaultPath = Get-ComparablePath -Path $script:DefaultLegacyInstall
    if ($install -ieq $defaultPath) {
        return
    }
    if (Test-UnderTestRoot -PathFull $install) {
        return
    }
    if ($install -ieq (Get-ComparablePath -Path $script:SharedTauriPath)) {
        throw "拒绝清理共享 tauri 目录：$InstallFull"
    }
    throw "拒绝清理非项目旧安装目录：$InstallFull（仅允许默认旧安装目录 $($script:DefaultLegacyInstall) 或 D:\fund-boll-ledger-data\tmp 下的测试注入路径；共享 tauri 与 AppData 父目录禁止操作）"
}

function Assert-NoReparsePoints {
    param([Parameter(Mandatory = $true)][string]$InstallFull)
    $rootItem = Get-Item -LiteralPath $InstallFull -Force
    if (($rootItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw "检测到重解析点/符号链接，拒绝清理：$InstallFull"
    }
    $entries = @(Get-ChildItem -LiteralPath $InstallFull -Recurse -Force -ErrorAction Stop)
    foreach ($entry in $entries) {
        if (($entry.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "检测到重解析点/符号链接，拒绝清理：$($entry.FullName)"
        }
    }
}

function Get-LegacyInstallInventory {
    param([Parameter(Mandatory = $true)][string]$InstallFull)
    if (-not (Test-Path -LiteralPath $InstallFull -PathType Container)) {
        throw "旧安装目录不存在：$InstallFull"
    }
    Assert-NoReparsePoints -InstallFull $InstallFull
    $entries = @(Get-ChildItem -LiteralPath $InstallFull -Force -ErrorAction Stop)
    $files = New-Object System.Collections.ArrayList
    $unknown = New-Object System.Collections.ArrayList
    foreach ($entry in $entries) {
        if ($entry.PSIsContainer) {
            [void]$unknown.Add($entry.Name + '\')
            continue
        }
        $isKnown = $false
        foreach ($known in $script:KnownFiles) {
            if ($entry.Name -ieq $known) {
                $isKnown = $true
                break
            }
        }
        if (-not $isKnown) {
            [void]$unknown.Add($entry.Name)
            continue
        }
        [void]$files.Add([pscustomobject]@{
            name = $entry.Name
            size = [int64]$entry.Length
            sha256 = (Get-FileSha256Hex -Path $entry.FullName)
        })
    }
    if ($unknown.Count -gt 0) {
        throw "UNKNOWN: 旧安装目录包含清单外内容，拒绝自动删除：$($unknown -join ', ')（目录：$InstallFull）"
    }
    return @($files.ToArray())
}

function Get-ValidatedUninstallerInfo {
    param([Parameter(Mandatory = $true)][string]$Path)
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw "卸载程序不存在：$Path"
    }
    $item = Get-Item -LiteralPath $Path -Force
    if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw "卸载程序为重解析点/符号链接，拒绝执行：$Path"
    }
    if ([int64]$item.Length -le 0) {
        throw "卸载程序为空文件：$Path"
    }
    $bytes = [System.IO.File]::ReadAllBytes($Path)
    $isPe = $false
    if ($bytes.Length -ge 0x40 -and $bytes[0] -eq 0x4D -and $bytes[1] -eq 0x5A) {
        $peOffset = [System.BitConverter]::ToInt32($bytes, 0x3C)
        if ($peOffset -gt 0 -and ($peOffset + 4) -le $bytes.Length) {
            if ($bytes[$peOffset] -eq 0x50 -and $bytes[$peOffset + 1] -eq 0x45 -and
                $bytes[$peOffset + 2] -eq 0 -and $bytes[$peOffset + 3] -eq 0) {
                $isPe = $true
            }
        }
    }
    $fileDescription = ''
    $productName = ''
    $fileVersion = ''
    try {
        $versionInfo = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($Path)
        $fileDescription = [string]$versionInfo.FileDescription
        $productName = [string]$versionInfo.ProductName
        $fileVersion = [string]$versionInfo.FileVersion
    } catch {
        $fileDescription = ''
        $productName = ''
        $fileVersion = ''
    }
    $versionReadable = (-not [string]::IsNullOrWhiteSpace($fileDescription)) -or (-not [string]::IsNullOrWhiteSpace($productName))
    if (-not $isPe -and -not $versionReadable) {
        throw "卸载程序既不是有效 PE 文件也没有可读版本信息，拒绝执行：$Path"
    }
    return [pscustomobject]@{
        path = $Path
        size = [int64]$item.Length
        sha256 = (Get-FileSha256Hex -Path $Path)
        isPe = $isPe
        versionReadable = $versionReadable
        fileDescription = $fileDescription
        productName = $productName
        fileVersion = $fileVersion
    }
}

function Get-RegistryUninstallEntry {
    param([string]$SnapshotPath)
    if (-not [string]::IsNullOrWhiteSpace($SnapshotPath)) {
        if (-not (Test-Path -LiteralPath $SnapshotPath -PathType Leaf)) {
            return $null
        }
        $raw = [System.IO.File]::ReadAllText($SnapshotPath)
        if ([string]::IsNullOrWhiteSpace($raw)) {
            return $null
        }
        try {
            $parsed = $raw | ConvertFrom-Json
        } catch {
            throw "注册表快照不是有效 JSON：$SnapshotPath（$($_.Exception.Message)）"
        }
        if ($null -eq $parsed) {
            return $null
        }
        $displayName = ''
        $installLocation = ''
        $uninstallString = ''
        $displayVersion = ''
        $nameProp = $parsed.PSObject.Properties['displayName']
        if ($null -ne $nameProp -and $null -ne $nameProp.Value) { $displayName = [string]$nameProp.Value }
        $installProp = $parsed.PSObject.Properties['installLocation']
        if ($null -ne $installProp -and $null -ne $installProp.Value) { $installLocation = [string]$installProp.Value }
        $uninstallProp = $parsed.PSObject.Properties['uninstallString']
        if ($null -ne $uninstallProp -and $null -ne $uninstallProp.Value) { $uninstallString = [string]$uninstallProp.Value }
        $versionProp = $parsed.PSObject.Properties['displayVersion']
        if ($null -ne $versionProp -and $null -ne $versionProp.Value) { $displayVersion = [string]$versionProp.Value }
        if ([string]::IsNullOrWhiteSpace($displayName)) {
            return $null
        }
        return [pscustomobject]@{
            displayName = $displayName
            installLocation = $installLocation
            uninstallString = $uninstallString
            displayVersion = $displayVersion
            keyPath = $SnapshotPath
        }
    }

    $registryRoots = @(
        'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKCU:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
    )
    foreach ($root in $registryRoots) {
        if (-not (Test-Path -LiteralPath $root)) {
            continue
        }
        $keys = @(Get-ChildItem -LiteralPath $root -ErrorAction SilentlyContinue)
        foreach ($key in $keys) {
            $props = Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction SilentlyContinue
            if ($null -eq $props) {
                continue
            }
            $displayNameProp = $props.PSObject.Properties['DisplayName']
            if ($null -eq $displayNameProp -or [string]::IsNullOrWhiteSpace([string]$displayNameProp.Value)) {
                continue
            }
            if ([string]$displayNameProp.Value -ne $script:ExpectedDisplayName) {
                continue
            }
            $installProp = $props.PSObject.Properties['InstallLocation']
            $uninstallProp = $props.PSObject.Properties['UninstallString']
            $versionProp = $props.PSObject.Properties['DisplayVersion']
            return [pscustomobject]@{
                displayName = [string]$displayNameProp.Value
                installLocation = $(if ($null -ne $installProp -and $null -ne $installProp.Value) { [string]$installProp.Value } else { '' })
                uninstallString = $(if ($null -ne $uninstallProp -and $null -ne $uninstallProp.Value) { [string]$uninstallProp.Value } else { '' })
                displayVersion = $(if ($null -ne $versionProp -and $null -ne $versionProp.Value) { [string]$versionProp.Value } else { '' })
                keyPath = $key.PSPath
            }
        }
    }
    return $null
}

function Assert-RegistryEntryMatchesInstall {
    param(
        [Parameter(Mandatory = $true)][string]$InstallFull,
        [string]$SnapshotPath
    )
    $entry = Get-RegistryUninstallEntry -SnapshotPath $SnapshotPath
    if ($null -eq $entry) {
        throw "未找到注册表卸载项（DisplayName=$($script:ExpectedDisplayName)），拒绝卸载旧安装。"
    }
    if ([string]$entry.displayName -ne $script:ExpectedDisplayName) {
        throw "注册表 DisplayName 不匹配：$($entry.displayName) != $($script:ExpectedDisplayName)"
    }
    $registryInstall = Get-NormalizedRegistryPath -Value ([string]$entry.installLocation)
    if ($registryInstall -ine $InstallFull) {
        throw "注册表 InstallLocation 未精确指向目标旧安装目录：$($entry.installLocation) != $InstallFull"
    }
    $registryUninstall = Get-NormalizedRegistryPath -Value ([string]$entry.uninstallString)
    $expectedUninstall = Join-Path -Path $InstallFull -ChildPath 'uninstall.exe'
    if ($registryUninstall -ine $expectedUninstall) {
        throw "注册表 UninstallString 未指向目标旧安装目录卸载程序：$($entry.uninstallString) != $expectedUninstall"
    }
    return $entry
}

function Get-LegacyShortcuts {
    param(
        [string[]]$Directories,
        [Parameter(Mandatory = $true)][string]$InstallFull
    )
    $results = New-Object System.Collections.ArrayList
    $wsh = $null
    try {
        $wsh = New-Object -ComObject WScript.Shell
    } catch {
        throw "无法创建 WScript.Shell 读取快捷方式：$($_.Exception.Message)"
    }
    $installNormalized = Get-ComparablePath -Path $InstallFull
    foreach ($directory in $Directories) {
        if ([string]::IsNullOrWhiteSpace($directory)) {
            continue
        }
        if (-not (Test-Path -LiteralPath $directory -PathType Container)) {
            continue
        }
        $shortcuts = @(Get-ChildItem -LiteralPath $directory -Recurse -File -Force -ErrorAction SilentlyContinue |
            Where-Object { $_.Extension -ieq '.lnk' })
        foreach ($lnk in $shortcuts) {
            $target = ''
            $workingDirectory = ''
            try {
                $shortcut = $wsh.CreateShortcut($lnk.FullName)
                $target = [string]$shortcut.TargetPath
                $workingDirectory = [string]$shortcut.WorkingDirectory
            } catch {
                $target = ''
                $workingDirectory = ''
            }
            $nameMatches = ($lnk.BaseName -like '*基金阶梯账本*') -or ($lnk.BaseName -like '*fund-boll-ledger*')
            $targetInInstall = $false
            if (-not [string]::IsNullOrWhiteSpace($target)) {
                try {
                    $targetNormalized = Get-ComparablePath -Path $target
                    if ($targetNormalized -ieq $installNormalized -or (Test-PathContains -Parent $installNormalized -Child $targetNormalized)) {
                        $targetInInstall = $true
                    }
                } catch {
                    $targetInInstall = $false
                }
            }
            $classification = 'other'
            if ($nameMatches -and $targetInInstall) {
                $classification = 'project'
            } elseif ($nameMatches -or $targetInInstall) {
                $classification = 'unknown'
            }
            if ($classification -eq 'other') {
                continue
            }
            [void]$results.Add([pscustomobject]@{
                path = $lnk.FullName
                name = $lnk.Name
                target = $target
                workingDirectory = $workingDirectory
                classification = $classification
            })
        }
    }
    return @($results.ToArray())
}

function Invoke-UninstallerProcess {
    param(
        [Parameter(Mandatory = $true)][string]$UninstallerPath,
        [Parameter(Mandatory = $true)][string]$Arguments,
        [Parameter(Mandatory = $true)][string]$WorkingDirectory,
        [Parameter(Mandatory = $true)][int]$TimeoutSeconds
    )
    $startInfo = New-Object System.Diagnostics.ProcessStartInfo
    if ($UninstallerPath -match '\.(cmd|bat)$') {
        $startInfo.FileName = $env:ComSpec
        $startInfo.Arguments = '/d /c ""' + $UninstallerPath + '" ' + $Arguments + '"'
    } elseif ($UninstallerPath -match '\.ps1$') {
        $startInfo.FileName = 'powershell.exe'
        $startInfo.Arguments = '-NoProfile -File "' + $UninstallerPath + '" ' + $Arguments
    } else {
        $startInfo.FileName = $UninstallerPath
        $startInfo.Arguments = $Arguments
    }
    $startInfo.WorkingDirectory = $WorkingDirectory
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true

    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = $startInfo
    $started = $process.Start()
    if (-not $started) {
        throw "无法启动卸载程序：$UninstallerPath"
    }
    $stdoutTask = $process.StandardOutput.ReadToEndAsync()
    $stderrTask = $process.StandardError.ReadToEndAsync()
    $timedOut = $false
    $completed = $process.WaitForExit($TimeoutSeconds * 1000)
    if (-not $completed) {
        $timedOut = $true
        try { $process.Kill() } catch { }
    } else {
        $process.WaitForExit()
    }
    $exitCode = $null
    if (-not $timedOut) {
        $exitCode = $process.ExitCode
    }
    $stdout = ''
    $stderr = ''
    try { $stdout = $stdoutTask.GetAwaiter().GetResult() } catch { $stdout = '' }
    try { $stderr = $stderrTask.GetAwaiter().GetResult() } catch { $stderr = '' }
    $process.Dispose()
    return [pscustomobject]@{
        exitCode = $exitCode
        timedOut = $timedOut
        stdout = $stdout
        stderr = $stderr
    }
}

function Invoke-SettleWait {
    param(
        [Parameter(Mandatory = $true)][string]$InstallFull,
        [string]$RegistrySnapshotPath,
        [int]$MaxWaitSeconds = 15
    )
    $deadline = (Get-Date).AddSeconds($MaxWaitSeconds)
    while ((Get-Date) -lt $deadline) {
        $exists = Test-Path -LiteralPath $InstallFull -PathType Container
        $entry = $null
        try { $entry = Get-RegistryUninstallEntry -SnapshotPath $RegistrySnapshotPath } catch { $entry = $null }
        if (-not $exists -and $null -eq $entry) {
            return
        }
        Start-Sleep -Milliseconds 500
    }
}

try {
    if (-not [bool]$ConfirmLegacyRemoval) {
        throw '旧安装清理必须显式传入 -ConfirmLegacyRemoval。'
    }
    $installFull = Get-ComparablePath -Path $InstallPath
    Assert-AllowedLegacyInstallPath -InstallFull $installFull

    Write-Log "校验旧安装目录：$installFull"
    $inventory = @(Get-LegacyInstallInventory -InstallFull $installFull)
    $uninstallerFull = Join-Path -Path $installFull -ChildPath 'uninstall.exe'
    $inventoryNames = @($inventory | ForEach-Object { $_.name })
    if ($inventoryNames -notcontains 'uninstall.exe') {
        throw "旧安装目录缺少 uninstall.exe，拒绝清理：$installFull"
    }
    $uninstallerInfo = Get-ValidatedUninstallerInfo -Path $uninstallerFull
    Write-Log "卸载程序校验通过：size=$($uninstallerInfo.size) sha256=$($uninstallerInfo.sha256) isPe=$($uninstallerInfo.isPe) versionReadable=$($uninstallerInfo.versionReadable)"

    $registryBefore = Assert-RegistryEntryMatchesInstall -InstallFull $installFull -SnapshotPath $RegistrySnapshotPath
    Write-Log "注册表卸载项校验通过：DisplayName=$($registryBefore.displayName) InstallLocation=$($registryBefore.installLocation) UninstallString=$($registryBefore.uninstallString) DisplayVersion=$($registryBefore.displayVersion)"

    $processPaths = @($installFull) + @($script:ProjectProfilePaths)
    Assert-NoRunningProcess -Names $ProcessNames -ProfilePaths $processPaths -SnapshotPath $ProcessSnapshotPath

    if (-not [string]::IsNullOrWhiteSpace($TestUninstallerPath)) {
        $testUninstallerFull = Get-FullPath -Path $TestUninstallerPath
        if (-not (Test-UnderTestRoot -PathFull $testUninstallerFull)) {
            throw "测试卸载程序注入仅允许 D:\fund-boll-ledger-data\tmp 下路径：$TestUninstallerPath"
        }
        if (-not (Test-UnderTestRoot -PathFull $installFull)) {
            throw "使用测试卸载程序注入时，-InstallPath 也必须位于 D:\fund-boll-ledger-data\tmp 下：$installFull"
        }
        if (-not (Test-Path -LiteralPath $testUninstallerFull -PathType Leaf)) {
            throw "测试卸载程序不存在：$TestUninstallerPath"
        }
        $executedUninstaller = $testUninstallerFull
    } else {
        $executedUninstaller = $uninstallerFull
    }

    if ($null -eq $ShortcutDirectories -or @($ShortcutDirectories).Count -eq 0) {
        $ShortcutDirectories = @(
            [Environment]::GetFolderPath('Desktop'),
            [Environment]::GetFolderPath('Programs'),
            'C:\Users\Public\Desktop',
            'C:\ProgramData\Microsoft\Windows\Start Menu\Programs'
        ) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }
    }
    $shortcutsBefore = @(Get-LegacyShortcuts -Directories $ShortcutDirectories -InstallFull $installFull)
    $projectShortcuts = @($shortcutsBefore | Where-Object { $_.classification -eq 'project' })
    $unknownShortcuts = @($shortcutsBefore | Where-Object { $_.classification -eq 'unknown' })
    Write-Log "快捷方式检查：项目快捷方式=$($projectShortcuts.Count)，未知归属=$($unknownShortcuts.Count)"

    Write-Log "执行静默卸载：$executedUninstaller /S"
    $uninstallResult = Invoke-UninstallerProcess -UninstallerPath $executedUninstaller -Arguments '/S' -WorkingDirectory $installFull -TimeoutSeconds $UninstallTimeoutSeconds
    if ($uninstallResult.timedOut) {
        throw "卸载程序在 $UninstallTimeoutSeconds 秒内未退出，清理失败。"
    }
    Write-Log "卸载程序已退出：exitCode=$($uninstallResult.exitCode)"
    Invoke-SettleWait -InstallFull $installFull -RegistrySnapshotPath $RegistrySnapshotPath -MaxWaitSeconds $PostUninstallSettleSeconds

    $residualRemoved = New-Object System.Collections.ArrayList
    $unknownResidual = New-Object System.Collections.ArrayList
    if (Test-Path -LiteralPath $installFull -PathType Container) {
        Assert-NoReparsePoints -InstallFull $installFull
        $entries = @(Get-ChildItem -LiteralPath $installFull -Force -ErrorAction Stop)
        foreach ($entry in $entries) {
            if ($entry.PSIsContainer) {
                [void]$unknownResidual.Add($entry.Name + '\')
                continue
            }
            $isKnown = $false
            foreach ($known in $script:KnownFiles) {
                if ($entry.Name -ieq $known) {
                    $isKnown = $true
                    break
                }
            }
            if ($isKnown) {
                Remove-Item -LiteralPath $entry.FullName -Force -ErrorAction Stop
                [void]$residualRemoved.Add($entry.Name)
            } else {
                [void]$unknownResidual.Add($entry.Name)
            }
        }
        $remainingEntries = @(Get-ChildItem -LiteralPath $installFull -Force -ErrorAction SilentlyContinue)
        if ($remainingEntries.Count -eq 0) {
            Remove-Item -LiteralPath $installFull -Force -ErrorAction Stop
        }
    }

    $removedShortcuts = New-Object System.Collections.ArrayList
    $shortcutsAfter = @(Get-LegacyShortcuts -Directories $ShortcutDirectories -InstallFull $installFull)
    foreach ($shortcut in @($shortcutsAfter | Where-Object { $_.classification -eq 'project' })) {
        Remove-Item -LiteralPath $shortcut.path -Force -ErrorAction Stop
        [void]$removedShortcuts.Add($shortcut.path)
    }
    $preservedShortcuts = @($shortcutsAfter | Where-Object { $_.classification -ne 'project' })

    $finalRegistry = Get-RegistryUninstallEntry -SnapshotPath $RegistrySnapshotPath
    $registryRemoved = ($null -eq $finalRegistry)
    $finalDirExists = Test-Path -LiteralPath $installFull
    $remainingProjectShortcuts = @(Get-LegacyShortcuts -Directories $ShortcutDirectories -InstallFull $installFull | Where-Object { $_.classification -eq 'project' })

    $result = 'CLEANED'
    if (-not $registryRemoved -or $finalDirExists -or $remainingProjectShortcuts.Count -gt 0 -or [int]$uninstallResult.exitCode -ne 0) {
        $result = 'PARTIAL'
    }

    $summary = [ordered]@{
        action = 'CleanupLegacyInstall'
        result = $result
        installPath = $installFull
        before = [ordered]@{
            files = @($inventory)
            fileCount = $inventory.Count
            totalBytes = [int64](($inventory | Measure-Object -Property size -Sum).Sum)
        }
        uninstaller = [ordered]@{
            path = $executedUninstaller
            size = $uninstallerInfo.size
            sha256 = $uninstallerInfo.sha256
            isPe = $uninstallerInfo.isPe
            versionReadable = $uninstallerInfo.versionReadable
            fileDescription = $uninstallerInfo.fileDescription
            productName = $uninstallerInfo.productName
            fileVersion = $uninstallerInfo.fileVersion
            exitCode = $uninstallResult.exitCode
            timedOut = $uninstallResult.timedOut
        }
        registry = [ordered]@{
            before = [ordered]@{
                displayName = $registryBefore.displayName
                installLocation = $registryBefore.installLocation
                uninstallString = $registryBefore.uninstallString
                displayVersion = $registryBefore.displayVersion
                keyPath = $registryBefore.keyPath
            }
            removedAfterUninstall = $registryRemoved
            residual = $(if ($null -eq $finalRegistry) { $null } else { [ordered]@{
                displayName = $finalRegistry.displayName
                installLocation = $finalRegistry.installLocation
                uninstallString = $finalRegistry.uninstallString
                keyPath = $finalRegistry.keyPath
            } })
        }
        shortcuts = [ordered]@{
            checkedDirectories = @($ShortcutDirectories)
            projectMatched = @($projectShortcuts | ForEach-Object { [ordered]@{ path = $_.path; target = $_.target } })
            removed = @($removedShortcuts.ToArray())
            preserved = @($preservedShortcuts | ForEach-Object { [ordered]@{ path = $_.path; target = $_.target; classification = $_.classification } })
        }
        after = [ordered]@{
            installDirExists = $finalDirExists
            residualKnownFilesRemoved = @($residualRemoved.ToArray())
            residualUnknown = @($unknownResidual.ToArray())
        }
    }
    Write-Output ($summary | ConvertTo-Json -Depth 10)
    if ($result -ne 'CLEANED') {
        [Console]::Error.WriteLine("[cleanup-windows-legacy-install] ERROR: 清理未完成，result=$result（exitCode=$($uninstallResult.exitCode) dirExists=$finalDirExists registryRemoved=$registryRemoved 剩余项目快捷方式=$($remainingProjectShortcuts.Count) 未知残留=$($unknownResidual -join ',')）")
        exit 1
    }
    exit 0
} catch {
    [Console]::Error.WriteLine("[cleanup-windows-legacy-install] ERROR: " + $_.Exception.Message)
    exit 1
}
