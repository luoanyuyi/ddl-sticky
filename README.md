# DDL Sticky

> **注意**：本项目由 AI 辅助编写（Claude Opus 4.7）

轻量级桌面 DDL 待办管理工具，基于 Tauri 2 + TypeScript。

## 功能

- 智能紧急度计算（根据剩余时间和优先级）
- 日历视图查看特定日期待办
- 窗口锁定防止误操作
- 便携模式，数据和程序放一起
- 单文件 2.8 MB，用系统自带 WebView2
- 无边框设计，支持拖拽和吸附屏幕边缘

## 下载

从 [Releases](https://github.com/luoanyuyi/ddl-sticky/releases) 下载：

- **便携版**：`DDL Sticky.exe` - 解压就能用，数据在程序同目录
- **安装包**：`DDL Sticky_x64-setup.exe` (NSIS) 或 `.msi` - 标准安装方式

**系统要求**：Windows 10/11（需要 WebView2，Win11 和 Win10 较新版本已预装）

## 使用

### 基本操作

- 添加待办：左上角 `+`
- 编辑：点任务
- 完成：点右侧圆圈
- 删除：编辑时底部有删除按钮

### 其他功能

- **日历**：点日历图标看月视图
- **锁定**：点锁图标防止拖动/缩放（默认锁定）
- **窗口按钮**：
  - `-` 隐藏到托盘
  - `□` 放大/还原（锁定时隐藏）
  - `×` 关闭到托盘
- **托盘菜单**：右键托盘图标

### 紧急度颜色

任务底部进度条：
- 绿色：时间充裕
- 黄色：需要关注
- 红色：紧急或逾期

## 开发

### 技术栈

- 前端：TypeScript + Vite
- 后端：Rust + Tauri 2
- 样式：原生 CSS

### 本地构建

```bash
npm install
npm run tauri dev      # 开发
npm run tauri build    # 构建
```

### 目录结构

```
src/
  main.ts          # 前端逻辑
  styles.css       # 样式
src-tauri/src/
  lib.rs           # Rust 后端
index.html
package.json
```

## 数据存储

便携版数据在 exe 同目录：
- `tasks.json` - 待办数据
- `settings.json` - 设置
- `window.json` - 窗口布局

安装版数据在 `%APPDATA%\com.layy.ddl-sticky\`

## 设置

托盘菜单 → 设置：
- 开机自启
- 字体大小（12-18px）

## License

MIT
