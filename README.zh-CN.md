# ai-mob-dev

**简体中文** · [English](README.md)

从手机操作电脑上 tmux 会话的 Android 客户端：内置 frpc（STCP visitor）打通网络，再通过 SSH 连接到远端 shell / tmux，用 Termux 的终端引擎渲染。

## 功能

- **连接管理**：多个 SSH 连接配置，支持命名、复制、删除。列表里每条连接上方标出所走的隧道名（以及是否在运行），编辑页可以直接探测远端已有的 tmux session 来选，也可以新建一个或不用 tmux。选了隧道后 Host/Port 由隧道的本地端口决定，不用手填
- **认证管理**：用户名 + 密码/私钥单独存成「认证」，多个连接复用同一份；私钥可以从手机本地文件选（SAF）或从剪贴板粘贴。全部存在 EncryptedSharedPreferences 里。老版本里写在连接上的凭据会在首次启动时自动抽成认证条目
- **隧道管理**：分两层——「服务器」保存 frps 的地址/端口/token，「隧道」是挂在某台服务器下的 STCP visitor（proxy 名 / secretKey / 本地端口）。同一台 frps 下的多条隧道只需描述一次端点。每条隧道使用独立本地端口，可在设置里选择稳定的 Go 可执行内核或进程内 C++ 预览内核，并单独启停、查看日志。手机上只跑 frpc，不跑 frps
- **自动打隧道**：连接可关联某条隧道，进入终端时若隧道未启动会自动拉起并等待就绪
- **终端**：VT100 全功能终端（基于 Termux 的 terminal-view / terminal-emulator），附加功能键行（方向键 ←↓↑→ 长按连发，编码跟随程序的 application cursor 模式，vim / less 里也能用）、断线自动重连（配合 tmux 可无损续接）
- **项目（DeepSeek Harness / WorkBuddy / 豆包移动端）**：原生 Agent 标签页，经由一个可配置的统一 API 网关查看 `deepseek-harness`、WorkBuddy Code CLI 或豆包 CLI（ACP 模式；仅本机 ACP 会话、支持工具审批、插话降级为排队新轮次）的项目与会话进度，支持 FRPC 隧道或直连；实时展示思考流与 Markdown 回复（支持折叠长思考过程与工具输出）、Slash 命令与 Skills 自动补全（支持 `/压缩`、`/计划`、`/权限` 等中英文命令）、审核模式切换（权限预设 + 计划模式）、发送排队（`queue`）或插话（`steer`）指令、停止运行轮次、带完整工具参数且与桌面端并存抢占的工具审批，以及带草稿保存的多问题批量问答表单
- **多语言**：中文 / English，跟随系统，也可以在设置里手动切（Android 13+ 同时接入系统的「应用语言」设置）
- **设置**：FRPC 内核切换、环境自检（frpc 是否可执行并真的跑一次拿版本、BouncyCastle 是否替换成功、网络、权限、以及有没有连接漏配认证）、全局配置（终端字号、屏幕常亮、启动权限提示、语言）、版本与签名指纹、应用内检查更新与升级、帮助

## 应用内更新

设置页的「获取更新」会查 GitHub 上最新的 release，发现新版本后可以直接在应用内下载 APK 并唤起系统安装器覆盖安装（同一个签名 key）。

仓库是公开的，所以 **不需要填 token**；只有撞上 GitHub 的匿名频率限制（每 IP 每小时 60 次）时才需要填一个。

因为 github.com 在部分网络下连不上，查询和下载都会先走直连，失败再自动改走 `p.all3n.top` 的路径前缀代理：

```
https://github.com/all3n/ai-mob-dev/releases/download/v0.2.3/ai-mob-dev-v0.2.3.apk
        ↓ 直连失败时
https://p.all3n.top/github.com/all3n/ai-mob-dev/releases/download/v0.2.3/ai-mob-dev-v0.2.3.apk
```

只有传输层失败（连不上、超时、5xx、返回的不是 APK）才会回退；GitHub 明确回答的 404 / 频率限制不会重试，因为换条路也是同样的答案。下载下来的文件会校验是不是真的 zip/APK 头，避免把代理的错误页当成安装包。

## 构建

需要 JDK 17、Android SDK、Android NDK、Go。

`app/src/main/jniLibs/arm64-v8a/libfrpc.so` **不在版本库里**，首次构建前需要生成：

```bash
./scripts/build_frpc.sh          # 默认构建 frp v0.70.1
./scripts/build_frpc.sh --version v0.71.0
./gradlew assembleDebug
```

脚本会克隆 frp 源码（或用 `FRP_ROOT` 指向已有的 checkout），然后用 NDK 的 clang 以 `GOOS=android CGO_ENABLED=1` 交叉编译。

C++ 预览内核由 Gradle 通过 CMake 自动编译。平台无关的 C API 和实现放在 `native/frpc_core`，Android JNI 胶水单独放在 `app/src/main/cpp`。支持范围和后续 iOS 接入边界见 `native/frpc_core/README.md`。

