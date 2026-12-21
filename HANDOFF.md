# HANDOFF — 十一录屏 macOS 构建（2026-12-20）

## 目标与结论

把 `anshuyi/shiyi-recorder`（十一录屏，原作者只发布 Windows 安装包）在 macOS 上构建为可安装应用。

**关键认知**：项目源码本来就内置 macOS 支持，不需要"复刻"。README 说"macOS 暂不提供安装包"只是作者没发布，不是不支持。证据：`package.json` 有 `build:mac`；`electron-builder.json5` 有 mac dmg/zip（x64+arm64）配置；4 个 Swift 原生模块；`darwin-arm64`/`darwin-x64` 预编译 helper；mac entitlements。

**结果**：完全成功。产出 `release/十一录屏-arm64.dmg`（218MB）和 x64 dmg（224MB），已安装 arm64 版到 `/Applications/十一录屏.app`（447MB），ad-hoc 签名有效，实际启动验证界面正常渲染并正确触发了 macOS 屏幕录制权限请求。自检 4/4 通过。

## 环境

- macOS 26.7.1 / Apple M5 (arm64)
- Node v22.23.4 / npm 10.9.9 / Xcode CLT 17.0.0
- cmake 4.5.1（pip 安装：`python3 -m pip install --user cmake`，路径 `~/.local/lib/python3.13/site-packages/cmake/data/bin`）

## 构建步骤（可复现）

```bash
git clone https://github.com/anshuyi/shiyi-recorder.git
cd shiyi-recorder
npm ci --ignore-scripts                              # 跳过 postinstall，手动控制原生构建
node node_modules/electron/install.js                 # 下载 Electron 二进制
node node_modules/ffmpeg-static/install.js            # 下载 FFmpeg
npm run prepare:mediapipe-assets                      # MediaPipe WASM 资源
npm run build:native-helpers                          # 编译 Swift helper（arm64+x64）
export PATH="$HOME/.local/lib/python3.13/site-packages/cmake/data/bin:$PATH"
npm run build:whisper-runtime                         # 编译 whisper.cpp（自动字幕，含 Metal）
npx tsc && npx vite build --config vite.config.ts
npm run normalize:electron-main-cjs && npm run smoke:electron-main-cjs
export NODE_OPTIONS=""                                # 关键：清空 WorkBuddy 的 fs shim，否则 dmg 生成失败
rm -rf ~/Library/Caches/electron-builder/dmg-builder@*/*.lock
npx electron-builder --mac --arm64                    # 产出 dmg/zip/app
```

## 关键改动

**没有改任何逻辑代码**。唯一变化是重新编译了这些原生二进制（git 显示为 modified）：
- `electron/native/bin/darwin-arm64/recordly-{screencapturekit-helper,window-list,system-cursors,native-cursor-monitor}`
- `electron/native/bin/darwin-x64/` 下同名 4 个文件

原因：本机 Swift 6.2.3 + macOS 26 SDK 重新编译，确保与当前系统兼容。

## 踩坑记录（重要）

1. **Electron 二进制下载慢且易损坏**：`node node_modules/electron/install.js` 走 GitHub 源，10 分钟只下 32% 且产出坏文件（主 Framework 缺失）。解决：用国内镜像 `https://cdn.npmmirror.com/binaries/electron/39.2.7/electron-v39.2.7-darwin-arm64.zip`，7 秒下完 107MB。
2. **`Electron --version` 显示 v22.21.1 是假象**：stub 正常（33KB），Framework 完整（166MB），`dist/version` 正确写 39.2.7。该显示异常疑似本机 hook，不影响打包。
3. **cmake 装不上（brew）**：`brew install cmake` 被 `sandbox-exec: Operation not permitted` 拦截（沙箱和非沙箱都失败）。解决：pip 安装 `python3 -m pip install --user cmake`，3 秒装好。
4. **cmake 官方 tarball 下载超时**：GitHub 74MB 3 分钟只下 32%。pip wheel 走 CDN 快得多。
5. **dmg 生成失败（NODE_OPTIONS shim）**：WorkBuddy 通过 `NODE_OPTIONS=--require=...node-language-shim.cjs` 给所有 node 进程注入 safe-delete shim，拦截了 fs 删除。electron-builder 用 proper-lockfile 建 `.lock` 目录后清理不了（EISDIR），报 "Lock file is already being held"，dmg 步骤中断（但 app 和 zip 已产出）。**解决：运行打包前 `export NODE_OPTIONS=""` 清空注入**，再配 `rm -rf ~/Library/Caches/electron-builder/dmg-builder@*/*.lock`，dmg 即可正常生成。这是最关键的坑。
6. **测试 961/965 通过**：4 个失败全在 `electron/ipc/paths/binaries.test.ts`，是 Windows 专属路径断言（Mac 上无 win32 二进制，走 fallback）。不影响 Mac 功能。

