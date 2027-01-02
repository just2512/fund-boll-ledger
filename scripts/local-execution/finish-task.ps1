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
    [switch]$PurgeCargoTarget,
    [string]$Result = '',
    [int]$GhTimeoutSeconds = 15,
    [int]$FetchTimeoutSeconds = 30
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'storage-guard.ps1')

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
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $wtLines = @(& git -C $RepoRoot worktree list --porcelain 2>$null)
    } catch {
        $wtLines = @()
    } finally {
        $ErrorActionPreference = $previous
    }
    foreach ($line in $wtLines) {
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

function Convert-CimCreationDateToUtcTicks([object]$Value) {
    if ($null -eq $Value) { return $null }
    try {
        if ($Value -is [datetime]) { return ([datetime]$Value).ToUniversalTime().Ticks.ToString() }
        return ([Management.ManagementDateTimeConverter]::ToDateTime([string]$Value)).ToUniversalTime().Ticks.ToString()
    } catch { return $null }
}

function Get-CimProcessLookup([int]$ProcessId) {
    try {
        $rows = @(Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $ProcessId" -ErrorAction Stop)
    } catch {
        return [pscustomobject]@{ Status = 'query_failed'; Reason = "Win32_Process query failed: $($_.Exception.Message)"; Identity = $null }
    }
    $cim = $null
    foreach ($row in $rows) { if ($null -ne $row) { $cim = $row; break } }
    if ($null -eq $cim) {
        return [pscustomobject]@{ Status = 'not_found'; Reason = "Win32_Process confirmed pid=$ProcessId absent"; Identity = $null }
    }
    $exePath = $null
    if ($cim.ExecutablePath) { $exePath = [string]$cim.ExecutablePath }
    $processName = $null
    if ($cim.Name) { $processName = [IO.Path]::GetFileNameWithoutExtension([string]$cim.Name) }
    $startTicks = Convert-CimCreationDateToUtcTicks $cim.CreationDate
    return [pscustomobject]@{
        Status = 'found'; Reason = ''
        Identity = [pscustomobject]@{ Pid = $ProcessId; CreationTimeUtcTicks = $startTicks; ProcessName = $processName; ExecutablePath = $exePath }
    }
}

function Get-ProcessIdentityProbe([int]$ProcessId) {
    $process = $null
    $processStatus = 'found'
    $processReason = ''
    try {
        $process = Get-Process -Id $ProcessId -ErrorAction Stop
    } catch {
        $fqid = ''
        try { $fqid = [string]$_.FullyQualifiedErrorId } catch { $fqid = '' }
        $message = ''
        try { $message = [string]$_.Exception.Message } catch { $message = '' }
        if ($fqid -like 'NoProcessFoundForGivenId*' -or $message -match 'Cannot find a process with the process identifier|No process is associated with the process identifier') {
            $processStatus = 'not_found'
            $processReason = "Get-Process confirmed pid=$ProcessId absent"
        } else {
            $processStatus = 'query_failed'
            $processReason = "Get-Process query failed: $message"
        }
    }
    if ($processStatus -eq 'found') {
        $startTicks = $null
        try { if ($process.StartTime) { $startTicks = $process.StartTime.ToUniversalTime().Ticks.ToString() } } catch { $startTicks = $null }
        $exePath = $null
        try { if ($process.Path) { $exePath = [string]$process.Path } } catch { $exePath = $null }
        $processName = $null
        try { if ($process.ProcessName) { $processName = [string]$process.ProcessName } } catch { $processName = $null }
        if (!$exePath -or !$processName -or !$startTicks) {
            $cimLookup = Get-CimProcessLookup $ProcessId
            if ($cimLookup.Status -eq 'found' -and $null -ne $cimLookup.Identity) {
                if (!$exePath -and $cimLookup.Identity.ExecutablePath) { $exePath = [string]$cimLookup.Identity.ExecutablePath }
                if (!$processName -and $cimLookup.Identity.ProcessName) { $processName = [string]$cimLookup.Identity.ProcessName }
                if (!$startTicks -and $cimLookup.Identity.CreationTimeUtcTicks) { $startTicks = [string]$cimLookup.Identity.CreationTimeUtcTicks }
            }
        }
        return [pscustomobject]@{
            Status = 'found'; Source = 'Get-Process'; Reason = ''
            Identity = [pscustomobject]@{ Pid = $ProcessId; CreationTimeUtcTicks = $startTicks; ProcessName = $processName; ExecutablePath = $exePath }
        }
    }
    $cimLookup = Get-CimProcessLookup $ProcessId
    if ($cimLookup.Status -eq 'found') {
        return [pscustomobject]@{ Status = 'found'; Source = 'Win32_Process'; Reason = $processReason; Identity = $cimLookup.Identity }
    }
    if ($processStatus -eq 'not_found' -and $cimLookup.Status -eq 'not_found') {
        return [pscustomobject]@{ Status = 'not_found'; Source = 'Get-Process+Win32_Process'; Reason = "pid=$ProcessId absent in Get-Process and Win32_Process"; Identity = $null }
    }
    return [pscustomobject]@{ Status = 'query_failed'; Source = 'Get-Process+Win32_Process'; Reason = "$processReason; $($cimLookup.Reason)"; Identity = $null }
}

function Get-OptionalProperty([object]$Object, [string]$Name) {
    if ($null -eq $Object) { return $null }
    $property = $Object.PSObject.Properties[$Name]
    if ($property) { return $property.Value }
    return $null
}

function Get-ManifestProcessIdentity([object]$Manifest, [string]$Name) {
    return Get-OptionalProperty $Manifest $Name
}

function Get-ProcessLiveness([object]$ProcessId, [object]$ExpectedIdentity) {
    $id = 0
    if ($null -eq $ProcessId -or ![int]::TryParse([string]$ProcessId, [ref]$id) -or $id -le 0) {
        return [pscustomobject]@{ Alive = $false; Status = 'invalid'; Reason = 'invalid pid'; Pid = $ProcessId }
    }
    $probe = Get-ProcessIdentityProbe $id
    if ($probe.Status -eq 'not_found') {
        return [pscustomobject]@{ Alive = $false; Status = 'dead'; Reason = $probe.Reason; Pid = $id }
    }
    if ($probe.Status -eq 'query_failed') {
        return [pscustomobject]@{ Alive = $true; Status = 'unknown'; Reason = "pid=$id process existence could not be confirmed: $($probe.Reason); preserving UNKNOWN"; Pid = $id }
    }
    $actual = $probe.Identity
    if ($null -eq $actual) {
        return [pscustomobject]@{ Alive = $true; Status = 'unknown'; Reason = "pid=$id identity lookup returned no data; preserving UNKNOWN"; Pid = $id }
    }
    $expectedTicks = [string](Get-OptionalProperty $ExpectedIdentity 'CreationTimeUtcTicks')
    $expectedPath = [string](Get-OptionalProperty $ExpectedIdentity 'ExecutablePath')
    $expectedName = [string](Get-OptionalProperty $ExpectedIdentity 'ProcessName')
    $hasExpectedIdentity = ($null -ne $ExpectedIdentity) -and (![string]::IsNullOrWhiteSpace($expectedTicks) -or ![string]::IsNullOrWhiteSpace($expectedPath) -or ![string]::IsNullOrWhiteSpace($expectedName))
    if (!$hasExpectedIdentity) {
        return [pscustomobject]@{ Alive = $true; Status = 'unknown'; Reason = "pid=$id exists but manifest has no verifiable process identity; preserving UNKNOWN"; Pid = $id; Actual = $actual }
    }
    $actualTicks = [string]$actual.CreationTimeUtcTicks
    if ([string]::IsNullOrWhiteSpace($expectedTicks) -or [string]::IsNullOrWhiteSpace($actualTicks)) {
        return [pscustomobject]@{ Alive = $true; Status = 'unknown'; Reason = "pid=$id creation time unavailable; preserving UNKNOWN"; Pid = $id; Actual = $actual }
    }
    if ($actualTicks -ne $expectedTicks) {
        # Win32_Process CreationDate (CIM) and Get-Process StartTime can differ by a few 100ns ticks.
        $creationTimeMatches = $false
        $expectedLong = [long]0
        $actualLong = [long]0
        if ([long]::TryParse($expectedTicks, [ref]$expectedLong) -and [long]::TryParse($actualTicks, [ref]$actualLong)) {
            $creationTimeMatches = ([Math]::Abs($actualLong - $expectedLong) -le 1000)
        }
        if (!$creationTimeMatches) {
            return [pscustomobject]@{ Alive = $false; Status = 'reused'; Reason = "pid=$id creation time mismatch (expected=$expectedTicks actual=$actualTicks); PID reused by unrelated process"; Pid = $id; Actual = $actual }
        }
    }
    $actualPath = [string]$actual.ExecutablePath
    $actualName = [string]$actual.ProcessName
    if (![string]::IsNullOrWhiteSpace($expectedPath)) {
        if ([string]::IsNullOrWhiteSpace($actualPath)) {
            if (![string]::IsNullOrWhiteSpace($expectedName) -and $actualName -ieq $expectedName) {
                return [pscustomobject]@{ Alive = $true; Status = 'unknown'; Reason = "pid=$id executable path unavailable though process name matched; preserving UNKNOWN"; Pid = $id; Actual = $actual }
            }
            if (![string]::IsNullOrWhiteSpace($expectedName) -and $actualName -ine $expectedName) {
                return [pscustomobject]@{ Alive = $false; Status = 'reused'; Reason = "pid=$id executable name mismatch (expected=$expectedName actual=$actualName); PID reused by unrelated process"; Pid = $id; Actual = $actual }
            }
            return [pscustomobject]@{ Alive = $true; Status = 'unknown'; Reason = "pid=$id executable identity unavailable; preserving UNKNOWN"; Pid = $id; Actual = $actual }
        }
        if ($actualPath -ine $expectedPath) {
            return [pscustomobject]@{ Alive = $false; Status = 'reused'; Reason = "pid=$id executable path mismatch (expected=$expectedPath actual=$actualPath); PID reused by unrelated process"; Pid = $id; Actual = $actual }
        }
        return [pscustomobject]@{ Alive = $true; Status = 'alive'; Reason = "pid=$id identity confirmed (creation time + executable path)"; Pid = $id; Actual = $actual }
    }
    if (![string]::IsNullOrWhiteSpace($expectedName)) {
        if ($actualName -ieq $expectedName) {
            return [pscustomobject]@{ Alive = $true; Status = 'alive'; Reason = "pid=$id identity confirmed (creation time + executable name)"; Pid = $id; Actual = $actual }
        }
        return [pscustomobject]@{ Alive = $false; Status = 'reused'; Reason = "pid=$id executable name mismatch (expected=$expectedName actual=$actualName); PID reused by unrelated process"; Pid = $id; Actual = $actual }
    }
    return [pscustomobject]@{ Alive = $true; Status = 'unknown'; Reason = "pid=$id executable identity missing; preserving UNKNOWN"; Pid = $id; Actual = $actual }
}

function Test-ProcessAlive([object]$ProcessId, [object]$ExpectedIdentity = $null) {
    return [bool](Get-ProcessLiveness -ProcessId $ProcessId -ExpectedIdentity $ExpectedIdentity).Alive
}

function Test-ProcessTreeAlive([object]$ProcessId, [object]$ExpectedIdentity = $null) {
    $rootProbe = Get-ProcessLiveness -ProcessId $ProcessId -ExpectedIdentity $ExpectedIdentity
    if ($rootProbe.Status -eq 'alive' -or $rootProbe.Status -eq 'unknown') { return $true }
    if ($rootProbe.Status -eq 'reused' -or $rootProbe.Status -eq 'invalid') { return $false }
    $rootId = 0
    if (!$rootProbe.Pid -or ![int]::TryParse([string]$rootProbe.Pid, [ref]$rootId) -or $rootId -le 0) { return $false }
    $queue = New-Object System.Collections.Generic.Queue[int]
    $seen = @{}
    $queue.Enqueue($rootId)
    while ($queue.Count -gt 0) {
        $current = $queue.Dequeue()
        if ($seen.ContainsKey($current)) { continue }
        $seen[$current] = $true
        if ($current -ne $rootId) {
            $childProbe = Get-ProcessLiveness -ProcessId $current -ExpectedIdentity $null
            if ($childProbe.Alive) { return $true }
        }
        try {
            foreach ($child in @(Get-CimInstance -ClassName Win32_Process -Filter "ParentProcessId = $current" -ErrorAction Stop)) {
                $childId = [int]$child.ProcessId
                if ($childId -gt 0 -and !$seen.ContainsKey($childId)) { $queue.Enqueue($childId) }
            }
        } catch {
            if ($current -eq $rootId) { return $true }
        }
    }
    return $false
}

function Get-BranchStorageSlug([string]$BranchName) {
    $readable = ($BranchName -replace '[^A-Za-z0-9._-]', '_')
    if (!$readable) { $readable = 'branch' }
    if ($readable.Length -gt 64) { $readable = $readable.Substring(0, 64) }
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $digest = (($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($BranchName)) | ForEach-Object { $_.ToString('x2') }) -join '').Substring(0, 12)
    } finally {
        $sha.Dispose()
    }
    return "$readable-$digest"
}