**为什么必须自己编译**：frp 官方 release 里的 `linux_arm64` 和 `android_arm64` 两个包都是纯 Go 静态编译（`CGO_ENABLED=0`），不链接 Bionic，因此不走 Android 自己的网络/解析实现。必须用 NDK 工具链开 cgo 重新编译。

**为什么叫 `.so`**：Android 10+ 不允许执行应用私有目录下的文件，但作为 native library 打包的文件会在安装时被解压到 `nativeLibraryDir` 并带上可执行权限。配合 `app/build.gradle.kts` 里的 `packaging.jniLibs.useLegacyPackaging = true`（强制 `extractNativeLibs=true`），`ProcessBuilder` 才能真正 exec 它。

目前只打 `arm64-v8a`，所以在常见的 x86_64 模拟器上隧道功能无法使用。

### 本地开发 server

`server/` 是一个独立的 Go 模块，用于让本地项目通过 MCP 上报日志、制品和本地 Web 端口，让手机 App 通过已有的 FRPC 隧道读取这些信息并预览 Web 页面。它不启动也不配置 `frps`/`frpc`，两端 FRPC 配置由使用者负责。

```bash
cd server
go run ./cmd/aidevmob-server \
  --api-addr 127.0.0.1:12541 \
  --mcp-addr 127.0.0.1:12542 \
  --dsh-addr 127.0.0.1:12545
```

本地 MCP 地址是 `http://127.0.0.1:12542/mcp`。项目通过 `register_preview` 通知例如 `test_app` 的 `31234` 端口后，API 会把 `http://127.0.0.1:12541/test_app/31234/` 代理到本机 `127.0.0.1:31234`；只有通过 MCP 登记过的端口会被代理。详细工具、API 和鉴权参数见 `server/README.md`。

### DeepSeek Harness 插件适配 (`dsh-plugin/`)

`dsh-plugin/`（`@aidevmob/dsh-plugin`）用于把本地的 `~/work/deepseek-harness` 与 `ai-mob-dev` 关联起来：

```bash
./scripts/link_dsh.sh
```

在 Windows 上可直接运行仓库根目录的 `install.bat` 一键注册插件并配置统一网关；也可以单独运行 `dsh-plugin\install.bat`（注册完插件后会自动接着配置网关，传入 `--skip-gateway` 可跳过）。它会识别已安装的 Windows 版 DeepSeek Harness（桌面版、`PATH` 上的 `dsh` 或源码目录），并把插件注册到 `%DSH_HOME%\cordis.patch.yml`（默认 `%USERPROFILE%\.dsh`）。

执行后会在 `~/.dsh/cordis.patch.yml` 注册插件：
- 在 `127.0.0.1:12545` 提供 `/api/v1/dsh/*` 接口（同时由 `aidevmob-server` 的 `127.0.0.1:12541/api/v1/dsh/*` 自动反向代理），供手机端「项目 (Agent)」标签页查看所有项目（Workspace）与会话最新进度、新建会话、发送 Prompt（排队 `queue` / 插话 `steer`）、停止运行轮次，以及直接响应工具审批（Approval）与 Agent 提问（AskUserQuestion）。
- 自动将 `aidevmob-server` 的 MCP 地址（`http://127.0.0.1:12542/mcp`）注册进 DeepSeek Harness 的 `mcpManager`。

### 统一 Agent API 网关（`agent-gateway/`）

`agent-gateway/` 是单个 Node 进程，对手机只暴露一个固定接口 `/api/v1/dsh/*`，再按配置转发到实际后端：

```bash
# 固定使用 DSH 后端（默认 auto）
cd agent-gateway && npm start

# 使用 WorkBuddy 后端（需先运行 codebuddy --serve；将 CODEBUDDY_CONFIG_DIR 设为
# %USERPROFILE%\.workbuddy 才能读取 WorkBuddy 桌面端已有会话）
AGENT_BACKEND=workbuddy \
WORKBUDDY_UPSTREAM=http://127.0.0.1:12544 \
AGENT_API_TOKEN=mob-secret \
AGENT_UPSTREAM_TOKEN=bridge-secret \
npm start

# 使用豆包后端（需先登录 doubao CLI，并启动 doubao-plugin/）
AGENT_BACKEND=doubao \
DOUBAO_UPSTREAM=http://127.0.0.1:12546 \
AGENT_API_TOKEN=mob-secret \
AGENT_UPSTREAM_TOKEN=bridge-secret \
npm start
```

网关监听 `127.0.0.1:12543`——三个后端共用的唯一端口。`AGENT_BACKEND` 默认 `auto`，按 `AGENT_AUTO_PRIORITY` 顺序（默认 `dsh,workbuddy,doubao`）并行探测各上游 `/healthz` 并选择第一个在线的后端；也可以固定为 `dsh`、`workbuddy` 或 `doubao`，或用单请求头 `X-Agent-Backend: auto|dsh|workbuddy|doubao` 覆盖。上游分别是 `@aidevmob/dsh-plugin`（`:12545`）、`workbuddy-plugin/` 桥接服务（`:12544`，背后是 `codebuddy --serve`）和 `doubao-plugin/` ACP 桥接服务（`:12546`，背后是 `doubao acp serve`）。`GET /api/v1/dsh/gateway/backends` 返回各后端在线状态与 `auto` 当前解析到的后端。

