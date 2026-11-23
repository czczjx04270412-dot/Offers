$ErrorActionPreference = 'Stop'
try {
    $status = Invoke-RestMethod -Uri 'http://127.0.0.1:5199/api/applications/v1/status' -TimeoutSec 2
    if ($status.ready -eq $true) { exit 0 }
} catch {}

$projectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../..')).Path
$scriptPath = Join-Path $PSScriptRoot 'application_mail.py'
$requirements = Join-Path $PSScriptRoot 'requirements.txt'
python -c 'import cryptography, imapclient' 2>$null
if ($LASTEXITCODE -ne 0) {
    Write-Error "邮箱服务需要 Python 邮件及加密依赖，请运行 python -m pip install -r `"$requirements`"。"
    exit 1
}
$logDirectory = Join-Path $projectRoot '.local-preview/application-mail'
New-Item -ItemType Directory -Force -Path $logDirectory | Out-Null
Start-Process -FilePath python -ArgumentList @('"' + $scriptPath + '"') -WorkingDirectory $projectRoot -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $logDirectory 'server.log') `
    -RedirectStandardError (Join-Path $logDirectory 'server.stderr.log')

for ($attempt = 0; $attempt -lt 15; $attempt++) {
    try {
        $status = Invoke-RestMethod -Uri 'http://127.0.0.1:5199/api/applications/v1/status' -TimeoutSec 2
        if ($status.ready -eq $true) { exit 0 }
    } catch {}
    Start-Sleep -Milliseconds 200
}
Write-Error '邮箱服务未能启动，请查看 .local-preview/application-mail/server.stderr.log。'
exit 1
