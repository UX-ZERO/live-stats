#requires -Version 5.1

[CmdletBinding()]
param(
    [ValidateSet('Menu', 'Install', 'Once', 'Uninstall')]
    [string]$Mode = 'Menu',

    [ValidateRange(1024, 65535)]
    [int]$Port = 8766,

    [switch]$Background
)

$ErrorActionPreference = 'Stop'

$script:ServiceName = 'LiveStatsLocal'
$script:TaskName = 'LiveStatsLocal'
$script:InstallDirectory = Join-Path $env:LOCALAPPDATA 'LiveStatsLocal'
$script:InstalledScript = Join-Path $script:InstallDirectory 'LiveStats-Local.ps1'
$script:LauncherScript = Join-Path $script:InstallDirectory 'LiveStats-Launcher.vbs'
$script:LogFile = Join-Path $script:InstallDirectory 'LiveStats-Local.log'

$script:DiscordProcessNames = @(
    'Discord',
    'DiscordDevelopment',
    'DiscordPTB',
    'DiscordCanary'
)

$script:PreviousProcessCpu = @{}
$script:PreviousProcessSampleAt = Get-Date
$script:ProcessorCount = [Math]::Max(1, [Environment]::ProcessorCount)

function Write-LiveStatsLog {
    param(
        [string]$Message,
        [string]$Level = 'INFO'
    )

    try {
        if (-not (Test-Path -LiteralPath $script:InstallDirectory)) {
            New-Item -ItemType Directory -Path $script:InstallDirectory -Force | Out-Null
        }

        $line = '{0} [{1}] {2}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Level, $Message

        Add-Content -LiteralPath $script:LogFile -Value $line -Encoding UTF8
    }
    catch {}
}

function Write-Section {
    param([string]$Message)

    Write-Host ''
    Write-Host ('=' * 58) -ForegroundColor DarkGray
    Write-Host " $Message" -ForegroundColor Cyan
    Write-Host ('=' * 58) -ForegroundColor DarkGray
}

function Get-PowerShellPath {
    $path = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'

    if (Test-Path -LiteralPath $path) {
        return $path
    }

    throw 'Windows PowerShell could not be located.'
}

function Get-WScriptPath {
    $path = Join-Path $env:SystemRoot 'System32\wscript.exe'

    if (Test-Path -LiteralPath $path) {
        return $path
    }

    throw 'Windows Script Host (wscript.exe) could not be located.'
}

