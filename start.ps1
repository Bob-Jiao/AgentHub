param([switch]$OpenBrowser)
$ErrorActionPreference='Stop'
$hubRoot=$PSScriptRoot
$hubCodex=Join-Path $hubRoot 'runtime\codex'
if(Test-Path -LiteralPath (Join-Path $hubCodex 'codex.cmd')) {$env:PATH=$hubCodex+';'+$env:PATH}
$hubNode=Join-Path $hubRoot 'runtime\node.exe'
if(-not(Test-Path -LiteralPath $hubNode)) {$hubNode=(Get-Command node -ErrorAction Stop).Source}
if(-not $env:AGENTHUB_CWD) {$env:AGENTHUB_CWD=$hubRoot}
$hubPort=if($env:AGENTHUB_PORT){[int]$env:AGENTHUB_PORT}else{4317}
$hubUrl="http://127.0.0.1:$hubPort"
$hubState=if($env:AGENTHUB_STATE_DIR){$env:AGENTHUB_STATE_DIR}else{Join-Path $hubRoot 'state'}
New-Item -ItemType Directory -Force $hubState,(Join-Path $hubRoot 'logs') | Out-Null
$running=$false
try {$running=(Invoke-RestMethod "$hubUrl/api/health" -TimeoutSec 2).service -eq 'agent-hub'} catch {}
if(-not $running){
  $entry=Join-Path $hubRoot 'server.mjs'
  $process=Start-Process -WindowStyle Hidden -FilePath $hubNode -ArgumentList ('"'+$entry+'"') -WorkingDirectory $hubRoot -RedirectStandardOutput (Join-Path $hubRoot 'logs\stdout.log') -RedirectStandardError (Join-Path $hubRoot 'logs\stderr.log') -PassThru
  $process.Id | Set-Content (Join-Path $hubState 'server.pid')
  Write-Output "Agent Hub started (PID $($process.Id))."
}else{Write-Output 'Agent Hub is already running.'}
Write-Output $hubUrl
if ($hubPort -eq 4317 -and $hubState -eq (Join-Path $hubRoot 'state') -and (Test-Path -LiteralPath (Join-Path $hubState 'feishu.json'))) {
  Start-Process -WindowStyle Hidden -FilePath $hubNode -ArgumentList 'scripts/feishu.mjs' -WorkingDirectory $hubRoot
}
if($OpenBrowser){Start-Process $hubUrl}
