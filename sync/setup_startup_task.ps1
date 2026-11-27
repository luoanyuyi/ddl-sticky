$taskName = "DDL-Sticky-StartupSync"
$scriptPath = "D:\DDL-Sticky\sync_agent.py"
$workingDir = "D:\DDL-Sticky"

$pythonw = (Get-Command pythonw.exe -ErrorAction SilentlyContinue).Source
if (-not $pythonw) {
    $pythonPath = (Get-Command python.exe -ErrorAction SilentlyContinue).Source
    if ($pythonPath) {
        $pythonDir = Split-Path $pythonPath
        $candidate = Join-Path $pythonDir "pythonw.exe"
        if (Test-Path $candidate) {
            $pythonw = $candidate
        } else {
            $pythonw = $pythonPath
        }
    } else {
        $pythonw = "python.exe"
    }
}

Write-Host "Python: $pythonw"

# 注册任务计划 (用户登录触发, 无黑框静默运行)
$action = New-ScheduledTaskAction -Execute $pythonw -Argument "`"$scriptPath`"" -WorkingDirectory $workingDir
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 2)

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Description "DDL-Sticky Dida365 Sync on Logon" -Force
Write-Host "Registered task: $taskName successfully!"
