"""
滴答清单 (Dida365) 一键 OAuth 2.0 授权脚本
通过云端网关 (http://101.34.85.45:8765/oauth/callback) 完成授权并拉取 token 到本地
"""
import json
import os
import sys
import time
import urllib.parse
import webbrowser
import requests

CLIENT_ID = "rx4kYAmufXr1kT1u39"
SERVER_URL = "http://101.34.85.45:8765"
REDIRECT_URI = f"{SERVER_URL}/oauth/callback"
TOKEN_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "token.json")


def check_existing_token():
    if os.path.exists(TOKEN_FILE):
        try:
            with open(TOKEN_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
            token = data.get("access_token")
            if token:
                headers = {"Authorization": f"Bearer {token}"}
                r = requests.get("https://api.dida365.com/open/v1/project", headers=headers, timeout=10)
                if r.status_code == 200:
                    projects = r.json()
                    print(f"✅ 当前本地 Token 有效！已连接滴答清单，现有清单数: {len(projects)}")
                    for p in projects:
                        print(f"   - 清单: {p.get('name')} (ID: {p.get('id')})")
                    return True
                else:
                    print(f"⚠️ 本地 Token 已过期或无效 (HTTP {r.status_code})，将重新授权。")
        except Exception as e:
            print(f"读取旧 token 出错: {e}")
    return False


def fetch_token_from_server():
    try:
        r = requests.get(f"{SERVER_URL}/api/dida/token", timeout=5)
        if r.status_code == 200:
            token_data = r.json()
            if token_data.get("access_token"):
                with open(TOKEN_FILE, "w", encoding="utf-8") as f:
                    json.dump(token_data, f, ensure_ascii=False, indent=2)
                return token_data
    except Exception:
        pass
    return None


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    print("=" * 60)
    print(" 滴答清单 (Dida365) 一键授权配置")
    print("=" * 60)

    if check_existing_token():
        print("\n🎉 凭证已就绪，无需重复授权！您可以直接运行 sync_agent.py 进行同步。")
        return 0

    auth_url = (
        f"https://dida365.com/oauth/authorize?"
        f"client_id={CLIENT_ID}&"
        f"scope=tasks:write%20tasks:read&"
        f"response_type=code&"
        f"redirect_uri={urllib.parse.quote(REDIRECT_URI)}"
    )

    print("\n👉 正在打开浏览器进行滴答清单授权...")
    print(f"若浏览器未自动弹出，请手动复制此链接并在浏览器中打开:\n{auth_url}\n")

    try:
        webbrowser.open(auth_url)
    except Exception as e:
        print(f"打开浏览器失败: {e}")

    print("正在等待云端接收授权回调 (最长等待 120 秒)...")
    start_time = time.time()
    while time.time() - start_time < 120:
        token_data = fetch_token_from_server()
        if token_data:
            print(f"\n🎉 授权成功！Token 已自动同步保存至: {TOKEN_FILE}")
            # 验证 token
            token = token_data.get("access_token")
            headers = {"Authorization": f"Bearer {token}"}
            r = requests.get("https://api.dida365.com/open/v1/project", headers=headers, timeout=10)
            if r.status_code == 200:
                projects = r.json()
                print(f"✅ 滴答清单连接测试通过！现有清单数: {len(projects)}")
                for p in projects:
                    print(f"   - {p.get('name')} (ID: {p.get('id')})")
            return 0
        time.sleep(2)
        sys.stdout.write(".")
        sys.stdout.flush()

    print("\n❌ 授权等待超时，请检查是否在浏览器中点击了“确认授权”，或重新运行本脚本。")
    return 1


if __name__ == "__main__":
    sys.exit(main())