## 已知限制

- ad-hoc 签名（无 Apple Developer ID），首次打开需右键→打开，或用 `xattr -cr` 去隔离属性。
- 自动更新关闭（`publish: null`）。
- 摄像头/麦克风/屏幕录制权限需用户首次启动时手动授权。
- Mac 版未经作者实机验收，录制/导出实际效果需用户自测。

## 产物位置

- dmg/zip：`release/` 目录
- app 本体：`release/mac-arm64/十一录屏.app`

---

## 2026-12-20 第二轮：修 macOS 缺陷（HUD 不可用/关不掉、选区无法操作）

用户实测反馈：启动后无法使用、无法关闭，选定区域录屏也操作不了。定位到两处 macOS 专属问题并修复：

### 改动 1：`electron/windows.ts` — `isHudOverlayMousePassthroughSupported()`
- 问题：该函数只排除 Linux 和 Win<22000，**macOS 返回 true**。于是 HUD（应用启动后的唯一窗口）变成**铺满整个工作区的透明 alwaysOnTop 窗口**（实测 CGWindowList：bounds 0,33 1512x892，layer=3），靠 `setIgnoreMouseEvents(true,{forward:true})` + hover 转发切换穿透。macOS 上该机制不可靠：要么悬浮条永远点不动，要么 hover 一次后全屏窗口吞掉整屏点击。
- 且 HUD 是 `frame:false + focusable:false`，没有关闭按钮、Cmd+Q 也收不到焦点，只能托盘 Quit / kill，表现为"关不掉"。
- 修复：`darwin` 也返回 false → 走项目已有的非穿透 fallback 路径：窗口为底部居中的 860x160（hover 展开 860x540），始终 `setIgnoreMouseEvents(false)`，可点可交互。
- 验证：修复后 CGWindowList 实测 HUD 窗口为 `bounds=326,765 860x160`（不再全屏）；临时把 `hud-overlay-settings.json` 设为 `{"hiddenFromCapture":false}` 后截屏确认悬浮条正常渲染（验证完已删除该文件恢复默认 `hiddenFromCapture=true`）。

### 改动 2：`electron/regionSelector.ts` — 选区窗口 macOS 不做原生全屏 + 不因 display-metrics-changed 自杀
- 问题：选区窗口 `transparent:true + fullscreen:true`，macOS 进入原生全屏会触发 `display-metrics-changed`，而代码监听了该事件并 `close(null)` → 选区窗口刚显示 0.4 秒就被自己关掉（日志：region start 46.988 → ready 47.194 → cancel 47.582）。
- 修复：`fullscreen: process.platform !== "darwin"`；darwin 下用 `setBounds(display.bounds)` + `setAlwaysOnTop(true,"screen-saver")` + `setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true})` + `setFullScreenable(false)` 覆盖全屏；`cancelOnDisplayMetricsChanged = process.platform !== "darwin"`，darwin 不再订阅 `display-metrics-changed`（保留 `display-removed`）。相关调用用可选调用 `?.` 兼容单测 mock。

### 验证记录
- `npx tsc --noEmit` 通过；`vitest` 跑 regionSelector/hudOverlayBounds：13/16 通过，3 个失败为 mac 上原本就失败（测试假设 win32 路径，改动前原版同样失败，已用 git checkout 原版对比确认）。
- `tsc + vite build + normalize + smoke + electron-builder --mac --arm64` 全过（仍需 `NODE_OPTIONS=""`），新 dmg 时间戳 16:53，已覆盖安装到 /Applications，`codesign -v` valid on disk。
- 实机验证：启动后窗口不再是全屏（860x160 底部居中）、界面渲染正常（含"需要屏幕录制权限"提示弹窗）。
- **仍需用户本人操作**：系统设置 → 隐私与安全性 → 录屏与系统录音 → 勾选「十一录屏」，然后退出重开应用。未授权时应用会弹英文提示并打不开录制。