function Test-CargoTargetInUse([string]$TargetPath) {
    $reasons = @()
    $ownerId = $manifest.OwnerPid
    $ownerIsSelf = ($null -ne $ownerId -and [string]$ownerId -eq [string]$PID)
    $ownerProbe = Get-ProcessLiveness -ProcessId $ownerId -ExpectedIdentity (Get-ManifestProcessIdentity $manifest 'OwnerProcess')
    if (!$ownerIsSelf -and $ownerProbe.Alive) { $reasons += "ownerPid=$ownerId status=$($ownerProbe.Status) reason=$($ownerProbe.Reason)" }
    if ($manifest.PSObject.Properties['ClaudePid']) {
        $claudeId = $manifest.ClaudePid
        if ($null -ne $claudeId -and [string]$claudeId -ne [string]$PID -and (Test-ProcessTreeAlive $claudeId (Get-ManifestProcessIdentity $manifest 'ClaudeProcess'))) { $reasons += "claudePid=$claudeId" }
    }
    if ($manifest.PSObject.Properties['CommandPid']) {
        $commandId = $manifest.CommandPid
        if ($null -ne $commandId -and [string]$commandId -ne [string]$PID -and (Test-ProcessTreeAlive $commandId (Get-ManifestProcessIdentity $manifest 'CommandProcess'))) { $reasons += "commandPid=$commandId" }
    }
    try {
        $processes = @(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop)
    } catch {
        return [pscustomobject]@{ InUse = $true; Reason = "process query failed: $($_.Exception.Message)" }
    }
    foreach ($proc in $processes) {
        $procName = [IO.Path]::GetFileNameWithoutExtension([string]$proc.Name).ToLowerInvariant()
        $commandLine = [string]$proc.CommandLine
        # Conservative: Win32_Process does not expose a reliable CWD/CARGO_TARGET_DIR for another
        # Cargo/Rust process, so any active build process keeps this target as UNKNOWN.
        if ($procName -in @('cargo', 'cargo-tauri', 'rustc', 'rustdoc')) {
            $reasons += "build process $($proc.Name) pid=$($proc.ProcessId)"
            continue
        }
        if ($commandLine -and $commandLine.IndexOf($TargetPath, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
            $reasons += "process using target $($proc.Name) pid=$($proc.ProcessId)"
        }
    }
    return [pscustomobject]@{ InUse = ($reasons.Count -gt 0); Reason = ($reasons -join '; ') }
}

function Test-ProtectedBranch([string]$BranchName) {
    if ($ProtectedBranches -contains $BranchName) { return 'protected branch' }
    foreach ($prefix in $ProtectedPrefixes) {
        if ($BranchName.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { return "protected prefix $prefix" }
    }
    return $null
}

function Get-OpenPrSet([string]$RepoSlug, [string]$GhPath, [int]$TimeoutSeconds) {
    if (!$RepoSlug -or !$GhPath) { return [pscustomobject]@{ Ok = $false; Branches = @{}; Reason = 'gh unavailable' } }
    try {
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        if ($GhPath -match '\.(cmd|bat)$') {
            $psi.FileName = $env:ComSpec
            $inner = '"' + $GhPath + '" pr list --repo "' + $RepoSlug + '" --state open --limit 500 --json headRefName'
            $psi.Arguments = '/d /s /c "' + $inner + '"'
        } else {
            $psi.FileName = $GhPath
            $psi.Arguments = 'pr list --repo "' + $RepoSlug + '" --state open --limit 500 --json headRefName'
        }
        $psi.UseShellExecute = $false
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.CreateNoWindow = $true
        $process = [System.Diagnostics.Process]::Start($psi)
        if (!$process.WaitForExit($TimeoutSeconds * 1000)) {
            try { $process.Kill() } catch { }
            return [pscustomobject]@{ Ok = $false; Branches = @{}; Reason = 'timeout' }
        }
        $text = $process.StandardOutput.ReadToEnd().Trim()
        $null = $process.StandardError.ReadToEnd()
        if ($process.ExitCode -ne 0) { return [pscustomobject]@{ Ok = $false; Branches = @{}; Reason = "exit $($process.ExitCode)" } }
        if ([string]::IsNullOrWhiteSpace($text)) { return [pscustomobject]@{ Ok = $false; Branches = @{}; Reason = 'empty output' } }
        if ($text -notmatch '^\[') { return [pscustomobject]@{ Ok = $false; Branches = @{}; Reason = 'invalid JSON' } }
        if ($text -match '^\[\s*\]$') { return [pscustomobject]@{ Ok = $true; Branches = @{}; Reason = '' } }
        try { $parsed = $text | ConvertFrom-Json } catch { return [pscustomobject]@{ Ok = $false; Branches = @{}; Reason = 'invalid JSON' } }
        $branches = @{}
        foreach ($item in @($parsed)) {
            if ($null -eq $item -or !$item.PSObject.Properties['headRefName']) {
                return [pscustomobject]@{ Ok = $false; Branches = @{}; Reason = 'invalid JSON shape' }
            }
            $headName = [string]$item.headRefName
            if ($headName) { $branches[$headName] = $true }
        }
        return [pscustomobject]@{ Ok = $true; Branches = $branches; Reason = '' }
    } catch {
        return [pscustomobject]@{ Ok = $false; Branches = @{}; Reason = $_.Exception.Message }
    }
}

function Get-ClosedUnmergedPrSet([string]$RepoSlug, [string]$GhPath, [int]$TimeoutSeconds) {
    if (!$RepoSlug -or !$GhPath) { return [pscustomobject]@{ Ok = $false; Branches = @{}; Reason = 'gh unavailable' } }
    try {
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        if ($GhPath -match '\.(cmd|bat)$') {
            $psi.FileName = $env:ComSpec
            $inner = '"' + $GhPath + '" pr list --repo "' + $RepoSlug + '" --state closed --limit 500 --json headRefName,mergedAt'
            $psi.Arguments = '/d /s /c "' + $inner + '"'
        } else {
            $psi.FileName = $GhPath
            $psi.Arguments = 'pr list --repo "' + $RepoSlug + '" --state closed --limit 500 --json headRefName,mergedAt'
        }
        $psi.UseShellExecute = $false
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.CreateNoWindow = $true
        $process = [System.Diagnostics.Process]::Start($psi)
        if (!$process.WaitForExit($TimeoutSeconds * 1000)) {
            try { $process.Kill() } catch { }
            return [pscustomobject]@{ Ok = $false; Branches = @{}; Reason = 'timeout' }
        }
        $text = $process.StandardOutput.ReadToEnd().Trim()
        $null = $process.StandardError.ReadToEnd()
        if ($process.ExitCode -ne 0) { return [pscustomobject]@{ Ok = $false; Branches = @{}; Reason = "exit $($process.ExitCode)" } }
        if ([string]::IsNullOrWhiteSpace($text)) { return [pscustomobject]@{ Ok = $false; Branches = @{}; Reason = 'empty output' } }
        if ($text -notmatch '^\[') { return [pscustomobject]@{ Ok = $false; Branches = @{}; Reason = 'invalid JSON' } }
        if ($text -match '^\[\s*\]$') { return [pscustomobject]@{ Ok = $true; Branches = @{}; Reason = '' } }
        try { $parsed = $text | ConvertFrom-Json } catch { return [pscustomobject]@{ Ok = $false; Branches = @{}; Reason = 'invalid JSON' } }
        $branches = @{}
        foreach ($item in @($parsed)) {
            if ($null -eq $item -or !$item.PSObject.Properties['headRefName'] -or !$item.PSObject.Properties['mergedAt']) {
                return [pscustomobject]@{ Ok = $false; Branches = @{}; Reason = 'invalid JSON shape' }
            }
            $headName = [string]$item.headRefName
            $mergedAt = $item.mergedAt
            $isMerged = ($null -ne $mergedAt -and ![string]::IsNullOrWhiteSpace([string]$mergedAt))
            if ($headName -and !$isMerged) { $branches[$headName] = $true }
        }
        return [pscustomobject]@{ Ok = $true; Branches = $branches; Reason = '' }
    } catch {
        return [pscustomobject]@{ Ok = $false; Branches = @{}; Reason = $_.Exception.Message }
    }
}

function Test-WorktreeInUse([string]$WorktreePath) {
    try {
        $processes = @(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop)
    } catch {
        return [pscustomobject]@{ InUse = $true; Reason = "process query failed: $($_.Exception.Message)" }
    }
    foreach ($proc in $processes) {
        $commandLine = [string]$proc.CommandLine
        if ($commandLine -and $commandLine.IndexOf($WorktreePath, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
            return [pscustomobject]@{ InUse = $true; Reason = "process referencing worktree $($proc.Name) pid=$($proc.ProcessId)" }
        }
    }
    return [pscustomobject]@{ InUse = $false; Reason = '' }
}

function Invoke-GitFetchOriginMain([string]$RepoRoot, [int]$TimeoutSeconds) {
    try {
        $gitCommand = Get-Command git -ErrorAction SilentlyContinue
        if (!$gitCommand) { return [pscustomobject]@{ Ok = $false; Message = 'git unavailable' } }
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $gitCommand.Source
        $psi.Arguments = '-C "' + $RepoRoot + '" fetch --quiet origin main'
        $psi.UseShellExecute = $false
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.CreateNoWindow = $true
        $psi.EnvironmentVariables['GIT_TERMINAL_PROMPT'] = '0'
        $process = [System.Diagnostics.Process]::Start($psi)
        if (!$process.WaitForExit($TimeoutSeconds * 1000)) {
            try { $process.Kill() } catch { }
            return [pscustomobject]@{ Ok = $false; Message = 'fetch timeout' }
        }
        $outText = $process.StandardOutput.ReadToEnd().Trim()
        $errText = $process.StandardError.ReadToEnd().Trim()
        if ($process.ExitCode -ne 0) {
            return [pscustomobject]@{ Ok = $false; Message = ($errText + ' ' + $outText).Trim() }
        }
        return [pscustomobject]@{ Ok = $true; Message = '' }
    } catch {
        return [pscustomobject]@{ Ok = $false; Message = $_.Exception.Message }
    }
}

function Invoke-GitCapture([string]$Dir, [string[]]$GitArgs) {
    $old = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $raw = @(& git -C $Dir @GitArgs 2>&1)
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $old
    }
    $lines = @($raw | ForEach-Object { [string]$_ })
    return [pscustomobject]@{ ExitCode = $code; Output = $lines; Text = ($lines -join ' ') }
}

function Invoke-GitQuiet([string]$Dir, [string[]]$GitArgs) {
    $old = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $raw = @(& git -C $Dir @GitArgs 2>$null)
        $code = $LASTEXITCODE
    } catch {
        $raw = @()
        $code = 1
    } finally {
        $ErrorActionPreference = $old
    }
    $lines = @($raw | ForEach-Object { [string]$_ })
    return [pscustomobject]@{ ExitCode = $code; Output = $lines; Text = ($lines -join ' ') }
}

function Test-LocalBranchExists([string]$BranchName) {
    if ([string]::IsNullOrWhiteSpace($BranchName)) { return $false }
    $probe = Invoke-GitQuiet $repoRoot @('show-ref', '--verify', '--quiet', ('refs/heads/' + $BranchName))
    return ($probe.ExitCode -eq 0)
}

function Remove-LocalBranchSafely([string]$BranchName) {
    if (!(Test-LocalBranchExists $BranchName)) {
        return [pscustomobject]@{ Ok = $true; Output = 'branch already absent'; Note = '' }
    }
    $headMerged = Invoke-GitCapture $repoRoot @('merge-base', '--is-ancestor', $BranchName, 'HEAD')
    if ($headMerged.ExitCode -eq 0) {
        $directDelete = Invoke-GitCapture $repoRoot @('branch', '-d', $BranchName)
        if ($directDelete.ExitCode -eq 0) {
            return [pscustomobject]@{ Ok = $true; Output = $directDelete.Text; Note = '' }
        }
    }
    $upstream = ''
    $upResult = Invoke-GitCapture $repoRoot @('for-each-ref', '--format=%(upstream:short)', ('refs/heads/' + $BranchName))
    if ($upResult.ExitCode -eq 0) { $upstream = $upResult.Text.Trim() }
    if ($upstream -ne 'origin/main') {
        $setResult = Invoke-GitCapture $repoRoot @('branch', '--set-upstream-to=origin/main', $BranchName)
        if ($setResult.ExitCode -ne 0) {
            return [pscustomobject]@{ Ok = $false; Output = ("set upstream failed: " + $setResult.Text); Note = '' }
        }
    }
    $deleteResult = Invoke-GitCapture $repoRoot @('branch', '-d', $BranchName)
    if ($deleteResult.ExitCode -eq 0) {
        return [pscustomobject]@{ Ok = $true; Output = $deleteResult.Text; Note = '' }
    }
    $note = ''
    if ($upstream -ne 'origin/main') {
        if ($upstream) {
            $restore = Invoke-GitCapture $repoRoot @('branch', ('--set-upstream-to=' + $upstream), $BranchName)
            if ($restore.ExitCode -ne 0) { $note = 'upstream restore failed: ' + $restore.Text }
        } else {
            $restore = Invoke-GitCapture $repoRoot @('branch', '--unset-upstream', $BranchName)
            if ($restore.ExitCode -ne 0) { $note = 'upstream unset failed: ' + $restore.Text }
        }
    }
    return [pscustomobject]@{ Ok = $false; Output = $deleteResult.Text; Note = $note }
}

function Remove-HistoricalBranchCargoTarget {
    param(
        [string]$BranchName,
        [string[]]$ActiveJobBranches,
        [object[]]$ActiveJobCargoTargets,
        [int]$UncertainJobManifestCount,
        [string]$Lifecycle = 'merged'
    )
    $record = [ordered]@{
        Branch = $BranchName
        Lifecycle = $Lifecycle
        ExpectedPath = $null
        LegacyPath = $null
        Status = 'kept'
        Reason = ''
        Files = 0
        Bytes = 0
    }
    $cargoRoot = Join-Path $dataRoot 'cargo-target'
    $cargoRootFull = [IO.Path]::GetFullPath($cargoRoot).TrimEnd('\')
    $slug = Get-BranchStorageSlug $BranchName
    $expected = [IO.Path]::GetFullPath((Join-Path $cargoRootFull $slug)).TrimEnd('\')
    $record.ExpectedPath = $expected
    $legacyName = ($BranchName -replace '[^A-Za-z0-9._-]', '_')
    $legacyPath = ''
    if ($legacyName) {
        try { $legacyPath = [IO.Path]::GetFullPath((Join-Path $cargoRootFull $legacyName)).TrimEnd('\') } catch { $legacyPath = '' }
    }
    if ($legacyPath -and $legacyPath -ine $expected) { $record.LegacyPath = $legacyPath }
    if (!$slug -or !$expected -or $expected -ine (Join-Path $cargoRootFull $slug) -or [IO.Path]::GetPathRoot($expected) -ne 'D:\' -or !$expected.StartsWith($cargoRootFull + '\', [StringComparison]::OrdinalIgnoreCase)) {
        $record.Status = 'kept'; $record.Reason = 'expected target path mismatch or not under D cargo-target root'
        return [pscustomobject]$record
    }
    if ($legacyPath -and $legacyPath -ieq $expected) {
        $record.Status = 'kept'; $record.Reason = 'legacy slug path equals expected target; kept conservatively'
        return [pscustomobject]$record
    }
    if ($UncertainJobManifestCount -gt 0) {
        $record.Status = 'kept'; $record.Reason = "other job manifest UNKNOWN ($UncertainJobManifestCount); historical target kept"
        return [pscustomobject]$record
    }
    if (@($ActiveJobBranches) -contains $BranchName) {
        $record.Status = 'kept'; $record.Reason = 'active job on this branch; historical target kept'
        return [pscustomobject]$record
    }
    $targetUsers = @($ActiveJobCargoTargets | Where-Object { $_.Path -ieq $expected })
    if ($targetUsers.Count -gt 0) {
        $jobIds = @($targetUsers | ForEach-Object { $_.JobId }) -join ','
        $record.Status = 'kept'; $record.Reason = "used by active job(s): $jobIds; historical target kept"
        return [pscustomobject]$record
    }
    $inUse = Test-CargoTargetInUse $expected
    if ($inUse.InUse) {
        $record.Status = 'kept'; $record.Reason = "in use or unclear: $($inUse.Reason); historical target kept"
        return [pscustomobject]$record
    }
    $rootItem = Get-Item -LiteralPath $cargoRootFull -Force -ErrorAction SilentlyContinue
    if (!$rootItem -or !($rootItem -is [IO.DirectoryInfo]) -or ($rootItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        $record.Status = 'kept'; $record.Reason = 'cargo-target root missing/directory mismatch/reparse point; historical target kept'
        return [pscustomobject]$record
    }
    $targetItem = Get-Item -LiteralPath $expected -Force -ErrorAction SilentlyContinue
    if (!$targetItem) {
        $record.Status = 'already_absent'; $record.Reason = 'historical branch cargo target already absent'
        return [pscustomobject]$record
    }
    if (!($targetItem -is [IO.DirectoryInfo]) -or ($targetItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $targetItem.FullName.TrimEnd('\') -ine $expected) {
        $record.Status = 'kept'; $record.Reason = 'historical target missing/directory mismatch/reparse point; kept'
        return [pscustomobject]$record
    }
    $cargoFiles = @(Get-ChildItem -LiteralPath $expected -Recurse -File -Force -ErrorAction SilentlyContinue)
    $cargoBytes = ($cargoFiles | Measure-Object -Property Length -Sum).Sum
    if ($null -eq $cargoBytes) { $cargoBytes = 0 }
    $record.Files = [int]$cargoFiles.Count
    $record.Bytes = [long]$cargoBytes
    try {
        Remove-Item -LiteralPath $expected -Recurse -Force -ErrorAction Stop
        if (Test-Path -LiteralPath $expected) { throw 'historical cargo target still exists after removal' }
        $record.Status = 'deleted'
        if ($Lifecycle -eq 'merged') {
            $record.Reason = 'historical branch merged, worktree/branch cleaned, exact branch cargo target removed'
        } else {
            $record.Reason = "historical branch ($Lifecycle) cargo target removed after safety checks"
        }
    } catch {
        $record.Status = 'failed'
        $record.Reason = $_.Exception.Message
    }
    return [pscustomobject]$record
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

# Scheduler batch context deferred mode: active only when the manifest explicitly carries a
# ParallelContext with CDriveGuardDeferred=true AND PreserveWorktreeOnFinish=true. Batch-wide
# audits (fetch, PR queries, historical cleanup, after C: guard) then belong to the scheduler.
$parallelContext = $null
$deferredMode = $false
if ($manifest.PSObject.Properties['ParallelContext'] -and $null -ne $manifest.ParallelContext) {
    $parallelContext = $manifest.ParallelContext
    $pcDeferred = $false
    if ($parallelContext.PSObject.Properties['CDriveGuardDeferred']) { $pcDeferred = ($parallelContext.CDriveGuardDeferred -eq $true) }
    $preserveOnFinish = $false
    if ($manifest.PSObject.Properties['PreserveWorktreeOnFinish']) { $preserveOnFinish = ($manifest.PreserveWorktreeOnFinish -eq $true) }
    $deferredMode = [bool]($pcDeferred -and $preserveOnFinish)
}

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
$cargoTargetCleanup = [ordered]@{
    RecordedPath = $null
    ExpectedPath = $null
    Status = 'not_requested'
    Reason = 'CleanBuildOutputs not requested'
    Files = 0
    Bytes = 0
}
$historicalCargoTargetCleanups = @()
$abandonedBranches = @{}
$abandonedWorktreeBranches = @{}
$abandonedBranchAudit = @()
$cDriveBefore = $null
if ($manifest.PSObject.Properties['CDriveGuard'] -and $null -ne $manifest.CDriveGuard -and $manifest.CDriveGuard.PSObject.Properties['Before']) {
    $cDriveBefore = $manifest.CDriveGuard.Before
}

# 1) Clean only this job's temp directory, and refuse if another process still owns it.
$expectedTemp = Join-Path $jobDir 'tmp'
$tempDir = [string]$manifest.TempDir
if ($tempDir -and (Test-Path -LiteralPath $tempDir)) {
    $resolvedTemp = (Resolve-Path -LiteralPath $tempDir).Path.TrimEnd('\')
    $tempItem = Get-Item -LiteralPath $resolvedTemp -Force -ErrorAction SilentlyContinue
    $tempPathIsSafe = [bool]($tempItem -and ($tempItem -is [IO.DirectoryInfo]) -and !($tempItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -and $tempItem.FullName.TrimEnd('\') -ieq $expectedTemp)
    if ($resolvedTemp -ieq $expectedTemp -and $tempPathIsSafe) {
        $ownerId = $manifest.OwnerPid
        $ownerIdentity = Get-ManifestProcessIdentity $manifest 'OwnerProcess'
        $ownerProbe = Get-ProcessLiveness -ProcessId $ownerId -ExpectedIdentity $ownerIdentity
        $ownerAlive = [bool]$ownerProbe.Alive
        $ownerIsSelf = ($null -ne $ownerId -and [string]$ownerId -eq [string]$PID)
        $claudeId = $null
        if ($manifest.PSObject.Properties['ClaudePid']) { $claudeId = $manifest.ClaudePid }
        $claudeIdentity = Get-ManifestProcessIdentity $manifest 'ClaudeProcess'
        $claudeAlive = Test-ProcessTreeAlive $claudeId $claudeIdentity
        $claudeIsSelf = ($null -ne $claudeId -and [string]$claudeId -eq [string]$PID)
        $commandId = $null
        if ($manifest.PSObject.Properties['CommandPid']) { $commandId = $manifest.CommandPid }
        $commandIdentity = Get-ManifestProcessIdentity $manifest 'CommandProcess'
        $commandAlive = Test-ProcessTreeAlive $commandId $commandIdentity
        $commandIsSelf = ($null -ne $commandId -and [string]$commandId -eq [string]$PID)
        $ownerValid = ($null -ne $ownerId -and [string]$ownerId -match '^[1-9][0-9]*$')
        $claudeValid = ($null -ne $claudeId -and [string]$claudeId -match '^[1-9][0-9]*$')
        $commandValid = ($null -ne $commandId -and [string]$commandId -match '^[1-9][0-9]*$')
        $stateUnclear = $false
        if (!$ownerIsSelf) {
            if (!$ownerValid) { $stateUnclear = $true }
            if ($manifest.PSObject.Properties['ClaudeLaunchAttempted'] -and $manifest.ClaudeLaunchAttempted -eq $true -and !$claudeValid) { $stateUnclear = $true }
            if ($manifest.PSObject.Properties['CommandLaunchAttempted'] -and $manifest.CommandLaunchAttempted -eq $true -and !$commandValid) { $stateUnclear = $true }
        }
        $processIdentityAudit = @(
            [ordered]@{ Role = 'owner'; Pid = $ownerId; Status = $ownerProbe.Status; Reason = $ownerProbe.Reason; Alive = $ownerAlive; IsSelf = $ownerIsSelf },
            [ordered]@{ Role = 'claude'; Pid = $claudeId; Status = if ($claudeAlive) { 'alive_or_unknown' } else { 'dead' }; Alive = $claudeAlive; IsSelf = $claudeIsSelf },
            [ordered]@{ Role = 'command'; Pid = $commandId; Status = if ($commandAlive) { 'alive_or_unknown' } else { 'dead' }; Alive = $commandAlive; IsSelf = $commandIsSelf }
        )
        $manifest | Add-Member -NotePropertyName 'ProcessIdentityAudit' -NotePropertyValue @($processIdentityAudit) -Force
        if (($ownerAlive -and !$ownerIsSelf) -or ($claudeAlive -and !$claudeIsSelf) -or ($commandAlive -and !$commandIsSelf) -or $stateUnclear) {
            $msg = "job temp kept (UNKNOWN): ownerPid=$ownerId ownerAlive=$ownerAlive ownerStatus=$($ownerProbe.Status) ownerReason=$($ownerProbe.Reason) claudePid=$claudeId claudeAlive=$claudeAlive commandPid=$commandId commandAlive=$commandAlive stateUnclear=$stateUnclear"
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
        if ($resolvedTemp -ieq $expectedTemp) {
            $msg = "job temp kept (UNKNOWN): directory metadata mismatch or reparse point: $resolvedTemp"
        } else {
            $msg = "job temp path not deleted (unexpected path): $resolvedTemp"
        }
        $unknownList += $msg
        $cleanupErrors += $msg
    }
} elseif ($tempDir) {
    $deleteList += "job temp already absent: $expectedTemp"
}

# Report other active jobs without touching their temp directories, and remember their worktrees/cargo targets.
# Missing/corrupt/incomplete other manifests make cleanup UNKNOWN because their active usage cannot be excluded.
$activeJobWorktrees = @()
$activeJobBranches = @()
$activeJobCargoTargets = @()
$preservedJobWorktrees = @()
$preservedJobBranches = @()
$uncertainOtherJobManifests = @()
foreach ($jobEntry in @(Get-ChildItem -LiteralPath $jobsRoot -Directory -ErrorAction SilentlyContinue)) {
    if ($jobEntry.Name -eq $JobId) { continue }
    $otherManifestPath = Join-Path $jobEntry.FullName 'manifest.json'
    if (!(Test-Path -LiteralPath $otherManifestPath)) {
        $msg = "other job manifest missing (UNKNOWN): $($jobEntry.FullName)"
        $unknownList += $msg
        $uncertainOtherJobManifests += $msg
        continue
    }
    try {
        $otherManifest = [IO.File]::ReadAllText($otherManifestPath) | ConvertFrom-Json
    } catch {
        $msg = "other job manifest unreadable (UNKNOWN): $($jobEntry.FullName) ($($_.Exception.Message))"
        $unknownList += $msg
        $uncertainOtherJobManifests += $msg
        continue
    }
    if ($null -eq $otherManifest -or $otherManifest -isnot [pscustomobject]) {
        $msg = "other job manifest invalid object (UNKNOWN): $($jobEntry.FullName)"
        $unknownList += $msg
        $uncertainOtherJobManifests += $msg
        continue
    }
    $missingFields = @()
    foreach ($field in @('JobId', 'Status', 'Worktree', 'Branch')) {
        $prop = $otherManifest.PSObject.Properties[$field]
        if (!$prop -or [string]::IsNullOrWhiteSpace([string]$prop.Value)) { $missingFields += $field }
    }
    $otherCargo = ''
    if ($otherManifest.PSObject.Properties['Environment'] -and $otherManifest.Environment -and $otherManifest.Environment.PSObject.Properties['CARGO_TARGET_DIR']) {
        $otherCargo = [string]$otherManifest.Environment.CARGO_TARGET_DIR
    }
    if ([string]::IsNullOrWhiteSpace($otherCargo)) { $missingFields += 'Environment.CARGO_TARGET_DIR' }
    if ($missingFields.Count -gt 0) {
        $msg = "other job manifest incomplete (UNKNOWN): $($jobEntry.FullName) missing=$($missingFields -join ',')"
        $unknownList += $msg
        $uncertainOtherJobManifests += $msg
        continue
    }
    $preserveOtherWorktree = $false
    if ($otherManifest.PSObject.Properties['PreserveWorktreeOnFinish']) {
        $preserveOtherWorktree = [bool]$otherManifest.PreserveWorktreeOnFinish
    }
    if ($preserveOtherWorktree) {
        if ($otherManifest.Worktree) { $preservedJobWorktrees += [string]$otherManifest.Worktree }
        if ($otherManifest.Branch) { $preservedJobBranches += [string]$otherManifest.Branch }
    }
    $otherStatus = [string]$otherManifest.Status
    if ($otherStatus -eq 'active') {
        $unknownList += "other active job not touched (UNKNOWN): $($otherManifest.JobId)"
        if ($otherManifest.Worktree) { $activeJobWorktrees += [string]$otherManifest.Worktree }
        if ($otherManifest.Branch) { $activeJobBranches += [string]$otherManifest.Branch }
        try { $otherCargoNorm = [IO.Path]::GetFullPath($otherCargo).TrimEnd('\') } catch { $otherCargoNorm = $otherCargo }
        $activeJobCargoTargets += [pscustomobject]@{ JobId = [string]$otherManifest.JobId; Path = $otherCargoNorm }
    } elseif ($otherStatus -notin @('finished', 'cleanup_failed', 'finish_failed')) {
        $msg = "other job manifest status unknown (UNKNOWN): $($jobEntry.FullName) status=$otherStatus"
        $unknownList += $msg
        $uncertainOtherJobManifests += $msg
    }
}

# Scheduler reservation markers protect scheduled worktrees/branches even before
# their job manifests exist (race between worktree creation and worker manifest write).
$reservationRoot = Join-Path $dataRoot 'parallel-delivery'
if (Test-Path -LiteralPath $reservationRoot) {
    foreach ($runEntry in @(Get-ChildItem -LiteralPath $reservationRoot -Directory -ErrorAction SilentlyContinue)) {
        $reservationFile = Join-Path $runEntry.FullName 'reservation.json'
        if (!(Test-Path -LiteralPath $reservationFile)) { continue }
        try {
            $reservation = [IO.File]::ReadAllText($reservationFile, [Text.Encoding]::UTF8) | ConvertFrom-Json
            foreach ($reservedTask in @($reservation.Tasks)) {
                if ($null -eq $reservedTask) { continue }
                if ($reservedTask.PSObject.Properties['Worktree'] -and $reservedTask.Worktree) { $preservedJobWorktrees += [string]$reservedTask.Worktree }
                if ($reservedTask.PSObject.Properties['Branch'] -and $reservedTask.Branch) { $preservedJobBranches += [string]$reservedTask.Branch }
            }
        } catch {
            $msg = "parallel-delivery reservation unreadable (UNKNOWN): $reservationFile ($($_.Exception.Message))"
            $unknownList += $msg
            $uncertainOtherJobManifests += $msg
        }
    }
}

# 2) Resolve origin/main and open PR state early (needed by safe Cargo target lifecycle).
# In scheduler deferred mode these batch-wide remote reads are skipped and recorded as deferred.
$remoteUrl = (@(& git -C $repoRoot remote get-url origin 2>$null) -join '').Trim()
$repoSlug = ''
if ($remoteUrl -match 'github\.com[:/](.+?)(?:\.git)?$') { $repoSlug = $Matches[1] }
$originMainBefore = ''
$beforeOutput = @(& git -C $repoRoot rev-parse --verify origin/main 2>$null)
if ($LASTEXITCODE -eq 0 -and $beforeOutput.Count -gt 0) { $originMainBefore = ($beforeOutput | Select-Object -First 1).Trim() }
$originMainOk = $false
$originMainSha = ''
$abandonedBranches = @{}
if ($deferredMode) {
    $gitFetchRecord = [ordered]@{
        FetchOk = $false
        OriginMainBefore = $originMainBefore
        OriginMainSha = ''
        Message = 'deferred_to_scheduler_batch_audit'
        Status = 'deferred_to_scheduler_batch_audit'
        Deferred = $true
        Skipped = $true
        Reason = 'parallel context deferred mode: batch-wide origin/main fetch is deferred to the scheduler batch audit'
    }
    $prSet = [pscustomobject]@{ Ok = $false; Branches = @{}; Reason = 'deferred_to_scheduler_batch_audit'; Deferred = $true; Skipped = $true }
    $closedPrSet = [pscustomobject]@{ Ok = $false; Branches = @{}; Reason = 'deferred_to_scheduler_batch_audit'; Deferred = $true; Skipped = $true }
} else {
    $ghCommand = Get-Command gh -ErrorAction SilentlyContinue
    $ghPath = if ($ghCommand) { $ghCommand.Source } else { '' }
    $fetchResult = Invoke-GitFetchOriginMain $repoRoot $FetchTimeoutSeconds
    if ($fetchResult.Ok) {
        $afterOutput = @(& git -C $repoRoot rev-parse --verify origin/main 2>$null)
        if ($LASTEXITCODE -eq 0 -and $afterOutput.Count -gt 0) {
            $originMainSha = ($afterOutput | Select-Object -First 1).Trim()
            $originMainOk = [bool]$originMainSha
        }
    }
    $gitFetchRecord = [ordered]@{
        FetchOk = [bool]$fetchResult.Ok
        OriginMainBefore = $originMainBefore
        OriginMainSha = $originMainSha
        Message = $fetchResult.Message
    }
    if ($originMainOk) {
        $prSet = Get-OpenPrSet $repoSlug $ghPath $GhTimeoutSeconds
    } else {
        $prSet = [pscustomobject]@{ Ok = $false; Branches = @{}; Reason = 'skipped: origin/main unavailable' }
    }
    if ($originMainOk) {
        $closedPrSet = Get-ClosedUnmergedPrSet $repoSlug $ghPath $GhTimeoutSeconds
    } else {
        $closedPrSet = [pscustomobject]@{ Ok = $false; Branches = @{}; Reason = 'skipped: origin/main unavailable' }
    }
    if ($originMainOk -and $prSet.Ok -and $closedPrSet.Ok) {
        foreach ($abandonedName in @($closedPrSet.Branches.Keys)) {
            if (!$prSet.Branches.ContainsKey($abandonedName)) { $abandonedBranches[$abandonedName] = $true }
        }
    }
}

# 3) Optionally clean only cheap-to-regenerate outputs in the current worktree.
if ($CleanBuildOutputs) {
    foreach ($relative in @('dist', 'coverage', 'test-results', 'playwright-report')) {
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

# 4) Branch-scoped Cargo target lifecycle.
# Normal finish preserves the per-branch Cargo target so subsequent jobs on the same
# branch reuse Rust incremental artifacts. -PurgeCargoTarget is the only explicit
# path that can delete it, and only after strict path/job/process/branch checks.
$cargoRoot = Join-Path $dataRoot 'cargo-target'
$safeBranch = Get-BranchStorageSlug ([string]$branch)
$legacyBranch = ([string]$branch) -replace '[^A-Za-z0-9._-]', '_'
$legacyCargoTarget = ''
if ($legacyBranch) {
    try { $legacyCargoTarget = [IO.Path]::GetFullPath((Join-Path $cargoRoot $legacyBranch)).TrimEnd('\') } catch { $legacyCargoTarget = '' }
}
$expectedCargoTarget = ''
if ($safeBranch) {
    try { $expectedCargoTarget = [IO.Path]::GetFullPath((Join-Path $cargoRoot $safeBranch)).TrimEnd('\') } catch { $expectedCargoTarget = '' }
    $cargoTargetCleanup.ExpectedPath = $expectedCargoTarget
}
$recordedCargoTarget = ''
if ($manifest.PSObject.Properties['Environment'] -and $manifest.Environment -and $manifest.Environment.PSObject.Properties['CARGO_TARGET_DIR']) {
    $recordedCargoTarget = [string]$manifest.Environment.CARGO_TARGET_DIR
}
if (!$recordedCargoTarget) {
    $cargoTargetCleanup.Status = 'not_recorded'
    $cargoTargetCleanup.Reason = 'manifest has no Environment.CARGO_TARGET_DIR'
    $unknownList += "cargo target not evaluated (UNKNOWN): manifest has no Environment.CARGO_TARGET_DIR"
} else {
    $recordedCargoNorm = ''
    if ([IO.Path]::IsPathRooted($recordedCargoTarget)) {
        try { $recordedCargoNorm = [IO.Path]::GetFullPath($recordedCargoTarget).TrimEnd('\') } catch { $recordedCargoNorm = '' }
    }
    $cargoTargetCleanup.RecordedPath = $recordedCargoNorm
    $cargoRootNorm = [IO.Path]::GetFullPath($cargoRoot).TrimEnd('\')
    $legacyIsRecorded = [bool]($recordedCargoNorm -and $legacyCargoTarget -and $recordedCargoNorm -ieq $legacyCargoTarget -and $recordedCargoNorm -ine $expectedCargoTarget)
    $pathInvalid = [bool](!$recordedCargoNorm -or !$expectedCargoTarget -or [IO.Path]::GetPathRoot($recordedCargoNorm) -ne 'D:\' -or !$recordedCargoNorm.StartsWith($cargoRootNorm + '\', [StringComparison]::OrdinalIgnoreCase) -or $recordedCargoNorm -ine $expectedCargoTarget)

    if (!$PurgeCargoTarget) {
        if ($legacyIsRecorded) {
            $cargoTargetCleanup.Status = 'kept'
            $cargoTargetCleanup.Reason = 'normal task finish preserves branch-scoped cargo target (legacy path recorded; not deleted)'
            $unknownList += "cargo target kept (UNKNOWN): $recordedCargoNorm (legacy branch target naming; not deleted)"
        } elseif ($pathInvalid) {
            $cargoTargetCleanup.Status = 'kept'
            $cargoTargetCleanup.Reason = 'normal task finish preserves branch-scoped cargo target (recorded path not current branch expected; not deleted)'
            $unknownList += "cargo target kept (UNKNOWN): $recordedCargoTarget (expected $expectedCargoTarget)"
        } elseif (!(Test-Path -LiteralPath $recordedCargoNorm)) {
            $cargoTargetCleanup.Status = 'already_absent'
            $cargoTargetCleanup.Reason = 'cargo target already absent'
            $deleteList += "cargo target already absent: $expectedCargoTarget"
        } else {
            $cargoTargetCleanup.Status = 'kept'
            $cargoTargetCleanup.Reason = 'normal task finish preserves branch-scoped cargo target for incremental builds; use -PurgeCargoTarget after branch merge/abandon'
            $keepList += "cargo target: $recordedCargoNorm (normal finish KEEP)"
        }
    } else {
        if ($legacyIsRecorded) {
            $cargoTargetCleanup.Status = 'kept'
            $cargoTargetCleanup.Reason = 'legacy branch target path is ambiguous; purge refused'
            $unknownList += "cargo target kept (UNKNOWN): $recordedCargoNorm (legacy branch target naming; not deleted)"
        } elseif ($pathInvalid) {
            $cargoTargetCleanup.Status = 'kept'
            $cargoTargetCleanup.Reason = "path validation failed (recorded=$recordedCargoTarget expected=$expectedCargoTarget); purge refused"
            $unknownList += "cargo target kept (UNKNOWN): $recordedCargoTarget (expected $expectedCargoTarget)"
        } elseif (!(Test-Path -LiteralPath $recordedCargoNorm)) {
            $cargoTargetCleanup.Status = 'already_absent'
            $cargoTargetCleanup.Reason = 'cargo target already absent'
            $deleteList += "cargo target already absent: $expectedCargoTarget"
        } else {
            $rootItem = Get-Item -LiteralPath (Join-Path $dataRoot 'cargo-target') -Force -ErrorAction SilentlyContinue
            $targetItem = Get-Item -LiteralPath $recordedCargoNorm -Force -ErrorAction SilentlyContinue
            if (!$rootItem -or !($rootItem -is [IO.DirectoryInfo]) -or ($rootItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -or !$targetItem -or !($targetItem -is [IO.DirectoryInfo]) -or ($targetItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                $cargoTargetCleanup.Status = 'kept'
                $cargoTargetCleanup.Reason = 'cargo target or root is missing/directory mismatch/reparse point; purge refused'
                $unknownList += "cargo target kept (UNKNOWN): $recordedCargoNorm (directory/reparse validation)"
            } else {
                $otherJobUsers = @($activeJobCargoTargets | Where-Object { $_.Path -ieq $recordedCargoNorm })
                if ($uncertainOtherJobManifests.Count -gt 0) {
                    $cargoTargetCleanup.Status = 'kept'
                    $cargoTargetCleanup.Reason = "other job manifest UNKNOWN ($($uncertainOtherJobManifests.Count) job dirs); purge refused"
                    $unknownList += "cargo target kept (UNKNOWN): $recordedCargoNorm (other job manifest UNKNOWN)"
                } elseif ($otherJobUsers.Count -gt 0) {
                    $jobIds = @($otherJobUsers | ForEach-Object { $_.JobId }) -join ','
                    $cargoTargetCleanup.Status = 'kept'
                    $cargoTargetCleanup.Reason = "used by active job(s): $jobIds; purge refused"
                    $unknownList += "cargo target kept (UNKNOWN): $recordedCargoNorm (active job: $jobIds)"
                } else {
                    $inUse = Test-CargoTargetInUse $recordedCargoNorm
                    if ($inUse.InUse) {
                        $cargoTargetCleanup.Status = 'kept'
                        $cargoTargetCleanup.Reason = "in use or unclear: $($inUse.Reason); purge refused"
                        $unknownList += "cargo target kept (UNKNOWN): $recordedCargoNorm ($($inUse.Reason))"
                    } elseif ($protectedReason = Test-ProtectedBranch ([string]$branch)) {
                        $cargoTargetCleanup.Status = 'kept'
                        $cargoTargetCleanup.Reason = "protected branch ($protectedReason); purge refused"
                        $keepList += "cargo target kept (protected branch): $recordedCargoNorm"
                    } elseif (!$originMainOk) {
                        $cargoTargetCleanup.Status = 'kept'
                        $cargoTargetCleanup.Reason = 'origin/main unavailable; purge refused'
                        $unknownList += "cargo target kept (UNKNOWN): $recordedCargoNorm (origin/main unavailable)"
                    } elseif (!$prSet.Ok) {
                        $cargoTargetCleanup.Status = 'kept'
                        $cargoTargetCleanup.Reason = "open PR query failed: $($prSet.Reason); purge refused"
                        $unknownList += "cargo target kept (UNKNOWN): $recordedCargoNorm (open PR query failed)"
                    } elseif ($prSet.Branches.ContainsKey([string]$branch)) {
                        $cargoTargetCleanup.Status = 'kept'
                        $cargoTargetCleanup.Reason = 'branch has open PR; purge refused'
                        $keepList += "cargo target kept (open PR): $recordedCargoNorm [$branch]"
                    } else {
                        $mergeCheck = Invoke-GitCapture $repoRoot @('merge-base', '--is-ancestor', [string]$branch, $originMainSha)
                        if ($mergeCheck.ExitCode -ne 0) {
                            $cargoTargetCleanup.Status = 'kept'
                            $cargoTargetCleanup.Reason = 'branch not merged into origin/main; purge refused'
                            $keepList += "cargo target kept (branch not merged): $recordedCargoNorm [$branch]"
                        } else {
                            $uniqueCargoProbe = Invoke-GitQuiet $repoRoot @('rev-list', ("origin/main.." + [string]$branch))
                            $uniqueCargoCommits = @($uniqueCargoProbe.Output)
                            if ($uniqueCargoProbe.ExitCode -ne 0 -or $uniqueCargoCommits.Count -gt 0) {
                                $cargoTargetCleanup.Status = 'kept'
                                $cargoTargetCleanup.Reason = 'branch has unique commits not in origin/main; purge refused'
                                $unknownList += "cargo target kept (UNKNOWN): $recordedCargoNorm (unique commits not in origin/main)"
                            } else {
                                $cargoFiles = @(Get-ChildItem -LiteralPath $recordedCargoNorm -Recurse -File -Force -ErrorAction SilentlyContinue)
                                $cargoBytes = ($cargoFiles | Measure-Object -Property Length -Sum).Sum
                                if ($null -eq $cargoBytes) { $cargoBytes = 0 }
                                $cargoTargetCleanup.Files = [int]$cargoFiles.Count
                                $cargoTargetCleanup.Bytes = [long]$cargoBytes
                                try {
                                    Remove-Item -LiteralPath $recordedCargoNorm -Recurse -Force -ErrorAction Stop
                                    if (Test-Path -LiteralPath $recordedCargoNorm) { throw 'cargo target path still exists after removal' }
                                    $cargoTargetCleanup.Status = 'deleted'
                                    $cargoTargetCleanup.Reason = 'branch-scoped cargo target purged after explicit safety checks'
                                    $deleteList += "cargo target: $recordedCargoNorm ($($cargoFiles.Count) files, $cargoBytes bytes)"
                                } catch {
                                    $cargoTargetCleanup.Status = 'failed'
                                    $cargoTargetCleanup.Reason = $_.Exception.Message
                                    $msg = "cargo target purge failed: $recordedCargoNorm ($($_.Exception.Message))"
                                    $unknownList += $msg
                                    $cleanupErrors += $msg
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

# 5) Safely recycle historical worktrees. Never force remove, reset, or clean.
# Scheduler deferred mode skips this batch-wide historical cleanup/audit (scheduler owns it).
if (!$deferredMode) {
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
    if (($activeJobWorktrees -contains $wtPath) -or ($activeJobBranches -contains [string]$wt.branch)) {
        $entry.Status = 'unknown'; $entry.Reason = 'active job worktree'
        $unknownList += "worktree skipped (active job): $wtPath [$($wt.branch)]"
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    if (($preservedJobWorktrees -contains $wtPath) -or ($preservedJobBranches -contains [string]$wt.branch)) {
        $entry.Status = 'unknown'; $entry.Reason = 'preserved parallel-delivery job worktree'
        $unknownList += "worktree skipped (preserved job): $wtPath [$($wt.branch)]"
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
    $resolvedWt = (Resolve-Path -LiteralPath $wtPath).Path.TrimEnd('\')
    if (!$resolvedWt.StartsWith($wtRoot + '\', [StringComparison]::OrdinalIgnoreCase)) {
        $entry.Status = 'unknown'; $entry.Reason = 'resolved worktree outside WorktreeRoot'
        $unknownList += "worktree skipped (resolved path outside WorktreeRoot): $wtPath"
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    try {
        $wtItem = Get-Item -LiteralPath $wtPath -Force -ErrorAction Stop
    } catch {
        $entry.Status = 'unknown'; $entry.Reason = "worktree metadata unavailable: $($_.Exception.Message)"
        $unknownList += "worktree metadata unavailable: $wtPath ($($_.Exception.Message))"
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    if (!($wtItem -is [IO.DirectoryInfo]) -or ($wtItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $wtItem.FullName.TrimEnd('\') -ine $resolvedWt) {
        $entry.Status = 'unknown'; $entry.Reason = 'worktree path metadata mismatch or reparse point'
        $unknownList += "worktree skipped (directory mismatch/reparse point): $wtPath"
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    $wtStatus = Invoke-GitQuiet $wtPath @('status', '--porcelain')
    if ($wtStatus.ExitCode -ne 0) {
        if (!(Test-Path -LiteralPath $wtPath)) {
            $deleteList += "worktree already absent (removed concurrently): $wtPath [$($wt.branch)]"
            continue
        }
        $entry.Status = 'unknown'; $entry.Reason = 'worktree status failed'
        $unknownList += "worktree status failed: $wtPath"
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    if ($wtStatus.Output.Count -gt 0) {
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
    $isMergedCandidate = $false
    $isAbandonedCandidate = $false
    $mergedProbe = Invoke-GitQuiet $repoRoot @('merge-base', '--is-ancestor', $wt.branch, 'origin/main')
    if ($mergedProbe.ExitCode -eq 0) {
        $uniqueProbe = Invoke-GitQuiet $repoRoot @('rev-list', ("origin/main..$($wt.branch)"))
        if ($uniqueProbe.ExitCode -ne 0) {
            $entry.Status = 'unknown'; $entry.Reason = 'unique commit check failed'
            $unknownList += "worktree skipped (unique commit check UNKNOWN): $wtPath [$($wt.branch)]"
            $worktreeCleanup += [pscustomobject]$entry
            continue
        }
        if ($uniqueProbe.Output.Count -gt 0) {
            $entry.Reason = 'unique commits not in origin/main'
            $worktreeCleanup += [pscustomobject]$entry
            continue
        }
        $isMergedCandidate = $true
    } elseif ($abandonedBranches.ContainsKey([string]$wt.branch)) {
        $isAbandonedCandidate = $true
    } else {
        if ($prSet.Ok -and !$prSet.Branches.ContainsKey([string]$wt.branch) -and !$closedPrSet.Ok) {
            $entry.AbandonedState = 'unknown'
            $entry.Reason = 'branch not merged into origin/main; abandoned state UNKNOWN'
        } else {
            $entry.Reason = 'branch not merged into origin/main'
        }
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    if (!$prSet.Ok) {
        $entry.Status = 'unknown'; $entry.Reason = "open PR query failed: $($prSet.Reason)"
        $unknownList += "worktree skipped (open PR query UNKNOWN): $wtPath [$($wt.branch)]"
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    if ($prSet.Branches.ContainsKey($wt.branch)) {
        $entry.Reason = 'open PR'
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    if ($isAbandonedCandidate -and !$closedPrSet.Ok) {
        $entry.Status = 'unknown'; $entry.Reason = "closed PR query failed: $($closedPrSet.Reason)"
        $unknownList += "worktree skipped (closed PR query UNKNOWN): $wtPath [$($wt.branch)]"
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    if ($uncertainOtherJobManifests.Count -gt 0) {
        $entry.Status = 'unknown'; $entry.Reason = 'other job manifest UNKNOWN'
        $unknownList += "worktree skipped (other job manifest UNKNOWN): $wtPath [$($wt.branch)]"
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    $wtInUse = Test-WorktreeInUse $wtPath
    if ($wtInUse.InUse) {
        $entry.Status = 'unknown'; $entry.Reason = "in use or unclear: $($wtInUse.Reason)"
        $unknownList += "worktree skipped (in use or process query UNKNOWN): $wtPath [$($wt.branch)] ($($wtInUse.Reason))"
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    $removeResult = Invoke-GitCapture $repoRoot @('worktree', 'remove', $wtPath)
    if ($removeResult.ExitCode -ne 0 -and (Test-Path -LiteralPath $wtPath)) {
        $entry.Status = 'unknown'; $entry.Reason = "worktree remove failed: $($removeResult.Text)"
        $unknownList += "worktree remove failed: $wtPath [$($wt.branch)]"
        $cleanupErrors += "worktree remove failed: $wtPath ($($removeResult.Text))"
        $worktreeCleanup += [pscustomobject]$entry
        continue
    }
    $deletedWorktrees += $wtPath
    if ($isMergedCandidate) { $deleteList += "worktree: $wtPath [$($wt.branch)]" }
    else { $deleteList += "abandoned worktree (branch kept): $wtPath [$($wt.branch)]" }
    $branchReadyForCargoCleanup = $false
    if ($isMergedCandidate) {
        $branchDelete = Remove-LocalBranchSafely $wt.branch
        if ($branchDelete.Ok) {
            $entry.Status = 'deleted'; $entry.Reason = 'clean, merged into origin/main, no open PR'
            $deletedBranches += $wt.branch
            $deleteList += "branch: $($wt.branch)"
            $branchReadyForCargoCleanup = $true
        } else {
            $reason = "worktree removed; branch -d refused: $($branchDelete.Output)"
            if ($branchDelete.Note) { $reason += "; $($branchDelete.Note)" }
            $entry.Status = 'unknown'; $entry.Reason = $reason
            $unknownList += "worktree removed but branch not deleted: $($wt.branch)"
            $cleanupErrors += "branch -d refused after worktree remove: $($wt.branch)"
        }
    } else {
        $entry.Status = 'deleted'; $entry.Reason = 'clean abandoned branch worktree removed (PR closed without merge); branch kept'
        $entry.BranchKept = $true
        $abandonedWorktreeBranches[[string]$wt.branch] = $true
        $abandonedBranchAudit += [pscustomobject][ordered]@{
            Branch = [string]$wt.branch
            Lifecycle = 'abandoned'
            Worktree = 'removed'
            BranchStatus = 'kept'
            Reason = 'PR closed without merge; worktree removed, branch ref retained'
        }
        $keepList += "abandoned branch kept: $($wt.branch) [closed unmerged PR; worktree removed]"
        $branchReadyForCargoCleanup = $true
    }
    if ($branchReadyForCargoCleanup) {
        $lifecycleName = 'merged'
        if (!$isMergedCandidate) { $lifecycleName = 'abandoned' }
        $historicalCargo = Remove-HistoricalBranchCargoTarget -BranchName ([string]$wt.branch) -ActiveJobBranches $activeJobBranches -ActiveJobCargoTargets $activeJobCargoTargets -UncertainJobManifestCount $uncertainOtherJobManifests.Count -Lifecycle $lifecycleName
        $historicalCargoTargetCleanups += $historicalCargo
        $entry.CargoTarget = $historicalCargo
        if ($historicalCargo.Status -eq 'deleted') {
            $deleteList += "historical cargo target: $($historicalCargo.ExpectedPath) [$($wt.branch)] ($($historicalCargo.Files) files, $($historicalCargo.Bytes) bytes)"
        } elseif ($historicalCargo.Status -eq 'already_absent') {
            $deleteList += "historical cargo target already absent: $($historicalCargo.ExpectedPath) [$($wt.branch)]"
        } elseif ($historicalCargo.Status -eq 'failed') {
            $unknownList += "historical cargo target cleanup failed: $($historicalCargo.ExpectedPath) [$($wt.branch)] ($($historicalCargo.Reason))"
            $cleanupErrors += "historical cargo target cleanup failed: $($historicalCargo.ExpectedPath) [$($wt.branch)]"
        } else {
            $unknownList += "historical cargo target kept (UNKNOWN): $($historicalCargo.ExpectedPath) [$($wt.branch)] ($($historicalCargo.Reason))"
            $keepList += "historical cargo target: $($historicalCargo.ExpectedPath) [$($wt.branch)] (KEEP)"
        }
        if ($historicalCargo.LegacyPath -and (Test-Path -LiteralPath $historicalCargo.LegacyPath)) {
            $keepList += "legacy historical cargo target: $($historicalCargo.LegacyPath) [$($wt.branch)] (legacy slug KEEP)"
        }
    }
    $worktreeCleanup += [pscustomobject]$entry
}

# 4) Audit all remaining local branches and safely delete merged, non-protected branches without open PRs.
$mergedBranches = @()
if ($originMainOk) {
    $mergedProbeAll = Invoke-GitQuiet $repoRoot @('branch', '--merged', 'origin/main', '--format=%(refname:short)')
    if ($mergedProbeAll.ExitCode -ne 0) { throw 'Cannot list merged branches' }
    $mergedBranches = @($mergedProbeAll.Output)
}
$mergedSet = @{}
foreach ($mergedName in $mergedBranches) { if ($mergedName) { $mergedSet[$mergedName.Trim()] = $true } }
$allLocalProbe = Invoke-GitQuiet $repoRoot @('for-each-ref', 'refs/heads', '--format=%(refname:short)')
if ($allLocalProbe.ExitCode -ne 0) { throw 'Cannot list local branches' }
$allLocalBranches = @($allLocalProbe.Output)
$checkedOutNow = @((Parse-Worktrees $repoRoot) | ForEach-Object { $_.branch } | Where-Object { $_ })

foreach ($rawBranch in $allLocalBranches) {
    $candidateBranch = $rawBranch.Trim()
    if (!$candidateBranch) { continue }
    $headProbe = Invoke-GitQuiet $repoRoot @('rev-parse', '--verify', '--quiet', $candidateBranch)
    $branchHead = (($headProbe.Output -join '') -replace '\s', '')
    if ($headProbe.ExitCode -ne 0 -or !$branchHead) {
        if (!(Test-LocalBranchExists $candidateBranch)) {
            $goneAudit = [ordered]@{
                Branch = $candidateBranch
                Head = $null
                MergedIntoOriginMain = $false
                Status = 'gone'
                Reason = 'branch removed concurrently'
            }
            $branchAudit += [pscustomobject]$goneAudit
            continue
        }
    }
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
    if ($activeJobBranches -contains $candidateBranch) {
        $audit.Status = 'unknown'; $audit.Reason = 'active job references branch'
        $skippedBranches += "active job references branch: $candidateBranch"
        $unknownList += "branch skipped (active job reference): $candidateBranch"
        $branchAudit += [pscustomobject]$audit
        continue
    }
    if ($preservedJobBranches -contains $candidateBranch) {
        $audit.Status = 'unknown'; $audit.Reason = 'preserved parallel-delivery job branch'
        $skippedBranches += "preserved job branch: $candidateBranch"
        $unknownList += "branch skipped (preserved job branch): $candidateBranch"
        $branchAudit += [pscustomobject]$audit
        continue
    }
    if (!$mergedSet.ContainsKey($candidateBranch)) {
        if (!$prSet.Ok) {
            $audit.Lifecycle = 'unknown'
            $audit.AbandonedState = 'unknown'
            $audit.Reason = 'not merged into origin/main; open PR state UNKNOWN'
            $audit.Reason += " ($($prSet.Reason))"
        } elseif ($prSet.Branches.ContainsKey($candidateBranch)) {
            $audit.Lifecycle = 'open_pr'
            $audit.Reason = 'not merged into origin/main; open PR'
            $skippedBranches += "open PR: $candidateBranch"
        } elseif ($abandonedBranches.ContainsKey($candidateBranch)) {
            $audit.Lifecycle = 'abandoned'
            $audit.Reason = 'abandoned candidate: PR closed without merge; branch kept (never delete unmerged branch)'
            if (!$abandonedWorktreeBranches.ContainsKey($candidateBranch)) {
                $keepList += "abandoned branch kept: $candidateBranch"
            }
            if ($abandonedWorktreeBranches.ContainsKey($candidateBranch)) {
                $existingCargo = @($historicalCargoTargetCleanups | Where-Object { $_.Branch -eq $candidateBranch } | Select-Object -First 1)
                if ($existingCargo.Count -gt 0) { $audit.CargoTarget = $existingCargo[0] }
            } else {
                $historicalCargo = Remove-HistoricalBranchCargoTarget -BranchName $candidateBranch -ActiveJobBranches $activeJobBranches -ActiveJobCargoTargets $activeJobCargoTargets -UncertainJobManifestCount $uncertainOtherJobManifests.Count -Lifecycle 'abandoned'
                $historicalCargoTargetCleanups += $historicalCargo
                $audit.CargoTarget = $historicalCargo
                if ($historicalCargo.Status -eq 'deleted') {
                    $deleteList += "historical cargo target: $($historicalCargo.ExpectedPath) [$candidateBranch] ($($historicalCargo.Files) files, $($historicalCargo.Bytes) bytes)"
                } elseif ($historicalCargo.Status -eq 'already_absent') {
                    $deleteList += "historical cargo target already absent: $($historicalCargo.ExpectedPath) [$candidateBranch]"
                } elseif ($historicalCargo.Status -eq 'failed') {
                    $unknownList += "historical cargo target cleanup failed: $($historicalCargo.ExpectedPath) [$candidateBranch] ($($historicalCargo.Reason))"
                    $cleanupErrors += "historical cargo target cleanup failed: $($historicalCargo.ExpectedPath) [$candidateBranch]"
                } else {
                    $unknownList += "historical cargo target kept (UNKNOWN): $($historicalCargo.ExpectedPath) [$candidateBranch] ($($historicalCargo.Reason))"
                    $keepList += "historical cargo target: $($historicalCargo.ExpectedPath) [$candidateBranch] (KEEP)"
                }
                if ($historicalCargo.LegacyPath -and (Test-Path -LiteralPath $historicalCargo.LegacyPath)) {
                    $keepList += "legacy historical cargo target: $($historicalCargo.LegacyPath) [$candidateBranch] (legacy slug KEEP)"
                }
                $abandonedBranchAudit += [pscustomobject][ordered]@{
                    Branch = $candidateBranch
                    Lifecycle = 'abandoned'
                    Worktree = 'kept_or_absent'
                    BranchStatus = 'kept'
                    Reason = 'PR closed without merge; branch ref retained'
                    CargoTargetStatus = $historicalCargo.Status
                }
            }
        } elseif (!$closedPrSet.Ok) {
            $audit.Lifecycle = 'unknown'
            $audit.AbandonedState = 'unknown'
            $audit.Reason = 'not merged into origin/main; abandoned state UNKNOWN'
            $audit.Reason += " ($($closedPrSet.Reason))"
        } else {
            $audit.Lifecycle = 'unmerged'
            $audit.Reason = 'not merged into origin/main'
        }
        $branchAudit += [pscustomobject]$audit
        continue
    }
    if ($checkedOutNow -contains $candidateBranch) {
        $audit.Reason = 'checked out in worktree'
        $skippedBranches += "checked out in worktree: $candidateBranch"
        $branchAudit += [pscustomobject]$audit
        continue
    }
    $uniqueProbe = Invoke-GitQuiet $repoRoot @('rev-list', ("origin/main..$candidateBranch"))
    if ($uniqueProbe.ExitCode -ne 0) {
        $audit.Status = 'unknown'; $audit.Reason = 'unique commit check failed'
        $unknownList += "branch skipped (unique commit check UNKNOWN): $candidateBranch"
        $branchAudit += [pscustomobject]$audit
        continue
    }
    $unique = @($uniqueProbe.Output)
    if ($unique.Count -gt 0) {
        $audit.Reason = 'unique commits not in origin/main'
        $skippedBranches += "unique commits not in origin/main: $candidateBranch"
        $branchAudit += [pscustomobject]$audit
        continue
    }
    if (!$prSet.Ok) {
        $audit.Status = 'unknown'; $audit.Reason = "open PR query failed: $($prSet.Reason)"
        $skippedBranches += "open PR query failed: $candidateBranch"
        $unknownList += "branch skipped (open PR query UNKNOWN): $candidateBranch"
        $branchAudit += [pscustomobject]$audit
        continue
    }
    if ($prSet.Branches.ContainsKey($candidateBranch)) {
        $audit.Reason = 'open PR'
        $skippedBranches += "open PR: $candidateBranch"
        $branchAudit += [pscustomobject]$audit
        continue
    }
    if ($uncertainOtherJobManifests.Count -gt 0) {
        $audit.Status = 'unknown'; $audit.Reason = 'other job manifest UNKNOWN'
        $skippedBranches += "other job manifest UNKNOWN: $candidateBranch"
        $unknownList += "branch skipped (other job manifest UNKNOWN): $candidateBranch"
        $branchAudit += [pscustomobject]$audit
        continue
    }
    $branchDelete = Remove-LocalBranchSafely $candidateBranch
    if ($branchDelete.Ok) {
        $audit.Lifecycle = 'merged'
        $audit.Status = 'deleted'; $audit.Reason = 'merged into origin/main, no open PR, no worktree checkout'
        $deletedBranches += $candidateBranch
        $deleteList += "branch: $candidateBranch"
        $historicalCargo = Remove-HistoricalBranchCargoTarget -BranchName $candidateBranch -ActiveJobBranches $activeJobBranches -ActiveJobCargoTargets $activeJobCargoTargets -UncertainJobManifestCount $uncertainOtherJobManifests.Count -Lifecycle 'merged'
        $historicalCargoTargetCleanups += $historicalCargo
        $audit.CargoTarget = $historicalCargo
        if ($historicalCargo.Status -eq 'deleted') {
            $deleteList += "historical cargo target: $($historicalCargo.ExpectedPath) [$candidateBranch] ($($historicalCargo.Files) files, $($historicalCargo.Bytes) bytes)"
        } elseif ($historicalCargo.Status -eq 'already_absent') {
            $deleteList += "historical cargo target already absent: $($historicalCargo.ExpectedPath) [$candidateBranch]"
        } elseif ($historicalCargo.Status -eq 'failed') {
            $unknownList += "historical cargo target cleanup failed: $($historicalCargo.ExpectedPath) [$candidateBranch] ($($historicalCargo.Reason))"
            $cleanupErrors += "historical cargo target cleanup failed: $($historicalCargo.ExpectedPath) [$candidateBranch]"
        } else {
            $unknownList += "historical cargo target kept (UNKNOWN): $($historicalCargo.ExpectedPath) [$candidateBranch] ($($historicalCargo.Reason))"
            $keepList += "historical cargo target: $($historicalCargo.ExpectedPath) [$candidateBranch] (KEEP)"
        }
        if ($historicalCargo.LegacyPath -and (Test-Path -LiteralPath $historicalCargo.LegacyPath)) {
            $keepList += "legacy historical cargo target: $($historicalCargo.LegacyPath) [$candidateBranch] (legacy slug KEEP)"
        }
    } else {
        $auditReason = "git branch -d refused: $($branchDelete.Output)"
        if ($branchDelete.Note) { $auditReason += "; $($branchDelete.Note)" }
        $audit.Status = 'unknown'; $audit.Reason = $auditReason
        $skippedBranches += "git branch -d refused: $candidateBranch"
        $unknownList += "branch not deleted: $candidateBranch ($($branchDelete.Output))"
        $cleanupErrors += "git branch -d refused: $candidateBranch"
    }
    $branchAudit += [pscustomobject]$audit
}

# 5) Audit state after cleanup and build KEEP/UNKNOWN lists.
}
$worktreesAfter = @()
if (!$deferredMode) {
foreach ($wt in @(Parse-Worktrees $repoRoot)) {
    $exists = Test-Path -LiteralPath $wt.path
    $dirty = $null
    if ($exists) { $dirty = @(& git -C $wt.path status --porcelain 2>$null).Count }
    $worktreesAfter += [pscustomobject]@{
        path = $wt.path; branch = $wt.branch; head = $wt.head; exists = $exists; changedEntries = $dirty
    }
    if ($exists) { $keepList += "worktree: $($wt.path) [$($wt.branch)]" } else { $unknownList += "worktree path missing: $($wt.path)" }
}
}
foreach ($protected in $ProtectedBranches) { $keepList += "protected branch: $protected" }
foreach ($prefix in $ProtectedPrefixes) { $keepList += "protected branch prefix: $prefix" }
$mainStatus = @(& git -C $repoRoot status --porcelain)
$keepList += "main worktree: $repoRoot (untracked/changed entries: $($mainStatus.Count))"
foreach ($protectedPath in @(
    'C:\Users\Jerry\AppData\Local\com.just2512.fundbollledger',
    'C:\Users\Jerry\AppData\Local\com.just2512.fundbollledger\EBWebView',
    'C:\Users\Jerry\AppData\Roaming\com.just2512.fundbollledger',
    'C:\Users\Jerry\.claude',
    'C:\Users\Jerry\.claude.json',
    'C:\Users\Jerry\.fund-boll-ledger',
    'D:\ProgramData\cargo',
    'D:\ProgramData\rustup',
    'D:\fund-boll-ledger-data\cache',
    'D:\fund-boll-ledger-data\android',
    'D:\fund-boll-ledger-data\claude',
    'D:\fund-boll-ledger-data\recovery',
    'D:\fund-boll-ledger-data\migration-backup',
    'D:\fund-boll-ledger\artifacts'
)) {
    if (Test-Path -LiteralPath $protectedPath) { $keepList += "protected data: $protectedPath" }
}
$legacyTemp = Join-Path $dataRoot 'tmp'
if (Test-Path -LiteralPath $legacyTemp) { $unknownList += "legacy shared temp remains untouched: $legacyTemp" }
foreach ($skip in $skippedBranches) { $unknownList += "branch skip: $skip" }

# Real C: file system boundary evidence: compare the start-task baseline with the state after the job.
# This is a known-path snapshot, not a whole-disk zero-write proof; unreadable paths stay UNKNOWN.
# Scheduler deferred mode skips the per-worker after scan; the scheduler captures the batch after/before.
$cDriveAfter = $null
$cDriveComparison = $null
$cDriveBaselineCapturedAt = $null
if ($deferredMode) {
    $cDriveComparison = [pscustomobject][ordered]@{
        Status = 'deferred_to_scheduler_batch_audit'
        ChangedPaths = @()
        UnreadablePaths = @()
        Deferred = $true
        Reason = 'deferred_to_scheduler_batch_audit: parallel context deferred mode; scheduler captures batch-level C: guard before/after'
    }
} else {
    if ($null -ne $cDriveBefore) { $cDriveBaselineCapturedAt = $cDriveBefore.CapturedAt }
    try {
        $cDriveAfter = Get-CDriveGuardSnapshot
        $cDriveComparison = Compare-CDriveGuardSnapshots -Before $cDriveBefore -After $cDriveAfter
    } catch {
        $cDriveComparison = [pscustomobject][ordered]@{
            Status = 'unknown'
            ChangedPaths = @()
            UnreadablePaths = @()
            Reason = "C: guard snapshot failed: $($_.Exception.Message)"
        }
    }
    if ($cDriveComparison.Status -eq 'unchanged') {
        $keepList += "c-drive guard: $($cDriveComparison.Reason) ($(@($cDriveAfter.Paths).Count) known C: paths)"
    } elseif ($cDriveComparison.Status -eq 'changed') {
        $unknownList += "c-drive guard CHANGED (UNKNOWN): $($cDriveComparison.ChangedPaths -join '; ')"
    } else {
        $unknownList += "c-drive guard UNKNOWN: $($cDriveComparison.Reason) $($cDriveComparison.UnreadablePaths -join '; ')"
    }
}
if ($manifest.PSObject.Properties['WriteScopeWarnings']) {
    foreach ($writeWarning in @($manifest.WriteScopeWarnings)) {
        if ($writeWarning) { $unknownList += "write scope warning (UNKNOWN): $writeWarning" }
    }
}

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
$manifest | Add-Member -NotePropertyName GitFetch -NotePropertyValue $gitFetchRecord -Force
$openPrRecord = [ordered]@{
    Ok = [bool]$prSet.Ok
    Count = @($prSet.Branches.Keys).Count
    Reason = $prSet.Reason
}
$closedPrRecord = [ordered]@{
    Ok = [bool]$closedPrSet.Ok
    UnmergedClosedCount = @($closedPrSet.Branches.Keys).Count
    Reason = $closedPrSet.Reason
}
if ($deferredMode) {
    $openPrRecord['Status'] = 'deferred_to_scheduler_batch_audit'
    $openPrRecord['Deferred'] = $true
    $openPrRecord['Skipped'] = $true
    $closedPrRecord['Status'] = 'deferred_to_scheduler_batch_audit'
    $closedPrRecord['Deferred'] = $true
    $closedPrRecord['Skipped'] = $true
}
$manifest | Add-Member -NotePropertyName OpenPrQuery -NotePropertyValue $openPrRecord -Force
$manifest | Add-Member -NotePropertyName ClosedPrQuery -NotePropertyValue $closedPrRecord -Force
$cDriveGuardRecord = [ordered]@{
    BaselineCapturedAt = $cDriveBaselineCapturedAt
    Before = $cDriveBefore
    After = $cDriveAfter
    Comparison = $cDriveComparison
}
if ($deferredMode) {
    $cDriveGuardRecord['Status'] = 'deferred'
    $cDriveGuardRecord['Deferred'] = $true
    $cDriveGuardRecord['DeferredReason'] = 'deferred_to_scheduler_batch_audit: parallel context deferred mode; scheduler captures batch-level C: guard before/after'
    $cDriveGuardRecord['Scope'] = 'scheduler_batch'
}
$manifest | Add-Member -NotePropertyName CDriveGuard -NotePropertyValue $cDriveGuardRecord -Force
$manifest | Add-Member -NotePropertyName Cleanup -NotePropertyValue ([ordered]@{
    JobTemp = $expectedTemp
    CleanBuildOutputs = [bool]$CleanBuildOutputs
    CargoTarget = $cargoTargetCleanup
    HistoricalTargets = @($historicalCargoTargetCleanups)
    Errors = @($cleanupErrors)
}) -Force
$branchCleanupRecord = [ordered]@{
    Deleted = @($deletedBranches)
    Skipped = @($skippedBranches)
    Protected = @($ProtectedBranches)
    ProtectedPrefixes = @($ProtectedPrefixes)
    AllLocalBranches = @($branchAudit)
    Abandoned = @($abandonedBranchAudit)
}
$worktreeCleanupRecord = [ordered]@{
    Deleted = @($deletedWorktrees)
    AllCandidates = @($worktreeCleanup)
}
if ($deferredMode) {
    $branchCleanupRecord['Status'] = 'deferred_to_scheduler_batch_audit'
    $branchCleanupRecord['Deferred'] = $true
    $branchCleanupRecord['Reason'] = 'parallel context deferred mode: historical branch cleanup audit skipped for this worker; no branches deleted'
    $worktreeCleanupRecord['Status'] = 'deferred_to_scheduler_batch_audit'
    $worktreeCleanupRecord['Deferred'] = $true
    $worktreeCleanupRecord['Reason'] = 'parallel context deferred mode: historical worktree cleanup audit skipped for this worker; no worktrees deleted'
}
$manifest | Add-Member -NotePropertyName BranchCleanup -NotePropertyValue $branchCleanupRecord -Force
$manifest | Add-Member -NotePropertyName WorktreeCleanup -NotePropertyValue $worktreeCleanupRecord -Force
$manifest | Add-Member -NotePropertyName WorktreesAfter -NotePropertyValue @($worktreesAfter) -Force
if ($deferredMode) {
    $parallelContextRunId = ''
    $parallelContextFile = ''
    if ($parallelContext.PSObject.Properties['RunId']) { $parallelContextRunId = [string]$parallelContext.RunId }
    if ($parallelContext.PSObject.Properties['SharedContextFile']) { $parallelContextFile = [string]$parallelContext.SharedContextFile }
    $manifest | Add-Member -NotePropertyName DeferredAudit -NotePropertyValue ([ordered]@{
        Mode = 'parallel_context_deferred'
        Reason = 'PreserveWorktreeOnFinish parallel batch: batch-wide audits deferred to scheduler; per-job temp/build/cargo protections still executed'
        RunId = $parallelContextRunId
        SharedContextFile = $parallelContextFile
        Skipped = @('GitFetchOriginMain', 'OpenPrQuery', 'ClosedPrQuery', 'HistoricalWorktreeCleanup', 'HistoricalBranchCleanup', 'WorktreesAfter', 'CDriveGuardAfter')
    }) -Force
}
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
Write-Host "Cargo target cleanup: $($cargoTargetCleanup.Status) - $($cargoTargetCleanup.Reason)"
Write-Host "C drive guard: $($cDriveComparison.Status) - $($cDriveComparison.Reason)"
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
