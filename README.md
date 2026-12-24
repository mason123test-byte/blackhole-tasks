# BlackHole Tasks（黑洞任务）

BlackHole Tasks 是一个 Windows 优先、本地优先的四象限桌面任务管理工具。黑洞、四象限、任务新增和详情编辑全部位于同一个透明 `orb` 场景窗口中；窗口展开或收起时始终以黑洞中心为桌面锚点。

## 在一个窗口里处理任务

- 点击黑洞从 `240×180` 展开到 `920×700`。用顶部搜索框检索标题、备注和已有标签，可切换全部、未完成和已完成。
- 点击象限的加号，在原位置新增任务。点击任务编辑标题、备注和标签。添加多个标签时用逗号分隔，点击已有标签旁的 × 可以移除。保存后一起生效。切换象限或收起窗口会保留会话内的草稿，按 Esc 取消。写入失败后可以直接重试。
- 按住任务拖到目标象限并松手即可调整优先级，取消拖动会保留原象限。勾选任务即可完成，再次点击可恢复。删除前需要确认。
- 任务保存在本地 SQLite 数据库。系统托盘提供显示、隐藏和窗口控制。单窗口界面只展示日常任务操作。

## 技术栈

- Tauri 2 / Rust / rusqlite（bundled SQLite）
- React 19 / TypeScript / Vite
- Zustand
- Vitest / Testing Library / ESLint

## 环境要求

Windows 10/11：

1. Node.js 20 或更高版本（当前已用 Node 24 验证）。
2. Rust stable MSVC 工具链与 Cargo。
3. Microsoft C++ Build Tools，包含“使用 C++ 的桌面开发”和 Windows SDK。
4. WebView2 Runtime（Windows 11 通常已包含）。

Rust 官方安装后建议验证：

```powershell
rustc --version
cargo --version
```

## 安装依赖

```powershell
cd C:\codex\HDDB
npm install
```

项目统一使用 npm，锁文件为 `package-lock.json`。

## 开发启动

完整桌面应用：

```powershell
npm run tauri dev
```

仅预览单窗口前端：

```powershell
npm run dev
```

然后访问 `http://127.0.0.1:1420/`。使用 `?compact=1` 可单独预览 `240×180` 收起态。

也可以双击 [dev.bat](./dev.bat)。

## 运行测试

```powershell
npm run typecheck
npm run lint
npm run test
npm run build
cargo fmt --manifest-path src-tauri\Cargo.toml --check
cargo clippy --manifest-path src-tauri\Cargo.toml --all-targets --all-features -- -D warnings
cargo test --manifest-path src-tauri\Cargo.toml
```

## 构建 Windows 安装包

```powershell
.\build-installer.ps1
```

或：

```powershell
npm run tauri build
```

成功后安装包位于：

```text
C:\codex\HDDB\src-tauri\target\release\bundle\nsis\BlackHole Tasks_0.1.4_x64-setup.exe
C:\codex\HDDB\src-tauri\target\release\bundle\msi\BlackHole Tasks_0.1.4_x64_en-US.msi
```

实际文件名可能包含 Tauri 根据平台生成的架构或语言后缀；构建脚本会在结束时列出真实路径。

## 项目结构

```text
HDDB/
├─ src/
│  ├─ app/                 # 单一黑洞任务场景入口
│  ├─ components/          # WebGL2 黑洞与 DOM 四象限交互组件
│  ├─ services/            # Tauri Command + 浏览器 localStorage 降级
│  ├─ shader/              # WebGL2 测地线 Shader（无等价降级）
│  ├─ stores/              # Zustand 任务、设置、历史状态
│  ├─ styles/
│  ├─ types/
│  └─ utils/               # 象限、筛选、图关系算法及测试
├─ src-tauri/
│  ├─ capabilities/        # 最小权限配置
│  ├─ icons/               # Windows/macOS/移动端图标产物
│  ├─ migrations/          # SQLite 迁移
│  ├─ src/                 # Rust Commands、SQLite、单窗口锚点伸缩、托盘
│  ├─ Cargo.toml
│  └─ tauri.conf.json
├─ build-installer.ps1
├─ dev.bat
├─ package.json
└─ README.md
```

## 数据位置

安装版默认使用 Tauri 应用数据目录：

```text
%APPDATA%\com.blackhole.tasks\blackhole-tasks.db
%APPDATA%\com.blackhole.tasks\backups\
```

日志目录由 Tauri `app_log_dir` 决定，通常位于：

```text
%LOCALAPPDATA%\com.blackhole.tasks\logs\
```

浏览器单独预览时使用该页面来源的 `localStorage`，与 SQLite 数据互不混用。

## 默认快捷键

| 快捷键 | 功能 |
|---|---|
| `Ctrl + Shift + Space` | 展开或收起黑洞任务空间 |
| `Ctrl + Shift + B` | 切换黑洞穿透模式 |
| `Ctrl + Shift + N` | 展开场景并在 Q1 原地新增任务 |
| `Enter` | 编辑聚焦的任务 |
| `Esc` | 结束当前原地编辑 |

## 数据隐私与安全

- 默认不联网、不要求登录、不上传任务、不包含遥测。
- 所有 SQL 使用 rusqlite 参数绑定。
- 导入数据检查格式名和版本，并在事务中执行。
- 覆盖导入前创建数据库备份。
- CSP 与 Tauri capability 按最小权限配置；前端没有任意 shell 权限。
- 日志不记录任务描述和导出原文。

## 黑洞渲染与验证

同一条 WebGL2 管线分两步执行。固定视角的 Kerr 光线先求出按传播顺序排列的盘面交点、路径终点和逃逸方向。窗口尺寸或上下文变化后重建交点纹理。动态阶段根据相同交点计算盘面流动、发光、透射和辉光。上下透镜像来自同一片吸积盘。远场纹理由 SVG 经图像解码后上传，交互文字只在 DOM 中绘制。WebGL2 不可用时显示错误。

视觉参考项目 [s0xDk/ghostty-blackhole](https://github.com/s0xDk/ghostty-blackhole) 的许可见 `THIRD_PARTY_NOTICES.md`。

前端测试覆盖任务操作、着色器和纹理生成。Windows 视觉检查在 WebView2 中运行原生程序。分阶诊断对同一可执行文件采集七组画面，结果见构建产物的 `diagnostic-summary.json`。请同时核对交点数量、达到步数上限的像素数和原生截图。采集成功只表示数据可读，画面仍需单独判断。

## 使用范围

- 草稿只在当前会话中保留，退出应用前需要保存。
- 任务关系和导入恢复等后端能力尚未在单窗口中提供完整编辑入口。
- 多显示器及不同 DPI 下的透明窗口锚点和跨屏移动仍需实机验证。