Android「智能体」页只连这一个端点（默认 `127.0.0.1:12543`），顶部提供 **自动 / DSH / WorkBuddy / 豆包** 后端切换条并显示在线圆点，切换后端不需要改连接配置。会话页改为增量轮询（`afterSeq`），运行中加快、空闲时降频，并支持未发送草稿保存、「回到最新」按钮和断线提示横幅。`aidevmob-server` 仍可用 `--agent-addr 127.0.0.1:12543` 代理网关。配置项、前置条件与豆包已知限制（桌面端/云端历史不可导入、`steer` 会作为排队新轮次发送）见 `agent-gateway/README.md` 和 `doubao-plugin/README.md`。

### 一键安装（`install.bat` / `install.sh`）

在仓库根目录运行 `install.bat`（Windows）或 `./install.sh`（macOS/Linux）：检查 Node.js 18+、在可用时注册 DSH 插件、探测 WorkBuddy 与豆包 CLI、写入 `~/.aidevmob/agent-gateway.env`、注册登录自启动并启动 `127.0.0.1:12543` 上的网关。常用参数：`--backend auto|dsh|workbuddy|doubao`、`--gateway-only`、`--skip-dsh`、`--no-autostart`、`--no-start`、`--install-doubao-cli`、`--dry-run`。原有的 `dsh-plugin/install.bat` 与 `scripts/link_dsh.sh` 在注册完插件后也会自动调用网关配置，除非传入 `--skip-gateway`。后续可用 `node scripts/agent-gateway-ctl.mjs status|start|stop|restart|configure|install-autostart|uninstall-autostart` 管理网关。

### C++ FRPC 预览内核

在「设置 → FRPC 内核」选择「C++（STCP 预览版）」，然后停止并重新启动隧道即可切换；已经运行的隧道保持启动时使用的内核。

当前 C++ 内核覆盖 FRP v1 的 STCP visitor 流程，包括 control login/run ID、token 鉴权、user/serverUser 作用域、外层 TLS、可配置 yamux/直连 TCP、AES-CFB visitor 加密和 Snappy framed 压缩。非 TCP 传输、wire v2、插件、自定义证书鉴权和 control 自动重连仍使用稳定的 Go 内核兜底。

## 翻译

界面文案全部放在资源文件里，没有硬编码：

- `app/src/main/res/values/strings.xml` — 英文，默认语言
- `app/src/main/res/values-zh/strings.xml` — 中文

新增一门语言：加一个 `values-<语言代码>/strings.xml`，在 `app/src/main/res/xml/locales_config.xml` 里登记，并把同一个 BCP 47 tag 加到 `SettingsFragment.SUPPORTED_LANGUAGES`（应用内的语言选择器用它，Android 13 以下没有系统入口）。

## CI 与发布

`.github/workflows/android.yml` 在 push / PR 时自动构建 frpc 和 release APK，产物作为 artifact `app-release` 上传。也可以在 Actions 页面手动触发（`workflow_dispatch`），可指定 frp 版本号。

打 `v*` 开头的 tag 会额外创建 GitHub Release 并把 APK 附在上面，方便直接下载：

```bash
git tag v0.1.0
git push origin v0.1.0
```

tag 构建会把版本号对齐到 tag（`v0.1.0` → versionName `0.1.0`，versionCode 取 CI run number 以保证递增）。

签名是可选的：配置 `STORE_FILE_BASE64`、`STORE_PASSWORD`、`KEY_ALIAS`、`KEY_PASSWORD` 四个 repository secret 即用自己的密钥签名，否则回退到 Android 调试密钥（可安装，但不适合分发）。`STORE_FILE_BASE64` 用 `base64 -i release.jks` 生成。

应用内更新是覆盖安装，所以每次发布都必须用**同一个** key 签名，否则装不上。

## 第三方代码

- `app/src/main/java/com/termux/**` — 来自 [termux/termux-app](https://github.com/termux/termux-app) 的 terminal-view / terminal-emulator 模块（Apache-2.0）。其中两个文件有改动。`TerminalSession.java`：原版把终端绑定到本地 JNI pty 子进程，这里替换成注入的输入/输出流，以便由 SSH 通道驱动。`TerminalView.java`：新增了四个读写回滚位置的公开方法——原版对应的方法是 protected，应用里的滚动手柄够不着。其余 VT100 解析与渲染代码未改动。
- frpc 来自 [fatedier/frp](https://github.com/fatedier/frp)（Apache-2.0），license 随包放在 `app/src/main/assets/licenses/`。
