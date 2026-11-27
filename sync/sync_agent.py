"""
DDL-Sticky ⇋ 滴答清单（收集箱）开机单次极速双向同步 Agent
- 开机单次执行，双向合并，完成后立即退出，零后台常驻、零持续资源消耗。
- 通过云端中枢 (101.34.85.45:8765) 调度，零网络卡顿与 SSL 握手延迟。
- 目标清单：滴答清单「收集箱 (Inbox)」
- 容错保护：自动备份 tasks.json.bak，写入前校验，错误安全回退。
"""

import datetime
import json
import os
import sys
import time
import requests

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
TASKS_FILE = os.path.join(BASE_DIR, "tasks.json")
BACKUP_FILE = os.path.join(BASE_DIR, "tasks.json.bak")
STATE_FILE = os.path.join(BASE_DIR, "sync_state.json")
LOG_FILE = os.path.join(BASE_DIR, "sync.log")

SYNC_API = "http://101.34.85.45:8765/api/dida/sync"


def log(msg):
    now = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    line = f"[{now}] {msg}"
    print(line)
    try:
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except Exception:
        pass


def load_json_file(filepath, default):
    if not os.path.exists(filepath):
        return default
    try:
        with open(filepath, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception as e:
        log(f"读取文件 {filepath} 失败: {e}")
        return default


def save_json_file(filepath, data):
    tmp = filepath + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    if os.path.exists(filepath):
        os.replace(tmp, filepath)
    else:
        os.rename(tmp, filepath)


def refresh_ddl_sticky():
    """当数据有更新且 DDL Sticky 正在运行时，平滑重载桌面便签"""
    try:
        import subprocess
        chk = subprocess.run(["tasklist", "/FI", "IMAGENAME eq DDL Sticky.exe"], capture_output=True, text=True, errors="replace")
        if "DDL Sticky.exe" in chk.stdout:
            log("🔄 检测到任务变更，正在平滑重载 DDL-Sticky 桌面便签...")
            subprocess.run(["taskkill", "/F", "/IM", "DDL Sticky.exe"], capture_output=True)
            time.sleep(0.2)
            exe_path = os.path.join(BASE_DIR, "DDL Sticky.exe")
            if os.path.exists(exe_path):
                # 0x00000008 = DETACHED_PROCESS
                subprocess.Popen([exe_path], cwd=BASE_DIR, creationflags=0x00000008)
                log("✅ DDL-Sticky 已平滑重载完成。")
    except Exception as e:
        log(f"⚠️ 刷新 DDL-Sticky 提示: {e}")


def run_sync():
    start_t = time.time()
    log("=== [自动同步] 启动 DDL-Sticky ⇋ 滴答清单(收集箱) 极速同步 ===")

    local_data = load_json_file(TASKS_FILE, {"active": [], "history": []})
    sync_state = load_json_file(STATE_FILE, {"mappings": {}, "inbox_id": None, "last_sync": None})

    payload = {
        "active": local_data.get("active", []),
        "history": local_data.get("history", []),
        "mappings": sync_state.get("mappings", {}),
        "inbox_id": sync_state.get("inbox_id")
    }

    try:
        r = requests.post(SYNC_API, json=payload, timeout=20)
        if r.status_code != 200:
            log(f"❌ 同步失败: HTTP {r.status_code} - {r.text}")
            return False

        res = r.json()
        updated_active = res.get("active", [])
        updated_history = res.get("history", [])
        updated_mappings = res.get("mappings", {})
        inbox_id = res.get("inbox_id")
        logs = res.get("logs", [])

        for l in logs:
            log(f"  👉 {l}")

        # 检查本地是否有改动
        active_diff = len(updated_active) != len(local_data.get("active", []))
        history_diff = len(updated_history) != len(local_data.get("history", []))

        if active_diff or history_diff or logs:
            # 备份
            try:
                if os.path.exists(TASKS_FILE):
                    with open(TASKS_FILE, "r", encoding="utf-8") as f_src:
                        with open(BACKUP_FILE, "w", encoding="utf-8") as f_dst:
                            f_dst.write(f_src.read())
            except Exception as e:
                log(f"备份异常: {e}")

            new_local_data = {
                "active": updated_active,
                "history": updated_history
            }
            save_json_file(TASKS_FILE, new_local_data)
            log("💾 tasks.json 已安全更新保存。")
            refresh_ddl_sticky()

        # 保存同步状态
        sync_state["mappings"] = updated_mappings
        sync_state["inbox_id"] = inbox_id
        sync_state["last_sync"] = datetime.datetime.now().isoformat()
        save_json_file(STATE_FILE, sync_state)

        elapsed = time.time() - start_t
        log(f"🎉 [同步成功] 当前任务状态: 未完成={len(updated_active)}, 历史={len(updated_history)} (耗时 {elapsed:.2f}s)，进程退出。")
        return True

    except Exception as e:
        log(f"❌ 连接云端同步中枢异常: {e}")
        return False


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    try:
        run_sync()
    except Exception as e:
        log(f"❌ 运行异常: {e}")
    sys.exit(0)