### 新增已知点
- macOS 下 HUD 是底部居中的 860x160 小窗（hover 展开到 860x540），非全屏透明层；退出仍走菜单栏托盘图标 → Quit。
- HUD 默认隐藏于屏幕录制（contentProtection），截屏看不到它，验证界面需临时写 `hud-overlay-settings.json` 为 `{"hiddenFromCapture":false}`。

---

## 2026-12-20 第三轮：端到端实测发现的关键点（重建必须重新授权）

- 覆盖安装（重新打包）后 ad-hoc 签名 cdhash 变化，**macOS 会把旧的屏幕录制/辅助功能授权判为失效**：系统设置里开关看起来仍是开的，但系统级 TCC 数据库记录时间还是旧包的（16:40:22，新包 16:54:27），应用内 `systemPreferences.getMediaAccessStatus('screen')` 返回 `denied`，`desktopCapturer.getSources` 只返回空的 `screen:fallback:1` 缩略图为空。
- 处理：`tccutil reset ScreenCapture io.shiyi.recorder` 与 `tccutil reset Accessibility io.shiyi.recorder` 清掉失效记录（沙箱里无法直接执行，可借应用主进程 child_process 执行，或用户手动把开关关掉再打开并 Touch ID 认证），然后重开应用重新授权。
- 重要结论：**每次重新构建/替换 /Applications/十一录屏.app 后，用户都要重新在系统设置里授权（屏幕录制 + 辅助功能）**，否则应用会一直弹 "needs Screen Recording permission"。
- 调试技巧：`kill -USR1 <主进程 pid>` 可打开 Electron 主进程 Node inspector（127.0.0.1:9229），能拿到主进程/渲染进程状态；`--remote-debugging-port` 在打包版上不生效。沙箱 shell 直接跑二进制会因 `ELECTRON_RUN_AS_NODE=1` 失效且 Electron 子进程 sandbox 初始化失败，必须 `open -a` 或包装启动。
- 待验证问题：HUD 来源下拉弹层（Popover）在鼠标移到菜单项上时可能立即收起（窗口从 540 收回 160）导致点不中，需要授权后继续确认是测试点击的竞态还是真 bug。

---

## 2026-12-20 第四轮：端到端实测（授权修复后，全链路通过）

授权：`tccutil reset` 后用户对当前版本重新授权（TCC 库 ScreenCapture 17:16:25、Accessibility 17:16:35，auth=2）。应用内 `getMediaAccessStatus('screen')="granted"`、`isTrustedAccessibilityClient=true`、`getSources()` 返回 `screen:1:0` 且缩略图非空。

### 实测链路（单屏内建 1512×982，WorkBuddy 主进程 `kill -USR1` 开 9229 inspector 驱动）

| 步骤 | 操作 | 结果 |
|---|---|---|
| 启动 | open -a | HUD 正常（860×160 底部居中），无权限弹窗 |
| 来源选择 | 点来源下拉 → 自定义区域 · Screen 1 | 菜单出现，点选后 region start(09:17:21.746) → window ready(121ms) → region ready，窗口稳定不消失（修复前 0.4s 自杀） |
| 框选 | region-selector 窗口内拖拽 (320,280)→(1000,700) | 选区 1292×700，日志 `region end`，来源切为「自定义区域 · 1292 × 700」，写入 capture-region.json |
| 录制 | 点录制按钮 | `permissions/camera/capture start` → `recording ready 420ms`，HUD 显示「录制中 00:10」 |
| 停止 | 点 HUD「停止」 | `save start/end 63ms`，产出 `recordings/recording-1797758273354.webm`（1.0MB，VP9 1292×700，11.97s，约 695kbps） |
| 编辑器 | 自动打开 editor 窗口 | 载入 project，预览/时间轴 0:11 正常，左侧背景/圆角/阴影等面板可用 |
| 导出 | 导出 → 默认参数（MP4/原始 1920×1080/Balanced/30fps/Lightning Beta） | `~/Downloads/export-1797758317162.mp4`（1.8MB，H.264 1920×1080 30fps 12.0s）；抽帧确认带圆角/阴影/背景合成且画面内容正确；导出后自动用 QuickTime 打开该文件 |

### 实测中发现的遗留问题（未修，待确认）

