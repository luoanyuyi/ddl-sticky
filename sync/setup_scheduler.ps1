# DDL-Sticky 每 30 分钟静默自动同步任务计划注册脚本
# 采用标准 Windows 任务计划程序，由 pythonw.exe + wscript.exe 静默驱动，无命令行黑框，零内存常驻

$taskName = "DDL-Sticky-AutoSync"
$vbsPath = "D:\DDL-Sticky\run_sync.vbs"

# 注册 30 分钟周期任务
schtasks /create /tn $taskName /tr "wscript.exe `"$vbsPath`"" /sc minute /mo 30 /f

Write-Host "✅ 任务计划 [$taskName] 注册成功！每 30 分钟静默执行一次同步。"
