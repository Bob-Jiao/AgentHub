$ErrorActionPreference='Stop'
$hubState=if($env:AGENTHUB_STATE_DIR){$env:AGENTHUB_STATE_DIR}else{Join-Path $PSScriptRoot 'state'}
$pidFile=Join-Path $hubState 'server.pid'
if(-not(Test-Path $pidFile)){Write-Output 'Agent Hub is not running.';exit}
$hubPid=[int](Get-Content $pidFile)
$all=@(Get-CimInstance Win32_Process)
$serverProcess=$all | Where-Object ProcessId -eq $hubPid
if(-not $serverProcess -or -not $serverProcess.CommandLine.Contains((Join-Path $PSScriptRoot 'server.mjs'))){Write-Output 'Recorded process is not running.';exit}
$targets=[System.Collections.Generic.List[int]]::new();$targets.Add($hubPid)
for($i=0;$i -lt $targets.Count;$i++){foreach($child in $all | Where-Object ParentProcessId -eq $targets[$i]){if(-not $targets.Contains([int]$child.ProcessId)){$targets.Add([int]$child.ProcessId)}}}
foreach($targetPid in $targets){Stop-Process -Id $targetPid -ErrorAction SilentlyContinue}
Remove-Item -LiteralPath $pidFile
Write-Output 'Agent Hub and its terminal processes stopped.'