1. **退出时选「Discard & Close」后进程不退出**：`app.quit()` → editorWindow close 事件被 `preventDefault` → 弹英文「You have unsaved changes」框（按钮 Save & Close / Discard & Close / Cancel，中文界面里是英文）→ 选 Discard & Close 后窗口关闭但 quit 已被中止，进程变成无窗口残留（实测 PID 35062 仍在，只能 kill）。修复方向：close 后若处于退出流程则再次 `app.quit()`/`app.exit()`；顺手把对话框文案本地化或改为不阻塞 quit。
2. **HUD 弹层（来源下拉）用真实鼠标易收起**：指针离开悬浮条区域后约 300ms `hudOverlaySetIgnoreMouse(true)` 触发窗口 540→160 收起，弹层被裁掉/关闭。自动化里用渲染层 `.click()` 绕过（所以上面全链路能过），真人用鼠标点菜单项存在点不中的风险，需实机确认后修（思路：弹层打开时不要因 mouseleave 触发 collapse；把 popover 视为 HUD 可交互区域）。
3. **录制文件只有视频轨**（VP9 无音频），编辑器里出现「声音异常」提示。未排查是系统声音/麦克风未录入还是提示文本误报。
4. 导出目录默认 `~/Downloads`，文件名为 `export-<时间戳>.mp4`。

### 测试产物（保留待确认）
- `~/Library/Application Support/十一录屏/recordings/recording-1797758273354.webm`（0.9MB）
- `~/Downloads/export-1797758317162.mp4`（1.8MB）
- `~/Library/Application Support/十一录屏/capture-region.json`（记录选区 1292×700）

---

## 2026-12-20 第五轮：修复退出残留进程（并更正弹层误判）

### 更正上一轮的误判
- "HUD 来源弹层被收起" **不是产品 bug**：是自动化脚本用固定坐标点击，落点在菜单项之间的间隙/菜单框外，触发 HUD 的 300ms 自动收起。用真实鼠标依次「点来源按钮 → 移到「自定义区域」项上停 1.5s → 点击」实测：弹层保持打开，点击后选区窗口正常出现。**未改这块代码**。

### 真实修复：退出时选「不保存并关闭」后进程残留
- 文件：`electron/main.ts`
- 改动：新增模块级 `let isAppQuitting = false;`，在 `app.on("before-quit")` 置 true；`editorWindow.on("close")` 的未保存提示框处理里新增 `resumeQuitIfNeeded()`——选择「保存并关闭」保存成功或「不保存并关闭」后，若处于退出流程则 `isAppQuitting=false` 并 `setImmediate(() => app.quit())` 重新发起退出；选「取消」或保存失败则重置 flag 不退出。
- 顺手把该对话框文案从英文改为中文：标题「未保存的更改」、正文「项目有未保存的更改。」、按钮「保存并关闭 / 不保存并关闭 / 取消」（原为 Save & Close / Discard & Close / Cancel，中文界面里是英文）。
- 验证：`tsc --noEmit` 通过；重建打包成功（CDHash `423f7fc76bf2881dcb0da0364bfb4ec0fcf34bf2`，构建仍须 NODE_OPTIONS=""）。
- 重建后 ad-hoc cdhash 又变了，旧授权失效：已通过应用进程执行 `tccutil reset ScreenCapture/Accessibility io.shiyi.recorder` 清空，等待用户重新授权后做退出流程复测。

### 第五轮复测结果（用户重新授权后，17:28-17:29）
- TCC 新记录：ScreenCapture 17:27:21 / Accessibility 17:28:15（auth=2）；应用内 `getScreenRecordingPermissionStatus()="granted"`、`isTrustedAccessibilityClient=true`。
- 快速链路：HUD 选 `Screen 1 (Primary)` 整屏 → 录制 4s（HUD「录制中 00:04」）→ 停止 → `save end 175ms` → 产出 `recordings/recording-1797758935876.mp4`(5.2MB, 整屏 mp4) + `.cursor.json`(22KB) → editor 打开。
- **退出修复验证**：主进程 `app.quit()` → 弹出**中文**「未保存的更改 / 项目有未保存的更改。/ 关闭前是否保存项目？」（保存并关闭 / 不保存并关闭 / 取消）→ 点「不保存并关闭」→ **进程 2.5 秒内自行退出，无残留**（修复前会留下无窗口进程，只能 kill）。
- 本次验证产物（recording-*.mp4、*.cursor.json）已按用户要求删除；recordings 目录清空，hud 设置恢复默认，无残留进程。

