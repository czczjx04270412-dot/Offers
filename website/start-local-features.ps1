$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$interviewRoot = Join-Path $projectRoot 'ai-mock-interview'
$agentRoot = Join-Path $interviewRoot 'apps/agent'
$python = Join-Path $agentRoot '.venv/Scripts/python.exe'
$node = (Get-Command node -ErrorAction Stop).Source
$logRoot = Join-Path $projectRoot '.local-preview/full-local'
New-Item -ItemType Directory -Path $logRoot -Force | Out-Null
$failures = New-Object 'System.Collections.Generic.List[string]'

function Test-KnowviaHttp([string]$Url) {
    try {
        $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 3
        return $response.StatusCode -eq 200
    } catch { return $false }
}

function Test-KnowviaDocker {
    $docker = (Get-Command docker -ErrorAction Stop).Source
    $probe = Start-Process -FilePath $docker -ArgumentList @('info', '--format', '{{.ServerVersion}}') -WindowStyle Hidden -Wait -PassThru `
        -RedirectStandardOutput (Join-Path $logRoot 'docker-probe.log') `
        -RedirectStandardError (Join-Path $logRoot 'docker-probe.stderr.log')
    return $probe.ExitCode -eq 0
}

function Start-KnowviaHttp([string]$Name, [string]$Url, [string]$Executable, [string[]]$LaunchArgs, [string]$Directory) {
    if (Test-KnowviaHttp $Url) {
        Write-Host "$Name ready (existing service)"
        return
    }
    $process = Start-Process -FilePath $Executable -ArgumentList $LaunchArgs -WorkingDirectory $Directory -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $logRoot "$Name.log") `
        -RedirectStandardError (Join-Path $logRoot "$Name.stderr.log") -PassThru
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        if (Test-KnowviaHttp $Url) { Write-Host "$Name ready"; return }
        if ($process.HasExited) { break }
        Start-Sleep -Milliseconds 500
    }
    throw "$Name failed to start. Check $logRoot/$Name.stderr.log"
}

try {
    if (!(Test-KnowviaDocker)) {
        $dockerDesktop = Join-Path $env:ProgramFiles 'Docker/Docker/Docker Desktop.exe'
        Start-Process -FilePath $dockerDesktop -WindowStyle Hidden
        for ($attempt = 0; $attempt -lt 45; $attempt++) {
            Start-Sleep -Seconds 1
            if (Test-KnowviaDocker) { break }
        }
        if (!(Test-KnowviaDocker)) { throw 'Docker Desktop is unavailable.' }
    }
    foreach ($container in @('knowvia-catalog-db-20261109', 'knowvia-official100-api-20261111', 'knowvia-official100-api-guard-20261111')) {
        $running = & docker inspect --format '{{.State.Running}}' $container 2>$null
        if ($LASTEXITCODE -ne 0) { throw "Configured catalog container missing: $container" }
        if ($running -ne 'true') {
            & docker start $container *> $null
            if ($LASTEXITCODE -ne 0) { throw "Cannot start catalog container: $container" }
        }
    }
    $catalogReady = $false
    for ($attempt = 0; $attempt -lt 20; $attempt++) {
        if (Test-KnowviaHttp 'http://127.0.0.1:5198/api/catalog/v1/jobs?page=1&pageSize=1') { $catalogReady = $true; break }
        Start-Sleep -Milliseconds 500
    }
    if (!$catalogReady) { throw 'Catalog database query is unavailable.' }
    Write-Host 'catalog ready (database query verified)'
} catch { $failures.Add($_.Exception.Message) }

try {
    Start-KnowviaHttp 'interview-api' 'http://127.0.0.1:8000/health' $python `
        @('-X', 'utf8', '-m', 'uvicorn', 'deepinterview_agent.app:app', '--app-dir', 'src', '--host', '127.0.0.1', '--port', '8000', '--reload', '--reload-dir', 'src') $agentRoot
} catch { $failures.Add($_.Exception.Message) }

try {
    Start-KnowviaHttp 'interview-web' 'http://127.0.0.1:3001/mock-interview/api/health' $node `
        @((Join-Path $interviewRoot 'consumer/server.mjs'), 'dev') $projectRoot
} catch { $failures.Add($_.Exception.Message) }

try {
    Start-KnowviaHttp 'livekit' 'http://127.0.0.1:7880/' `
        (Join-Path $interviewRoot '.deepinterview/tools/livekit/livekit-server.exe') `
        @('--config', (Join-Path $interviewRoot '.deepinterview/livekit.yaml'), '--bind', '127.0.0.1') $interviewRoot
    $rootForMatch = $interviewRoot.Replace('\', '/').ToLowerInvariant()
    $worker = Get-CimInstance Win32_Process -Filter "Name='python.exe'" | Where-Object {
        $_.CommandLine -match 'deepinterview_agent\.worker' -and $_.CommandLine.Replace('\', '/').ToLowerInvariant().Contains($rootForMatch)
    } | Select-Object -First 1
    if ($worker) {
        Write-Host 'voice worker running (existing process)'
    } else {
        $previousPythonPath = $env:PYTHONPATH
        try {
            $env:PYTHONPATH = Join-Path $agentRoot 'src'
            $workerProcess = Start-Process -FilePath $python -ArgumentList @('-X', 'utf8', '-m', 'deepinterview_agent.worker', 'dev') `
                -WorkingDirectory $agentRoot -WindowStyle Hidden `
                -RedirectStandardOutput (Join-Path $logRoot 'worker.log') `
                -RedirectStandardError (Join-Path $logRoot 'worker.stderr.log') -PassThru
        } finally { $env:PYTHONPATH = $previousPythonPath }
        $registered = $false
        for ($attempt = 0; $attempt -lt 40; $attempt++) {
            if (Select-String -LiteralPath (Join-Path $logRoot 'worker.stderr.log') -Pattern 'registered worker' -Quiet -ErrorAction SilentlyContinue) {
                $registered = $true; break
            }
            if ($workerProcess.HasExited) { break }
            Start-Sleep -Milliseconds 500
        }
        if (!$registered) { throw 'Voice worker registration pending. Check the worker log.' }
        Write-Host 'voice worker registered'
    }
} catch { $failures.Add($_.Exception.Message) }

if ($failures.Count -gt 0) {
    foreach ($failure in $failures) { Write-Host $failure -ForegroundColor Red }
    exit 1
}
Write-Host 'All feature services ready.'