function New-LiveStatsBackgroundLauncher {
    if (-not (Test-Path -LiteralPath $script:InstalledScript)) {
        throw 'The installed Live Stats PowerShell script could not be found.'
    }

    $powershell = Get-PowerShellPath

    $commandLine = '"{0}" -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "{1}" -Mode Once -Background -Port {2}' -f `
        $powershell,
        $script:InstalledScript,
        $Port

    # Double quotes inside a VBScript string must be escaped.
    $escapedCommandLine = $commandLine.Replace('"', '""')

    $vbScript = @"
Option Explicit

Dim shell
Dim exitCode

Set shell = CreateObject("WScript.Shell")

exitCode = shell.Run("$escapedCommandLine", 0, True)

WScript.Quit exitCode
"@

    # Unicode encoding preserves paths containing non-ASCII characters.
    [System.IO.File]::WriteAllText(
        $script:LauncherScript,
        $vbScript,
        [System.Text.Encoding]::Unicode
    )

    Write-LiveStatsLog 'The hidden Windows Script Host launcher was created.'
}

function Test-LiveStatsEndpoint {
    $client = $null
    $reader = $null
    $async = $null

    try {
        $client = [System.Net.Sockets.TcpClient]::new()

        $async = $client.BeginConnect(
            '127.0.0.1',
            $Port,
            $null,
            $null
        )

        if (-not $async.AsyncWaitHandle.WaitOne(1000)) {
            return $false
        }

        $client.EndConnect($async)

        $stream = $client.GetStream()
        $stream.ReadTimeout = 1500
        $stream.WriteTimeout = 1500

        $request = "GET /health HTTP/1.1`r`nHost: 127.0.0.1`r`nConnection: close`r`n`r`n"
        $requestBytes = [System.Text.Encoding]::ASCII.GetBytes($request)

        $stream.Write($requestBytes, 0, $requestBytes.Length)
        $stream.Flush()

        $reader = [System.IO.StreamReader]::new(
            $stream,
            [System.Text.Encoding]::ASCII,
            $false,
            1024,
            $true
        )

        $statusLine = $reader.ReadLine()

        return ($statusLine -match '^HTTP/1\.[01] 200\b')
    }
    catch {
        return $false
    }
    finally {
        if ($reader) {
            $reader.Dispose()
        }

        if ($client) {
            $client.Close()
        }

        if ($async -and $async.AsyncWaitHandle) {
            $async.AsyncWaitHandle.Close()
        }
    }
}

function Start-LiveStatsTask {
    try {
        if (Test-LiveStatsEndpoint) {
            Write-Host 'Live Stats is already responding.' -ForegroundColor Green
            Write-LiveStatsLog 'The telemetry endpoint was already responding.'
            return $true
        }

        $task = Get-ScheduledTask -TaskName $script:TaskName -ErrorAction Stop

        if ($task.State -eq 'Running') {
            Write-LiveStatsLog 'The task was running without a responding endpoint. Restarting it.' 'WARN'

            Stop-ScheduledTask -TaskName $script:TaskName -ErrorAction SilentlyContinue
            Start-Sleep -Milliseconds 750
        }

        Start-ScheduledTask -TaskName $script:TaskName

        $deadline = (Get-Date).AddSeconds(20)

        while ((Get-Date) -lt $deadline) {
            if (Test-LiveStatsEndpoint) {
                Write-Host 'Live Stats is running invisibly in the background.' -ForegroundColor Green
                Write-LiveStatsLog 'The background telemetry service started successfully.'
                return $true
            }

            Start-Sleep -Milliseconds 300
        }

        Write-LiveStatsLog 'The background task did not make the endpoint available within 20 seconds.' 'ERROR'

        Write-Warning 'The server did not become available within 20 seconds.'
        Write-Warning "Check: $script:LogFile"

        return $false
    }
    catch {
        Write-LiveStatsLog "Could not start the scheduled task: $($_.Exception.Message)" 'ERROR'
        Write-Warning "Could not start Live Stats: $($_.Exception.Message)"
        return $false
    }
}

function Stop-InstalledLiveStats {
    # First stop the scheduled task and its launcher.
    try {
        $task = Get-ScheduledTask -TaskName $script:TaskName -ErrorAction SilentlyContinue

        if ($task) {
            Stop-ScheduledTask -TaskName $script:TaskName -ErrorAction SilentlyContinue
        }
    }
    catch {}

    Start-Sleep -Milliseconds 500

    # Then terminate any detached PowerShell server left behind by an older installation.
    try {
        $processes = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)

        foreach ($process in $processes) {
            if ($null -eq $process.CommandLine) {
                continue
            }

            $commandLine = [string]$process.CommandLine

            $matchesInstalledScript = $commandLine.IndexOf(
                $script:InstalledScript,
                [StringComparison]::OrdinalIgnoreCase
            ) -ge 0

            $matchesOldLiveStatsServer = (
                $commandLine -match '(?i)LiveStats-Local\.ps1' -and
                $commandLine -match '(?i)-Mode\s+Once'
            )

            $matchesLauncher = $commandLine.IndexOf(
                $script:LauncherScript,
                [StringComparison]::OrdinalIgnoreCase
            ) -ge 0

            if (
                $matchesInstalledScript -or
                $matchesOldLiveStatsServer -or
                $matchesLauncher
            ) {
                $processId = [int]$process.ProcessId

                if ($processId -ne $PID) {
                    Stop-Process -Id $processId -Force -ErrorAction SilentlyContinue
                }
            }
        }
    }
    catch {}

    Start-Sleep -Milliseconds 500
}

function Install-LiveStats {
    Write-Section 'INSTALL LIVE STATS'

    if (-not $PSCommandPath -or -not (Test-Path -LiteralPath $PSCommandPath)) {
        throw 'The script must be saved as a .ps1 file before installation.'
    }

    if (-not (Test-Path -LiteralPath $script:InstallDirectory)) {
        New-Item -ItemType Directory -Path $script:InstallDirectory -Force | Out-Null
    }

    $sourcePath = [System.IO.Path]::GetFullPath($PSCommandPath)
    $destinationPath = [System.IO.Path]::GetFullPath($script:InstalledScript)

    Write-LiveStatsLog 'Starting installation.'

    # Stop an older server before replacing its script or launcher.
    Stop-InstalledLiveStats

    if ($sourcePath -ne $destinationPath) {
        Copy-Item -LiteralPath $sourcePath -Destination $destinationPath -Force
    }

    # Generate the hidden launcher.
    New-LiveStatsBackgroundLauncher

    $wscript = Get-WScriptPath
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name

    # Task Scheduler launches WScript, not PowerShell directly.
    # WScript launches the PowerShell server with window style 0 (hidden).
    # It waits for PowerShell to finish so Task Scheduler tracks the lifetime.
    $arguments = '//B //NoLogo "{0}"' -f $script:LauncherScript

    $action = New-ScheduledTaskAction `
        -Execute $wscript `
        -Argument $arguments `
        -WorkingDirectory $script:InstallDirectory

    # Start when the current Windows user signs in.
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $identity

    $principal = New-ScheduledTaskPrincipal `
        -UserId $identity `
        -LogonType Interactive `
        -RunLevel Limited

    # Keep the task alive without a runtime limit.
    # Restart it after an unexpected failure.
    $settings = New-ScheduledTaskSettingsSet `
        -StartWhenAvailable `
        -AllowStartIfOnBatteries `
        -DontStopIfGoingOnBatteries `
        -ExecutionTimeLimit ([TimeSpan]::Zero) `
        -MultipleInstances IgnoreNew `
        -RestartCount 3 `
        -RestartInterval ([TimeSpan]::FromMinutes(1))

    Register-ScheduledTask `
        -TaskName $script:TaskName `
        -Action $action `
        -Trigger $trigger `
        -Principal $principal `
        -Settings $settings `
        -Description 'Runs the Live Stats telemetry server invisibly in the current Windows user session.' `
        -Force | Out-Null

    Write-LiveStatsLog "Scheduled task registered for $identity."
    Write-LiveStatsLog "Configured endpoint: http://127.0.0.1:$Port/stats"

    Write-Host 'Installation completed.' -ForegroundColor Green
    Write-Host "Installed directory: $script:InstallDirectory" -ForegroundColor Gray
    Write-Host "Startup task: $script:TaskName" -ForegroundColor Gray
    Write-Host "Endpoint: http://127.0.0.1:$Port/stats" -ForegroundColor Cyan
    Write-Host ''
    Write-Host 'Starting the invisible background server...' -ForegroundColor Yellow

    $started = Start-LiveStatsTask

    if (-not $started) {
        throw "Live Stats could not be verified as running. Check $script:LogFile"
    }

    Write-Host ''
    Write-Host 'Live Stats is running independently of this installer.' -ForegroundColor Green
    Write-Host 'The installer will now close.' -ForegroundColor Green

    Write-LiveStatsLog 'Installation completed and the server passed its health check.'
}

function Uninstall-LiveStats {
    Write-Section 'UNINSTALL LIVE STATS'

    Write-LiveStatsLog 'Starting uninstallation.'

    try {
        Stop-InstalledLiveStats

        Unregister-ScheduledTask `
            -TaskName $script:TaskName `
            -Confirm:$false `
            -ErrorAction SilentlyContinue

        Write-Host 'Startup task removed.' -ForegroundColor Green
    }
    catch {
        Write-Warning "Task removal encountered an issue: $($_.Exception.Message)"
    }

    Start-Sleep -Milliseconds 500

    try {
        if (Test-Path -LiteralPath $script:InstallDirectory) {
            Remove-Item -LiteralPath $script:InstallDirectory -Recurse -Force
        }

        Write-Host 'The installed Live Stats files need manual removal.' -ForegroundColor Green
    }
    catch {
        Write-Warning "Could not remove the installation folder: $($_.Exception.Message)"
    }

    Write-Host ''
    Write-Host 'Live Stats automatic startup has been removed.' -ForegroundColor Green
    Write-Host 'The original script has not been deleted.' -ForegroundColor Gray
}