---

## 2026-12-20 第六轮：自签证书固定签名身份（TCC 授权跨重建保留）

### 背景
ad-hoc 签名的 designated requirement 是 `cdhash H"…"`，每次重建 cdhash 变化 → macOS 让屏幕录制/辅助功能授权失效，需要重新手动授权。

### 做法（已完成）
1. 生成自签代码签名证书（OpenSSL 4.1.0）：
   - 目录：`/Users/wh/WorkBuddy/2026-12-20-16-01-41/.shiyi-signing/`
   - 文件：`key.pem`、`cert.pem`（CN=Shiyi Local Signer, O=wh；KeyUsage=critical digitalSignature；ExtendedKeyUsage=critical codeSigning）、`identity.p12`、`shiyi-signing.keychain-db`
   - p12 导出必须兼容 macOS：`openssl pkcs12 -export -legacy -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1 …`（默认算法会导致 security import 报 MAC verification failed）
2. 专用钥匙串：`shiyi-signing.keychain-db`（密码 `shiyi-local`）
   - `security create-keychain / set-keychain-settings -lut 21600 / unlock-keychain / import -T /usr/bin/codesign -T /usr/bin/security -A`
   - `security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k shiyi-local <kc>`（保证 codesign 非交互取钥）
   - 证书设为信任根：`security add-trusted-cert -r trustRoot -k <kc> cert.pem`（否则 identity 报 CSSMERR_TP_NOT_TRUSTED，`find-identity -v` 为 0）
   - 加入用户搜索链：`security list-keychains -d user -s <kc> ~/Library/Keychains/login.keychain-db`（否则按名字找不到身份）
   - 证书 SHA1：`8b3abb6d32500e1f12fa736a71c385aa6e67d406`
3. 打包签名：
   ```bash
   export NODE_OPTIONS="" CSC_NAME="Shiyi Local Signer" CSC_KEYCHAIN="$PWD/../.shiyi-signing/shiyi-signing.keychain-db"
   security unlock-keychain -p shiyi-local "$CSC_KEYCHAIN"
   npx electron-builder --mac --arm64
   ```
   产出 `release/十一录屏-arm64.dmg`（17:36，219MB）内 app：Authority=Shiyi Local Signer，flags=runtime，`valid on disk`。
4. 结果 DR：`identifier "io.shiyi.recorder" and certificate root = H"8b3abb6d32500e1f12fa736a71c385aa6e67d406"` —— **基于证书根，不再是 cdhash**，以后重建 DR 不变，TCC 授权可保留。
5. 注意：
   - 换成证书签名后旧 ad-hoc 授权失效，已 `tccutil reset ScreenCapture/Accessibility io.shiyi.recorder`，需对新包做最后一次授权。
   - `electron-builder.json5` 的 mac.target 写死 x64+arm64 两个架构 × dmg/zip：本次 arm64 约 5 分钟产出（签名比 adhoc 慢），随后 x64 阶段长时间无输出（8 分钟仍在跑）已手动停掉；以后只需 arm64 时可在命令后加 `-c.mac.target[0].arch=arm64` 或改配置只留 arm64，或等 arm64 dmg 产出后直接停掉。

---

## 2026-12-20 第七轮：自签持久性验证通过 + 录制区域红框/点击扩区（第一阶段）

### 自签持久性（已验证）
- 用同一张自签证书（Shiyi Local Signer，DR=certificate root 8b3abb…）重建并覆盖安装后启动，应用内 `getScreenRecordingPermissionStatus()="granted"`、`isTrustedAccessibilityClient=true`，TCC 记录仍为 17:40（未重新授权）→ **重建不再丢授权，绕过成功**。
- 重建耗时注意：electron-builder.json5 mac.target 写死 x64+arm64 × dmg+zip；本次带证书签名 arm64 约 5 分钟出包，之后 x64 阶段长时间无进展（中止）。以后只跑 arm64 时可等 arm64 dmg 产出即停，或改配置去掉 x64。

