@echo off
chcp 65001 >nul
title DDL-Sticky 同步
cd /d "D:\DDL-Sticky"
echo 正在执行滴答清单与 DDL-Sticky 双向同步...
python sync_agent.py
echo.
echo 同步完成。
timeout /t 3 >nul