function Show-Menu {
    Write-Section 'LIVE STATS LOCAL TELEMETRY'

    Write-Host '1. Install and start invisibly with Windows' -ForegroundColor Green
    Write-Host '2. Start once (visible current session)' -ForegroundColor Cyan
    Write-Host '3. Uninstall Live Stats' -ForegroundColor Red
    Write-Host '4. Exit' -ForegroundColor Gray
    Write-Host ''

    $choice = Read-Host 'Select an option'

    switch ($choice) {
        '1' {
            Install-LiveStats

            # Close the installer PowerShell session.
            # The separate hidden server process is not affected.
            exit 0
        }

        '2' {
            Start-LiveStatsServer
        }

        '3' {
            $confirmation = Read-Host 'Remove the startup task and installed files? (Y/N)'

            if ($confirmation -match '^(Y|YES)$') {
                Uninstall-LiveStats
            }
            else {
                Write-Host 'Uninstall cancelled.' -ForegroundColor Yellow
            }
        }

        '4' {
            exit 0
        }

        default {
            Write-Host 'Invalid option. No changes made.' -ForegroundColor Yellow
        }
    }
}

if (-not ('LiveStatsWin32' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class LiveStatsWin32
{
    [StructLayout(LayoutKind.Sequential)]
    public struct LASTINPUTINFO
    {
        public uint cbSize;
        public uint dwTime;
    }

    [DllImport("user32.dll")]
    public static extern bool GetLastInputInfo(ref LASTINPUTINFO inputInfo);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(
        IntPtr window,
        out uint processId
    );

    [DllImport("kernel32.dll")]
    public static extern uint GetTickCount();
}
'@
}

function Get-DiscordProcesses {
    try {
        return @(
            Get-Process -Name $script:DiscordProcessNames -ErrorAction SilentlyContinue |
            Sort-Object -Property Id -Unique
        )
    }
    catch {
        return @()
    }
}

function Get-IdleSeconds {
    try {
        $info = [LiveStatsWin32+LASTINPUTINFO]::new()
        $info.cbSize = [Runtime.InteropServices.Marshal]::SizeOf($info)

        if (-not [LiveStatsWin32]::GetLastInputInfo([ref]$info)) {
            return $null
        }

        $tick = [double][LiveStatsWin32]::GetTickCount()
        $idleMilliseconds = $tick - [double]$info.dwTime

        if ($idleMilliseconds -lt 0) {
            $idleMilliseconds += 4294967296.0
        }

        return [Math]::Round(
            [Math]::Max(0, $idleMilliseconds / 1000.0),
            1
        )
    }
    catch {
        return $null
    }
}

function Get-ForegroundProcess {
    try {
        $window = [LiveStatsWin32]::GetForegroundWindow()

        if ($window -eq [IntPtr]::Zero) {
            return $null
        }

        [uint32]$foregroundPid = 0

        [void][LiveStatsWin32]::GetWindowThreadProcessId(
            $window,
            [ref]$foregroundPid
        )

        if ($foregroundPid -eq 0) {
            return $null
        }

        $process = Get-Process -Id ([int]$foregroundPid) -ErrorAction SilentlyContinue

        if ($null -eq $process) {
            return $null
        }

        return [pscustomobject]@{
            Id   = [int]$foregroundPid
            Name = [string]$process.ProcessName
        }
    }
    catch {
        return $null
    }
}

function Get-SystemCpuPercent {
    try {
        $row = Get-CimInstance `
            -ClassName Win32_PerfFormattedData_PerfOS_Processor `
            -Filter "Name='_Total'" `
            -ErrorAction Stop |
            Select-Object -First 1

        if ($null -ne $row) {
            return [Math]::Round([double]$row.PercentProcessorTime, 1)
        }
    }
    catch {}

    try {
        $sample = Get-Counter `
            -Counter '\Processor(_Total)\% Processor Time' `
            -ErrorAction Stop

        $value = @($sample.CounterSamples)[0].CookedValue

        if ($null -ne $value) {
            return [Math]::Round([double]$value, 1)
        }
    }
    catch {}

    return $null
}

function Get-GpuEngineRows {
    try {
        $rows = @(
            Get-CimInstance `
                -ClassName Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine `
                -ErrorAction Stop
        )

        if ($rows.Count -gt 0) {
            return @(
                $rows | ForEach-Object {
                    [pscustomobject]@{
                        Name        = [string]$_.Name
                        Utilization = [double]$_.UtilizationPercentage
                    }
                }
            )
        }
    }
    catch {}

    try {
        $sample = Get-Counter `
            -Counter '\GPU Engine(*)\Utilization Percentage' `
            -ErrorAction Stop

        return @(
            $sample.CounterSamples | ForEach-Object {
                [pscustomobject]@{
                    Name        = [string]$_.InstanceName
                    Utilization = [double]$_.CookedValue
                }
            }
        )
    }
    catch {}

    return @()
}

function Get-GpuProcessMemoryRows {
    try {
        $rows = @(
            Get-CimInstance `
                -ClassName Win32_PerfFormattedData_GPUPerformanceCounters_GPUProcessMemory `
                -ErrorAction Stop
        )

        if ($rows.Count -gt 0) {
            return @(
                $rows | ForEach-Object {
                    [pscustomobject]@{
                        Name      = [string]$_.Name
                        Dedicated = [double]$_.DedicatedUsage
                        Shared    = [double]$_.SharedUsage
                    }
                }
            )
        }
    }
    catch {}

    try {
        $paths = @(
            '\GPU Process Memory(*)\Dedicated Usage',
            '\GPU Process Memory(*)\Shared Usage'
        )

        $sample = Get-Counter -Counter $paths -ErrorAction Stop

        return @(
            $sample.CounterSamples | ForEach-Object {
                $dedicated = ([string]$_.Path -match '\\Dedicated Usage$')

                [pscustomobject]@{
                    Name      = [string]$_.InstanceName
                    Dedicated = $(if ($dedicated) { [double]$_.CookedValue } else { 0.0 })
                    Shared    = $(if (-not $dedicated) { [double]$_.CookedValue } else { 0.0 })
                }
            }
        )
    }
    catch {}

    return @()
}

function Get-SystemGpuDedicatedBytes {
    try {
        $rows = @(
            Get-CimInstance `
                -ClassName Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory `
                -ErrorAction Stop
        )

        if ($rows.Count -gt 0) {
            return [double](($rows | Measure-Object -Property DedicatedUsage -Sum).Sum)
        }
    }
    catch {}

    try {
        $sample = Get-Counter `
            -Counter '\GPU Adapter Memory(*)\Dedicated Usage' `
            -ErrorAction Stop

        return [double]((
            $sample.CounterSamples |
            Measure-Object -Property CookedValue -Sum
        ).Sum)
    }
    catch {}

    return $null
}

function Get-LiveStats {
    $now = Get-Date
    $processes = @(Get-DiscordProcesses)
    $discordPids = @($processes | ForEach-Object { [int]$_.Id })

    $workingSet = 0.0
    $privateBytes = 0.0
    $currentCpu = @{}

    foreach ($process in $processes) {
        try {
            $process.Refresh()

            $workingSet += [double]$process.WorkingSet64
            $privateBytes += [double]$process.PrivateMemorySize64

            $currentCpu[[string]$process.Id] = [double]$process.TotalProcessorTime.TotalSeconds
        }
        catch {}
    }

    $elapsed = ($now - $script:PreviousProcessSampleAt).TotalSeconds
    $discordCpu = $null

    if ($elapsed -gt 0.1 -and $script:PreviousProcessCpu.Count -gt 0) {
        $cpuTotal = 0.0
        $hasCpuSample = $false

        foreach ($pidKey in $currentCpu.Keys) {
            if ($script:PreviousProcessCpu.ContainsKey($pidKey)) {
                $delta = [Math]::Max(
                    0.0,
                    $currentCpu[$pidKey] - $script:PreviousProcessCpu[$pidKey]
                )

                $cpuTotal += ($delta / $elapsed) * 100.0 / $script:ProcessorCount
                $hasCpuSample = $true
            }
        }

        if ($hasCpuSample) {
            $discordCpu = [Math]::Round(
                [Math]::Min(100.0, $cpuTotal),
                1
            )
        }
    }

    $script:PreviousProcessCpu = $currentCpu
    $script:PreviousProcessSampleAt = $now

    $systemCpu = Get-SystemCpuPercent
    $systemRamUsed = $null
    $systemRamTotal = $null
    $systemRamPercent = $null
    $systemUptime = $null

    try {
        $os = Get-CimInstance `
            -ClassName Win32_OperatingSystem `
            -ErrorAction Stop

        $systemRamTotal = [double]$os.TotalVisibleMemorySize * 1024.0
        $available = [double]$os.FreePhysicalMemory * 1024.0

        $systemRamUsed = [Math]::Max(
            0.0,
            $systemRamTotal - $available
        )

        if ($systemRamTotal -gt 0) {
            $systemRamPercent = [Math]::Round(
                ($systemRamUsed / $systemRamTotal) * 100.0,
                1
            )
        }

        $systemUptime = [Math]::Max(
            0.0,
            ($now - [datetime]$os.LastBootUpTime).TotalSeconds
        )
    }
    catch {}

    $gpuEngines = @(Get-GpuEngineRows)
    $systemGpuPercent = $null
    $discordGpuPercent = $null

    if ($gpuEngines.Count -gt 0) {
        $values = @(
            $gpuEngines |
            ForEach-Object { [double]$_.Utilization } |
            Where-Object { $_ -ge 0 }
        )

        if ($values.Count -gt 0) {
            $systemGpuPercent = [Math]::Round(
                [Math]::Min(
                    100.0,
                    [double](($values | Measure-Object -Maximum).Maximum)
                ),
                1
            )
        }

        $discordValues = @()

        foreach ($engine in $gpuEngines) {
            if ([string]$engine.Name -match '(?:^|_)pid_(\d+)(?:_|$)') {
                $enginePid = [int]$Matches[1]

                if ($discordPids -contains $enginePid) {
                    $discordValues += [double]$engine.Utilization
                }
            }
        }

        if ($discordValues.Count -gt 0) {
            $discordGpuPercent = [Math]::Round(
                [Math]::Min(
                    100.0,
                    [double](($discordValues | Measure-Object -Maximum).Maximum)
                ),
                1
            )
        }
    }

    $gpuProcessRows = @(Get-GpuProcessMemoryRows)
    $discordGpuDedicated = $null
    $discordGpuShared = $null

    if ($gpuProcessRows.Count -gt 0) {
        $dedicated = 0.0
        $shared = 0.0
        $found = $false

        foreach ($row in $gpuProcessRows) {
            if ([string]$row.Name -match '(?:^|_)pid_(\d+)(?:_|$)') {
                $memoryPid = [int]$Matches[1]

                if ($discordPids -contains $memoryPid) {
                    $dedicated += [double]$row.Dedicated
                    $shared += [double]$row.Shared
                    $found = $true
                }
            }
        }

        if ($found) {
            $discordGpuDedicated = $dedicated
            $discordGpuShared = $shared
        }
    }

    $systemGpuDedicated = Get-SystemGpuDedicatedBytes
    $adapters = @()

    try {
        $adapters = @(
            Get-CimInstance `
                -ClassName Win32_VideoController `
                -ErrorAction Stop |
            ForEach-Object { [string]$_.Name } |
            Where-Object { $_ }
        )
    }
    catch {}

    $foreground = Get-ForegroundProcess

    $foregroundName = if ($foreground) {
        [string]$foreground.Name
    }
    else {
        $null
    }

    $discordForeground = $false

    if ($foreground -and ($discordPids -contains [int]$foreground.Id)) {
        $discordForeground = $true
    }

    return [pscustomobject]@{
        service                  = 'LiveStatsLocal'
        version                  = 1
        timestamp                = $now.ToUniversalTime().ToString('o')
        systemCpuPercent         = $systemCpu
        systemRamUsedBytes       = $systemRamUsed
        systemRamTotalBytes      = $systemRamTotal
        systemRamPercent         = $systemRamPercent
        systemGpuPercent         = $systemGpuPercent
        systemGpuDedicatedMB     = $(if ($null -ne $systemGpuDedicated) { [Math]::Round($systemGpuDedicated / 1MB, 1) } else { $null })
        discordCpuPercent        = $discordCpu
        discordWorkingSetBytes   = $workingSet
        discordPrivateBytes      = $privateBytes
        discordGpuPercent        = $discordGpuPercent
        discordGpuDedicatedMB    = $(if ($null -ne $discordGpuDedicated) { [Math]::Round($discordGpuDedicated / 1MB, 1) } else { $null })
        discordGpuSharedMB       = $(if ($null -ne $discordGpuShared) { [Math]::Round($discordGpuShared / 1MB, 1) } else { $null })
        discordProcessCount      = $processes.Count
        gpuAdapterNames          = ($adapters -join ', ')
        foregroundProcess        = $foregroundName
        discordForeground        = $discordForeground
        userIdleSeconds          = Get-IdleSeconds
        systemUptimeSeconds      = $(if ($null -ne $systemUptime) { [Math]::Round($systemUptime, 0) } else { $null })
    }
}

function Send-HttpResponse {
    param(
        [System.Net.Sockets.NetworkStream]$Stream,
        [int]$StatusCode,
        [string]$StatusText,
        [string]$Json
    )

    $body = [System.Text.Encoding]::UTF8.GetBytes([string]$Json)

    $headerText = @(
        "HTTP/1.1 $StatusCode $StatusText"
        'Content-Type: application/json; charset=utf-8'
        'Cache-Control: no-store'
        'Access-Control-Allow-Origin: *'
        'Access-Control-Allow-Methods: GET, OPTIONS'
        'Access-Control-Allow-Headers: Content-Type'
        'Access-Control-Allow-Private-Network: true'
        'Access-Control-Max-Age: 600'
        'Connection: close'
        "Content-Length: $($body.Length)"
        ''
        ''
    ) -join "`r`n"

    $header = [System.Text.Encoding]::ASCII.GetBytes($headerText)

    $Stream.Write($header, 0, $header.Length)

    if ($body.Length -gt 0) {
        $Stream.Write($body, 0, $body.Length)
    }

    $Stream.Flush()
}

function Start-LiveStatsServer {
    $listener = $null
    $mutex = $null
    $mutexOwned = $false

    try {
        # Prevent multiple copies of the same local telemetry server.
        $mutexName = 'Local\LiveStatsLocal_{0}' -f $Port
        $mutex = [System.Threading.Mutex]::new($false, $mutexName)

        try {
            $mutexOwned = $mutex.WaitOne(0)
        }
        catch [System.Threading.AbandonedMutexException] {
            $mutexOwned = $true
        }

        if (-not $mutexOwned) {
            Write-LiveStatsLog 'Another Live Stats server instance is already running.'

            if (-not $Background) {
                Write-Host 'Live Stats is already running.' -ForegroundColor Green
            }

            return
        }

        $address = [System.Net.IPAddress]::Parse('127.0.0.1')

        $listener = [System.Net.Sockets.TcpListener]::new(
            $address,
            $Port
        )

        $listener.Start()

        Write-LiveStatsLog "Server started on 127.0.0.1:$Port."

        if (-not $Background) {
            Write-Section 'LIVE STATS LOCAL SERVICE'

            Write-Host 'Service is running.' -ForegroundColor Green
            Write-Host "Endpoint: http://127.0.0.1:$Port/stats" -ForegroundColor Cyan
            Write-Host 'Network binding: 127.0.0.1 only' -ForegroundColor Gray
            Write-Host 'Press Ctrl+C to stop.' -ForegroundColor Yellow
        }

        while ($true) {
            $client = $null
            $reader = $null

            try {
                $client = $listener.AcceptTcpClient()

                $client.NoDelay = $true
                $client.ReceiveTimeout = 3000
                $client.SendTimeout = 3000

                $stream = $client.GetStream()

                $reader = [System.IO.StreamReader]::new(
                    $stream,
                    [System.Text.Encoding]::ASCII,
                    $false,
                    1024,
                    $true
                )

                $requestLine = $reader.ReadLine()

                $requestParts = if ($requestLine) {
                    $requestLine.Split(' ')
                }
                else {
                    @()
                }

                while ($true) {
                    $headerLine = $reader.ReadLine()

                    if ($null -eq $headerLine -or $headerLine.Length -eq 0) {
                        break
                    }
                }

                if ($requestParts.Count -lt 2) {
                    $json = '{"service":"LiveStatsLocal","version":1,"error":"Invalid request"}'

                    Send-HttpResponse `
                        -Stream $stream `
                        -StatusCode 400 `
                        -StatusText 'Bad Request' `
                        -Json $json
                }
                else {
                    $method = [string]$requestParts[0]
                    $path = ([string]$requestParts[1]).Split('?')[0]

                    if ($method -eq 'OPTIONS') {
                        Send-HttpResponse `
                            -Stream $stream `
                            -StatusCode 204 `
                            -StatusText 'No Content' `
                            -Json ''
                    }
                    elseif ($method -eq 'GET' -and $path -eq '/health') {
                        $json = '{"service":"LiveStatsLocal","status":"ok","version":1}'

                        Send-HttpResponse `
                            -Stream $stream `
                            -StatusCode 200 `
                            -StatusText 'OK' `
                            -Json $json
                    }
                    elseif ($method -eq 'GET' -and $path -eq '/stats') {
                        $json = Get-LiveStats | ConvertTo-Json -Compress -Depth 5

                        Send-HttpResponse `
                            -Stream $stream `
                            -StatusCode 200 `
                            -StatusText 'OK' `
                            -Json $json
                    }
                    else {
                        $json = '{"service":"LiveStatsLocal","version":1,"error":"Use GET /stats"}'

                        Send-HttpResponse `
                            -Stream $stream `
                            -StatusCode 404 `
                            -StatusText 'Not Found' `
                            -Json $json
                    }
                }
            }
            catch {
                if (-not $Background) {
                    Write-Verbose "Telemetry request failed: $_"
                }
            }
            finally {
                if ($reader) {
                    $reader.Dispose()
                }

                if ($client) {
                    $client.Close()
                }
            }
        }
    }
    catch [System.Net.Sockets.SocketException] {
        $message = "Could not start the helper on 127.0.0.1:$Port. $($_.Exception.Message)"

        Write-LiveStatsLog $message 'ERROR'

        if ($Background) {
            throw
        }

        Write-Host ''
        Write-Host "Could not start the helper on 127.0.0.1:$Port." -ForegroundColor Red
        Write-Host 'The port may already be in use, or the listener could not be created.' -ForegroundColor Yellow
        Write-Host $_.Exception.Message -ForegroundColor Gray
    }
    catch {
        Write-LiveStatsLog "The server stopped unexpectedly: $($_.Exception.Message)" 'ERROR'

        if ($Background) {
            throw
        }

        Write-Host "Live Stats stopped unexpectedly: $($_.Exception.Message)" -ForegroundColor Red
    }
    finally {
        if ($listener) {
            $listener.Stop()
        }

        if ($mutex -and $mutexOwned) {
            try {
                $mutex.ReleaseMutex()
            }
            catch {}
        }

        if ($mutex) {
            $mutex.Dispose()
        }

        Write-LiveStatsLog 'Server process stopped.'
    }
}

try {
    switch ($Mode) {
        'Menu' {
            Show-Menu
        }

        'Install' {
            Install-LiveStats
            exit 0
        }

        'Once' {
            Start-LiveStatsServer
        }

        'Uninstall' {
            Uninstall-LiveStats
        }
    }
}
catch {
    Write-LiveStatsLog "Script error: $($_.Exception.Message)" 'ERROR'

    if (-not $Background) {
        Write-Host ''
        Write-Host "Live Stats error: $($_.Exception.Message)" -ForegroundColor Red
        Write-Host "Log file: $script:LogFile" -ForegroundColor Yellow

        if ($Mode -eq 'Menu' -or $Mode -eq 'Install') {
            Read-Host 'Press Enter to close' | Out-Null
        }
    }

    exit 1
}