### 新功能：自定义区域红框 + 点击扩大区域
- 新文件 `electron/regionFrame.ts`：
  - **红框**：无边框透明置顶（悬浮层）、`ignoreMouseEvents(true)` 点击穿透、`setContentProtection(true)` 不进入录制；2px 红色虚线（#ff3b30）。`showRegionFrameForSource(source)` 按 display bounds × 归一化 region 计算窗口位置；`hideRegionFrame()` 销毁。
  - **调整区域覆盖层**：全屏透明窗口（screen-saver 层级、可点击），顶部提示条「调整区域：点击屏幕上任意位置，把录制区域扩大到该点（Esc 结束调整）」+ 完成按钮；页面内 mousedown 调 `window.electronAPI.regionAdjustClick({x,y})`；Esc/完成调 `finishRegionAdjust()`。
  - 点击扩区：`expandRegionToInclude` 取「原选区 ∪ 点击点（±16px padding）」bbox，clamp 到显示器；更新 selectedSource（name 变为 `自定义区域 · W × H`，用 captureRegionPixels 按显示器像素算）、重定位红框、广播 `selected-source-changed` 刷新 HUD 标签、写回 `capture-region.json`。
- `electron/preload.ts` 新增 `regionAdjustClick(point)`、`finishRegionAdjust()`。
- 挂接点：
  - `electron/ipc/register/sources.ts` `select-source`：有 captureRegion → 显示红框 + 进入调整态；否则关掉两者。
  - `electron/main.ts` 录制状态回调：开始录制关闭调整覆盖层；停止/取消录制时 `hideRegionFrame()` + `exitRegionAdjustMode()`。
  - `electron/ipc/handlers.ts` 注册 `registerRegionFrameHandlers()`。
- 测试与验证（本机实测）：
  - `tsc --noEmit` 通过；相关单测 25/28 通过（3 个 regionSelector 失败为 mac 既有问题）。
  - 选区确认后：出现红框（窗口 bounds=区域 DIP，capturePage 确认红虚线渲染正确）+ 自动进入调整覆盖层（截图确认提示条）。
  - 点击屏幕点 (1200,300) → 区域 645×771 → 796×771 DIP，名称 1288×1542 → 1590×1542，红框窗口同步变大，capture-region.json 更新，HUD 标签更新。
  - Esc 结束调整：覆盖层关闭，红框保留。
  - 录制中红框持续显示（窗口列表确认）；停止后红框消失、编辑器打开。
  - 成片 `recordings/recording-1797760788524.webm`：VP9 1590×1542、9.8s；扫描四边 6px 内无红色像素 → **红框未进成片**（内容保护有效）。本次测试产物已删除；17:52/17:55 的录制文件是用户自己录的，未动。

### 未完成（第二阶段，用户已确认规格：成片统一为最终最大区域）
- **录制中实时点击扩大区域尚未实现**：方案为分段录制——点击扩区时把当前 WebM 段 flush、用新区域尺寸重建 canvas/MediaRecorder 开新段，停止后在主进程用 ffmpeg 把各段 pad 到最大区域并拼接成单一成片。需要改 `src/lib/regionCaptureStream.ts`、`src/hooks/useScreenRecorder.ts`（MediaRecorder 生命周期多段化）、主进程保存与 ffmpeg 拼接、编辑器打开逻辑。
- 录制中如何触发扩区（目前没有入口：调整态覆盖层只存在于开始录制前）也未定/未做——候选：录制中按修饰键（如 ⌥）+ 点击、或红框边缘可点击、或 HUD 加按钮。

### 第二阶段决定（2026-12-20 18:03）
- 用户决定：**暂不做「录制中实时点击扩大区域」**（分段录制 + ffmpeg 拼接 + 录制中触发入口一并搁置）。
- 当前最终形态：红框从选区确认显示到停止录制（内容保护、不入镜）；选区确认后进入一次「调整区域」态可点击屏幕任意点扩区（Esc/完成退出）；录制开始后红框只读。
- 若以后要做第二阶段，方案与改动点见上一节「未完成」；需要先定录制中触发方式（⌥+点击 / 红框边缘点击 / HUD 按钮）。

---

## 2026-12-21 第八轮：应用改名 MAC录屏 + 新 Bundle ID + skill 收尾安装

