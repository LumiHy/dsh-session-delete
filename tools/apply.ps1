# Restart the DeepSeek Harness desktop app so host-plugin changes take effect,
# then probe the session-delete routes on the new local port.
$ErrorActionPreference = 'Continue'
$appDir = 'D:\Software\dsh'
$exe = Join-Path $appDir 'DeepSeek Harness.exe'
$procs = Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like "$appDir\*" -and $_.Name -notmatch 'cua' }
$main = $procs | Where-Object { $_.CommandLine -and $_.CommandLine -notmatch '--type=' } | Select-Object -First 1
if ($main) { Stop-Process -Id $main.ProcessId -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 3 }
Start-Process -FilePath $exe -WorkingDirectory $appDir
$port = $null
for ($i = 0; $i -lt 60; $i++) {
  Start-Sleep -Milliseconds 800
  $pids = (Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like "$appDir\*" }).ProcessId
  $listen = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $pids -contains $_.OwningProcess }
  if ($listen) { $port = ($listen | Sort-Object LocalPort | Select-Object -First 1).LocalPort; break }
}
if (-not $port) { Write-Output 'app did not start a listener'; exit 1 }
Write-Output "app listening on 127.0.0.1:$port"
try {
  Invoke-WebRequest -Uri "http://127.0.0.1:$port/session-delete/plan" -Method POST -Body '{"sessionId":"session-apply-probe"}' -ContentType 'application/json' -UseBasicParsing -TimeoutSec 15 | Out-Null
  Write-Output 'probe: unexpected 200'
} catch {
  $code = [int]$_.Exception.Response.StatusCode
  if ($code -eq 404) { Write-Output 'probe OK: /session-delete/plan route is live (404 unknown-session for the probe id)' }
  elseif ($code -eq 405) { Write-Output 'probe FAILED: route not registered (405) - check the plugin bundle is in profiles\desktop package.json' ; exit 1 }
  else { Write-Output "probe status: $code" }
}