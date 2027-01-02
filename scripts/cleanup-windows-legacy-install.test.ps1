Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$scriptPath = Join-Path $PSScriptRoot 'cleanup-windows-legacy-install.ps1'
if (-not (Test-Path -LiteralPath $scriptPath -PathType Leaf)) {
    throw "旧安装清理脚本不存在：$scriptPath"
}

$tempBase = 'D:\fund-boll-ledger-data\tmp\batch30'
$tempRoot = Join-Path $tempBase ('cleanup-test-' + [guid]::NewGuid().ToString('N'))
if (-not (Test-Path -LiteralPath 'D:\fund-boll-ledger-data\tmp' -PathType Container)) {
    [void][System.IO.Directory]::CreateDirectory('D:\fund-boll-ledger-data\tmp')
}
[void][System.IO.Directory]::CreateDirectory($tempRoot)

$script:Passed = 0
$script:Failed = 0
$script:EmptyProcessSnapshot = Join-Path $tempRoot 'empty-processes.json'

function Write-CaseLog {
    param([string]$Message)
    Write-Host "[cleanup-test] $Message"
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

function Invoke-CleanupScript {
    param([Parameter(Mandatory = $true)][string[]]$ScriptArguments)
    $display = $ScriptArguments -join ' '
    Write-CaseLog "  run: cleanup-windows-legacy-install.ps1 $display"
    $previousErrorAction = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = & powershell.exe -NoProfile -File $scriptPath @ScriptArguments 2>&1 | Out-String
        $exitCode = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previousErrorAction
    }
    return [pscustomobject]@{
        ExitCode = $exitCode
        Output = $output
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

function New-FakePeFile {
    param([Parameter(Mandatory = $true)][string]$Path)
    $bytes = New-Object byte[] 512
    $bytes[0] = 0x4D
    $bytes[1] = 0x5A
    [System.BitConverter]::GetBytes([int]0x80).CopyTo($bytes, 0x3C)
    $bytes[0x80] = 0x50
    $bytes[0x81] = 0x45
    $bytes[0x82] = 0x00
    $bytes[0x83] = 0x00
    [System.IO.File]::WriteAllBytes($Path, $bytes)
}

function New-LegacyFixture {
    param(
        [Parameter(Mandatory = $true)][string]$CaseName,
        [switch]$WithUnknownFile,
        [switch]$WithShortcuts,
        [switch]$WithJunction
    )
    $caseDir = Join-Path $tempRoot $CaseName
    $install = Join-Path $caseDir 'install'
    [void][System.IO.Directory]::CreateDirectory($install)
    New-FakePeFile -Path (Join-Path $install 'uninstall.exe')
    [System.IO.File]::WriteAllBytes((Join-Path $install 'fund-boll-ledger.exe'), [byte[]](1..128))
    if ($WithUnknownFile) {
        [System.IO.File]::WriteAllText((Join-Path $install 'unknown-file.txt'), 'do-not-delete')
    }
    if ($WithJunction) {
        $junctionTarget = Join-Path $caseDir 'junction-target'
        [void][System.IO.Directory]::CreateDirectory($junctionTarget)
        [System.IO.File]::WriteAllText((Join-Path $junctionTarget 'inside.txt'), 'junction-target')
        $null = & cmd.exe /c mklink /J (Join-Path $install 'junction-link') $junctionTarget 2>&1
    }

    $registrySnapshot = Join-Path $caseDir 'registry.json'
    Write-JsonFile -Path $registrySnapshot -Value ([ordered]@{
        displayName = '基金阶梯账本'
        installLocation = '"' + $install + '"'
        uninstallString = '"' + (Join-Path $install 'uninstall.exe') + '"'
        displayVersion = '0.3.0'
    })

    $fakeUninstaller = Join-Path $caseDir 'fake-uninstall.cmd'
    $cmdLines = @(
        '@echo off',
        'if exist "%~dp0install\fund-boll-ledger.exe" del /f /q "%~dp0install\fund-boll-ledger.exe"',
        'if exist "%~dp0registry.json" del /f /q "%~dp0registry.json"',
        'exit /b 0'
    )
    [System.IO.File]::WriteAllText($fakeUninstaller, ($cmdLines -join "`r`n"), [System.Text.Encoding]::ASCII)

    $shortcutDir = Join-Path $caseDir 'shortcuts'
    [void][System.IO.Directory]::CreateDirectory($shortcutDir)
    if ($WithShortcuts) {
        $wsh = New-Object -ComObject WScript.Shell
        $projectShortcut = $wsh.CreateShortcut((Join-Path $shortcutDir '基金阶梯账本.lnk'))
        $projectShortcut.TargetPath = (Join-Path $install 'fund-boll-ledger.exe')
        $projectShortcut.WorkingDirectory = $install
        $projectShortcut.Save()
        $decoyShortcut = $wsh.CreateShortcut((Join-Path $shortcutDir '基金阶梯账本-其他.lnk'))
        $decoyShortcut.TargetPath = (Join-Path $caseDir 'other-app.exe')
        $decoyShortcut.Save()
        $otherShortcut = $wsh.CreateShortcut((Join-Path $shortcutDir 'unrelated.lnk'))
        $otherShortcut.TargetPath = (Join-Path $caseDir 'unrelated.exe')
        $otherShortcut.Save()
    }

    return [pscustomobject]@{
        CaseDir = $caseDir
        Install = $install
        RegistrySnapshot = $registrySnapshot
        FakeUninstaller = $fakeUninstaller
        ShortcutDir = $shortcutDir
    }
}

function Get-DirectoryFileNames {
    param([Parameter(Mandatory = $true)][string]$Root)
    if (-not (Test-Path -LiteralPath $Root -PathType Container)) {
        return @()
    }
    return @(Get-ChildItem -LiteralPath $Root -Recurse -Force -ErrorAction Stop | ForEach-Object { $_.FullName.Substring($Root.Length).TrimStart('\') } | Sort-Object)
}

try {
    Write-JsonFile -Path $script:EmptyProcessSnapshot -Value ([ordered]@{ processes = @() })

    Invoke-TestCase -Name '缺少 -ConfirmLegacyRemoval 时拒绝且不修改夹具' -Body {
        $fixture = New-LegacyFixture -CaseName 'needs-confirm'
        $before = Get-DirectoryFileNames -Root $fixture.Install

        $result = Invoke-CleanupScript -ScriptArguments @(
            '-InstallPath', $fixture.Install,
            '-RegistrySnapshotPath', $fixture.RegistrySnapshot,
            '-ProcessSnapshotPath', $script:EmptyProcessSnapshot,
            '-TestUninstallerPath', $fixture.FakeUninstaller
        )
        Assert-True ($result.ExitCode -ne 0) '缺少确认必须非零退出'
        Assert-True ($result.Output -match 'ConfirmLegacyRemoval') "应输出确认原因：$($result.Output)"
        Assert-Equal ($before -join '|') ((Get-DirectoryFileNames -Root $fixture.Install) -join '|') '未确认不得删除夹具文件'
        Assert-True (Test-Path -LiteralPath $fixture.RegistrySnapshot) '未确认不得删除注册表快照'
    }

    Invoke-TestCase -Name '共享 tauri、AppData 父目录与其他目录路径均拒绝' -Body {
        $tauriPath = 'C:\Users\Jerry\AppData\Local\tauri'
        $tauriCountBefore = @(Get-ChildItem -LiteralPath $tauriPath -Recurse -File -Force -ErrorAction SilentlyContinue).Count
        $resultTauri = Invoke-CleanupScript -ScriptArguments @(
            '-ConfirmLegacyRemoval',
            '-InstallPath', $tauriPath,
            '-ProcessSnapshotPath', $script:EmptyProcessSnapshot
        )
        Assert-True ($resultTauri.ExitCode -ne 0) '共享 tauri 路径必须非零退出'
        Assert-True ($resultTauri.Output -match 'tauri') "应明确拒绝 tauri：$($resultTauri.Output)"
        $tauriCountAfter = @(Get-ChildItem -LiteralPath $tauriPath -Recurse -File -Force -ErrorAction SilentlyContinue).Count
        Assert-Equal $tauriCountBefore $tauriCountAfter '共享 tauri 目录文件数不得变化'

        $resultAppData = Invoke-CleanupScript -ScriptArguments @(
            '-ConfirmLegacyRemoval',
            '-InstallPath', 'C:\Users\Jerry\AppData\Local',
            '-ProcessSnapshotPath', $script:EmptyProcessSnapshot
        )
        Assert-True ($resultAppData.ExitCode -ne 0) 'AppData 父目录必须非零退出'

        $resultOther = Invoke-CleanupScript -ScriptArguments @(
            '-ConfirmLegacyRemoval',
            '-InstallPath', 'C:\Users\Jerry\AppData\Local\some-other-app',
            '-ProcessSnapshotPath', $script:EmptyProcessSnapshot
        )
        Assert-True ($resultOther.ExitCode -ne 0) '其他目录必须非零退出'
    }

    Invoke-TestCase -Name '目录含清单外文件时拒绝并报告 UNKNOWN' -Body {
        $fixture = New-LegacyFixture -CaseName 'unknown-file' -WithUnknownFile
        $before = Get-DirectoryFileNames -Root $fixture.Install

        $result = Invoke-CleanupScript -ScriptArguments @(
            '-ConfirmLegacyRemoval',
            '-InstallPath', $fixture.Install,
            '-RegistrySnapshotPath', $fixture.RegistrySnapshot,
            '-ProcessSnapshotPath', $script:EmptyProcessSnapshot,
            '-TestUninstallerPath', $fixture.FakeUninstaller
        )
        Assert-True ($result.ExitCode -ne 0) '未知文件必须非零退出'
        Assert-True ($result.Output -match 'UNKNOWN') "应报告 UNKNOWN：$($result.Output)"
        Assert-Equal ($before -join '|') ((Get-DirectoryFileNames -Root $fixture.Install) -join '|') '未知文件场景不得删除任何夹具文件'
        Assert-True (Test-Path -LiteralPath $fixture.RegistrySnapshot) '未知文件场景不得删除注册表快照'
    }

    Invoke-TestCase -Name '注册表 InstallLocation 不匹配或缺失时拒绝' -Body {
        $fixture = New-LegacyFixture -CaseName 'registry-mismatch'
        $before = Get-DirectoryFileNames -Root $fixture.Install
        $mismatchSnapshot = Join-Path $fixture.CaseDir 'registry-mismatch.json'
        Write-JsonFile -Path $mismatchSnapshot -Value ([ordered]@{
            displayName = '基金阶梯账本'
            installLocation = '"C:\Users\Jerry\AppData\Local\other-location"'
            uninstallString = '"' + (Join-Path $fixture.Install 'uninstall.exe') + '"'
            displayVersion = '0.3.0'
        })

        $result1 = Invoke-CleanupScript -ScriptArguments @(
            '-ConfirmLegacyRemoval',
            '-InstallPath', $fixture.Install,
            '-RegistrySnapshotPath', $mismatchSnapshot,
            '-ProcessSnapshotPath', $script:EmptyProcessSnapshot,
            '-TestUninstallerPath', $fixture.FakeUninstaller
        )
        Assert-True ($result1.ExitCode -ne 0) 'InstallLocation 不匹配必须非零退出'
        Assert-True ($result1.Output -match 'InstallLocation') "应输出 InstallLocation 原因：$($result1.Output)"

        $missingRegistrySnapshot = Join-Path $fixture.CaseDir 'registry-missing.json'
        $result2 = Invoke-CleanupScript -ScriptArguments @(
            '-ConfirmLegacyRemoval',
            '-InstallPath', $fixture.Install,
            '-RegistrySnapshotPath', $missingRegistrySnapshot,
            '-ProcessSnapshotPath', $script:EmptyProcessSnapshot,
            '-TestUninstallerPath', $fixture.FakeUninstaller
        )
        Assert-True ($result2.ExitCode -ne 0) '注册表缺失必须非零退出'
        Assert-Equal ($before -join '|') ((Get-DirectoryFileNames -Root $fixture.Install) -join '|') '注册表校验失败不得删除夹具文件'
        Assert-True (Test-Path -LiteralPath $fixture.RegistrySnapshot) '注册表校验失败不得删除注册表快照'
    }

    Invoke-TestCase -Name '进程保护：fund-boll-ledger 或引用 profile 的 WebView2 运行时拒绝' -Body {
        $fixture = New-LegacyFixture -CaseName 'process-guard'
        $before = Get-DirectoryFileNames -Root $fixture.Install

        $nameSnapshot = Join-Path $fixture.CaseDir 'processes-by-name.json'
        Write-JsonFile -Path $nameSnapshot -Value ([ordered]@{ processes = @([ordered]@{
            name = 'fund-boll-ledger.exe'
            processId = 5001
            parentProcessId = 1000
            commandLine = 'fund-boll-ledger.exe'
        }) })
        $result1 = Invoke-CleanupScript -ScriptArguments @(
            '-ConfirmLegacyRemoval',
            '-InstallPath', $fixture.Install,
            '-RegistrySnapshotPath', $fixture.RegistrySnapshot,
            '-ProcessSnapshotPath', $nameSnapshot,
            '-TestUninstallerPath', $fixture.FakeUninstaller
        )
        Assert-True ($result1.ExitCode -ne 0) '进程名运行中必须非零退出'
        Assert-True ($result1.Output -match 'fund-boll-ledger') "应输出进程原因：$($result1.Output)"

        $webviewSnapshot = Join-Path $fixture.CaseDir 'processes-webview.json'
        Write-JsonFile -Path $webviewSnapshot -Value ([ordered]@{ processes = @([ordered]@{
            name = 'msedgewebview2.exe'
            processId = 5002
            parentProcessId = 1000
            commandLine = '"C:\Program Files (x86)\Microsoft\EdgeWebView\Application\msedgewebview2.exe" --user-data-dir="D:/fund-boll-ledger-data/app-data/com.just2512.fundbollledger" --embedded-browser-webview=1'
        }) })
        $result2 = Invoke-CleanupScript -ScriptArguments @(
            '-ConfirmLegacyRemoval',
            '-InstallPath', $fixture.Install,
            '-RegistrySnapshotPath', $fixture.RegistrySnapshot,
            '-ProcessSnapshotPath', $webviewSnapshot,
            '-TestUninstallerPath', $fixture.FakeUninstaller
        )
        Assert-True ($result2.ExitCode -ne 0) 'WebView2 引用 D profile 必须非零退出'
        Assert-True ($result2.Output -match 'profile') "应输出 profile 原因：$($result2.Output)"
        Assert-Equal ($before -join '|') ((Get-DirectoryFileNames -Root $fixture.Install) -join '|') '进程保护拒绝不得删除夹具文件'
        Assert-True (Test-Path -LiteralPath $fixture.RegistrySnapshot) '进程保护拒绝不得删除注册表快照'
    }

    Invoke-TestCase -Name '卸载程序非 PE 且无版本信息时拒绝' -Body {
        $fixture = New-LegacyFixture -CaseName 'invalid-uninstaller'
        [System.IO.File]::WriteAllText((Join-Path $fixture.Install 'uninstall.exe'), 'not a portable executable')
        $before = Get-DirectoryFileNames -Root $fixture.Install

        $result = Invoke-CleanupScript -ScriptArguments @(
            '-ConfirmLegacyRemoval',
            '-InstallPath', $fixture.Install,
            '-RegistrySnapshotPath', $fixture.RegistrySnapshot,
            '-ProcessSnapshotPath', $script:EmptyProcessSnapshot,
            '-TestUninstallerPath', $fixture.FakeUninstaller
        )
        Assert-True ($result.ExitCode -ne 0) '无效卸载程序必须非零退出'
        Assert-True ($result.Output -match '卸载程序') "应输出卸载程序校验原因：$($result.Output)"
        Assert-Equal ($before -join '|') ((Get-DirectoryFileNames -Root $fixture.Install) -join '|') '无效卸载程序场景不得删除夹具文件'
    }

    Invoke-TestCase -Name '重解析点（junction）存在时拒绝' -Body {
        $fixture = New-LegacyFixture -CaseName 'reparse-point' -WithJunction
        $junctionPath = Join-Path $fixture.Install 'junction-link'
        if (-not (Test-Path -LiteralPath $junctionPath)) {
            Write-CaseLog '  SKIP: 当前环境无法创建 junction，跳过重解析点用例'
            return
        }
        $before = Get-DirectoryFileNames -Root $fixture.Install

        $result = Invoke-CleanupScript -ScriptArguments @(
            '-ConfirmLegacyRemoval',
            '-InstallPath', $fixture.Install,
            '-RegistrySnapshotPath', $fixture.RegistrySnapshot,
            '-ProcessSnapshotPath', $script:EmptyProcessSnapshot,
            '-TestUninstallerPath', $fixture.FakeUninstaller
        )
        Assert-True ($result.ExitCode -ne 0) '重解析点必须非零退出'
        Assert-True ($result.Output -match '重解析点') "应输出重解析点原因：$($result.Output)"
        Assert-Equal ($before -join '|') ((Get-DirectoryFileNames -Root $fixture.Install) -join '|') '重解析点拒绝不得删除夹具文件'
        $null = & cmd.exe /c rmdir $junctionPath 2>&1
    }

    Invoke-TestCase -Name '正常清理注入夹具：卸载、删除已知残留与项目快捷方式、保留未知归属' -Body {
        $fixture = New-LegacyFixture -CaseName 'success-fixture' -WithShortcuts

        $result = Invoke-CleanupScript -ScriptArguments @(
            '-ConfirmLegacyRemoval',
            '-InstallPath', $fixture.Install,
            '-RegistrySnapshotPath', $fixture.RegistrySnapshot,
            '-ProcessSnapshotPath', $script:EmptyProcessSnapshot,
            '-ShortcutDirectories', $fixture.ShortcutDir,
            '-TestUninstallerPath', $fixture.FakeUninstaller,
            '-PostUninstallSettleSeconds', '1'
        )
        Assert-Equal 0 $result.ExitCode "夹具清理应成功：$($result.Output)"
        Assert-True ($result.Output -match '"result":\s*"CLEANED"') "输出应标记 CLEANED：$($result.Output)"
        Assert-True (-not (Test-Path -LiteralPath $fixture.Install)) '注入旧安装目录应被删除'
        Assert-True (-not (Test-Path -LiteralPath $fixture.RegistrySnapshot)) '夹具模拟注册表卸载项应已移除'
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $fixture.ShortcutDir '基金阶梯账本.lnk'))) '项目快捷方式应被清理'
        Assert-True (Test-Path -LiteralPath (Join-Path $fixture.ShortcutDir '基金阶梯账本-其他.lnk')) '未知归属快捷方式应保留'
        Assert-True (Test-Path -LiteralPath (Join-Path $fixture.ShortcutDir 'unrelated.lnk')) '无关快捷方式应保留'
        Assert-True ($result.Output -match 'uninstall\.exe') "应记录残留卸载程序清理：$($result.Output)"
    }
} finally {
    if (Test-Path -LiteralPath $tempRoot) {
        Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}

Write-Host "[cleanup-test] 结果：通过=$($script:Passed)，失败=$($script:Failed)"
if ($script:Failed -gt 0) {
    exit 1
}
exit 0