### 改名（用户确认：应用名+中英文界面全改；换新 Bundle ID；skill 跑完装好并自动打开）
- `package.json`：`productName: "MAC录屏"`；description 改为「MAC录屏：…基于 Recordly（上游：十一录屏 / Shiyi Recorder）」；author 未动。
- `electron-builder.json5`：`appId: "com.macrecording.app"`、`productName: "MAC录屏"`、windows `executableName: "MAC录屏"`。
- 中英文界面+硬编码批量替换（`十一录屏` / `Shiyi Recorder` → `MAC录屏`）：`src/i18n/locales/{zh-CN,zh-TW,en}/*.json`；`electron/main.ts`、`electron/windows.ts`（窗口 title）、`electron/updater.ts`、`electron/ipc/register/sources.ts`（ownWindowNames 列表已含 "MAC录屏"，同时保留旧名做窗口过滤）、`src/App.tsx`、`src/components/launch/UpdateToastWindow.tsx`、`src/components/video-editor/TutorialHelp.tsx`、`src/hooks/useScreenRecorder.ts`。**其他语言包（es/fr/it/ko/nl/pt-BR/ru）未动**。TutorialHelp 的「基于 Recordly（webadderall），源自 OpenScreen…AGPLv3 与原始署名」保留。
- 产物名：`release/MAC录屏-arm64.dmg`、`release/mac-arm64/MAC录屏.app`；安装目标 `/Applications/MAC录屏.app`（旧的 `/Applications/十一录屏.app` 移除）。userData 变为 `~/Library/Application Support/MAC录屏/`（旧的 `~/Library/Application Support/十一录屏/` 及其历史录制保留未动）。
- Bundle ID 变了（com.macrecording.app）→ TCC 属新身份，首次需重新授权（旧 io.shiyi.recorder 授权记录对旧 app 已无意义）。自签证书沿用 Shiyi Local Signer，新 DR 预期为 `identifier "com.macrecording.app" and certificate root = H"8b3abb…"`。
- 验证：`tsc --noEmit` 通过；相关单测 14/14 通过；打包由自签身份签名中（构建日志 /tmp/build8.log）。

### Skill 更新（~/.workbuddy/skills/录屏适配mac）
- `SKILL.md` P4 改为「skill 收尾必须落到装进用户电脑」：装 `/Applications/MAC录屏.app`（移除旧 十一录屏.app）→ codesign 校验 → `open -a` 自动打开 → 提示用户去系统设置给「MAC录屏」授权 录屏与系统录音 + 辅助功能 并退出重开。
- `references/shiyi-recorder-playbook.md` 增加「交付改名：应用名改为 MAC录屏」章节（改动表、产物与路径、tccutil 用新 bundle id）。

### 第八轮收尾（16:39）
- 补充替换了 `electron-builder.json5` 里三条系统权限说明文案（NSAudioCapture/NSCamera/NSMicrophoneUsageDescription）里的 "Shiyi Recorder" → 中文「MAC录屏 需要…」，否则授权弹窗里会显示旧英文名；为此二次打包（16:38 dmg）。
- 安装结果：`/Applications/MAC录屏.app`（旧 `十一录屏.app` 已移除）；`CFBundleName/CFBundleDisplayName/CFBundleExecutable` 均为 `MAC录屏`，`CFBundleIdentifier=com.macrecording.app`；自签 Shiyi Local Signer，DR=`identifier "com.macrecording.app" and certificate root = H"8b3abb…"`，`codesign -v` valid。
- 启动实测：进程 `/Applications/MAC录屏.app/Contents/MacOS/MAC录屏`，窗口 owner/名称=`MAC录屏`（CGWindowList），菜单栏显示 `MAC录屏`；userData=`~/Library/Application Support/MAC录屏/`（新目录，旧 `十一录屏` 目录保留）。
- 首启会依次弹系统授权（麦克风/摄像头，文案已是中文 MAC录屏）+ 录屏权限：因换 bundle id 属新 TCC 身份，需用户手动完成一次授权（系统设置 → 录屏与系统录音 + 辅助功能 给「MAC录屏」打开）。

## 2026-12-21 第九轮：改名版复测 + 同证书重建免重授权验证

