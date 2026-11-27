"""
配置 Windows 用户登录自启 (开机运行一次静默同步)
使用标准 Windows Startup 文件夹，无需管理员权限，无黑框弹窗。
"""
import os
import sys

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

startup_dir = os.path.join(os.environ["APPDATA"], r"Microsoft\Windows\Start Menu\Programs\Startup")
vbs_path = os.path.join(startup_dir, "DDL-Sticky-Sync.vbs")

# 探测 pythonw.exe
python_dir = os.path.dirname(sys.executable)
pythonw_exe = os.path.join(python_dir, "pythonw.exe")
if not os.path.exists(pythonw_exe):
    pythonw_exe = sys.executable

agent_py = r"D:\DDL-Sticky\sync_agent.py"

# VBScript 静默启动器 (第2个参数 0 表示隐藏窗口，False 表示不阻塞直接退出)
vbs_code = f'''Set WshShell = CreateObject("WScript.Shell")
WshShell.Run """{pythonw_exe}"" ""{agent_py}""", 0, False
'''

with open(vbs_path, "w", encoding="utf-8") as f:
    f.write(vbs_code)

print(f"✅ 开机静默自启脚本已安装至: {vbs_path}")
print("每次开机登录 Windows 时将自动触发一次单次双向同步，完成后立即退出。")