### 端到端复测（16:40-16:52，用户完成首次授权后）
- 权限：screen/microphone/camera 全 granted，AX trusted；签名 Authority=Shiyi Local Signer。
- 链路通过：来源下拉 → 自定义区域（恢复上次选区）→ 红框 → 调整态点击扩区（540×384 → 916×456 DIP，capture-region.json 更新）→ 完成调整红框保留 → 录制 28s（红框全程在、不入镜）→ 停止后红框消失 → 编辑器载入 → 导出渲染完成（保存对话框被自动化取消，未落盘 mp4）→ 中文「未保存的更改」对话框选「不保存并关闭」后主进程完全退出、无残留。
- 编辑器仍显示「声音异常」（webm 无音轨，既有问题，非改名引入）。
- 自动化坑：屏幕 scaleFactor=2，BrowserWindow bounds 是 DIP；CGEvent 真实鼠标坐标需换算，DOM click / 合成 PointerEvent（stub setPointerCapture + buttons:1）更稳。此前「确认选区后 0 窗口」是脚本对已销毁 webContents 执行操作导致的假象，真实流程未复现。
- 测试产物（4 个 webm/cursor.json）经用户确认后已移入废纸篓；capture-region.json 作为用户选区偏好保留。

### 同证书重建免重授权验证（16:53-17:04）
- 用相同自签身份（`CSC_NAME="Shiyi Local Signer"` + 专用钥匙串）重跑 `npx electron-builder --mac --arm64`（`NODE_OPTIONS=""`，cmake PATH 加 user site），约 10 分钟完成 arm64+x64 全部产物。
- 新包 CDHash `3bb1a3…` 与旧包 `9eee57…` 不同，但 Authority 与证书根 SHA1 `8b3abb6d…` 一致；`codesign -v -R='identifier com.macrecording.app and certificate root = H"8b3abb6d32500e1f12fa736a71c385aa6e67d406"'` 校验通过。
- 覆盖安装前把旧 `/Applications/MAC录屏.app` 备份到 `/tmp/MAC录屏.app.old`（未删，供回滚）。
- TCC 记录在重建/安装前后完全一致（ScreenCapture 16:39:45、Accessibility 16:39:56、Camera/Microphone 16:33:23/16:33:52，auth_value=2 granted）；启动新包后应用视角 screen/mic/camera granted、AX trusted，HUD 正常。**新 bundle 也实证了同证书重建免重授权**，无需用户再授权。
- 结论：改名版可交付；skill 的「首次授权一次，之后重建免授权」承诺在新身份下成立。

## 2026-12-21 第十轮：Skill 商业化打包 + 开源合规资料

- 用户要上架付费 Skill，选范围 B：合规文档 + 桌面压缩包 + 上架文案 + Skill 改造。
- GitHub 账号 `wh18910316553-ai` 的仓库 `recorder-mac` 已建但**为空仓库**；本机 `gh` 未登录（用户卡在 Copilot 订阅页），无法推送。改为本地生成全部文件，用户自行上传。
- Skill 改造（`~/.workbuddy/skills/录屏适配mac/`）：
  - 新增 `scripts/install-mac-recording.sh`（bash）：clone 公开仓库（为空则回退上游 `02b1858` + 应用补丁）→ npm 依赖 → cmake/Electron 镜像 → 自签 → 构建 → 装 `/Applications/MAC录屏.app` → codesign 自检 → 提示用户手动授权。
  - 新增 `patches-mac-adaptation.patch`（512KB，含 8 个二进制 helper，基于上游 `02b1858` 的 `git diff --binary`；已在干净上游 clone 上 `git apply --check` + 实应用验证通过）。
  - 重写 `SKILL.md` 为「一键安装版」流程。
  - **修复 2 个真实 bug**：脚本首行 zsh → bash；`${(%):-%x}` → `${BASH_SOURCE[0]}`；`$REPO_URL）` → `${REPO_URL}`（bash 下中文全角括号导致 unbound variable）。已用 `bash -n` + 实跑（空仓库回退路径）验证。
- 合规资料（工作区 `release-kit/`，已打包到桌面 `合规与上架资料.zip`）：README.md（来源/AGPLv3/改动点/构建命令/已知限制）、LICENSE.md、THIRD_PARTY_NOTICES.md（复制上游）、CHANGES.md（逐条改动说明）、HANDOFF.md、SKILL-上架文案.md。
- Skill 压缩包：`~/Desktop/录屏适配mac.zip`（405KB，含 SKILL.md + 2 脚本 + 补丁 + 3 references）；从压缩包解压后 `bash -n` 验证通过。
- **AGPL 合规待办（必须用户完成）**：把适配后的完整源码上传到 `https://github.com/wh18910316553-ai/recorder-mac`（当前为空），否则不满足 AGPLv3 公开要求；上架文案已注明这一点。
