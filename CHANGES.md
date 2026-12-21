# 改动说明（MAC录屏 相对上游 anshuyi/shiyi-recorder）

本文件按 AGPLv3 要求，说明相对上游项目所做的修改。上游项目地址：https://github.com/anshuyi/shiyi-recorder

## 一、平台适配修复（macOS）

1. `electron/windows.ts` — `isHudOverlayMousePassthroughSupported()` 对 darwin 直接返回 `false`。
   原因：原逻辑把 macOS 当成"支持鼠标穿透"，HUD 变成铺满屏幕的透明置顶窗，hover 转发失效导致点不动、关不掉。修复后走已有 fallback：底部居中 860×160 的小窗。

2. `electron/regionSelector.ts` — darwin 不使用原生 fullscreen；创建后 `setBounds(display.bounds)` + `setAlwaysOnTop(true,'screen-saver')` + `setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true})` + `setFullScreenable(false)`；darwin 不订阅 `display-metrics-changed`。
   原因：原生全屏切换会触发 display 指标变化事件，被自身的 cancel 逻辑捕获，导致选区窗口弹出 0.4 秒就关闭。

3. `electron/main.ts` — 新增模块级 `isAppQuitting`（`before-quit` 置位）；编辑器 `close` 事件中未保存对话框选"保存并关闭/不保存并关闭"后 `setImmediate(()=>app.quit())` 重新发起退出；对话框文案本地化为中文。
   原因：`preventDefault()` 会中止 `app.quit()`，窗口关掉但进程残留。

## 二、新增功能

4. `electron/regionFrame.ts`（新文件）— 自定义区域红色虚线指示框（2px #ff3b30、点击穿透、内容保护不进入录制）；选区确认后进入全屏调整态，点击屏幕任意点把区域扩大到该点，更新 HUD 标签与 `capture-region.json`；Esc/完成退出调整态。
   - `electron/preload.ts` 新增 `regionAdjustClick`、`finishRegionAdjust` 两个 API。
   - `electron/ipc/register/sources.ts` 的 `select-source` handler 挂接显示/隐藏。
   - `electron/ipc/handlers.ts` 注册 `registerRegionFrameHandlers()`。
   - `electron/main.ts` 录制状态回调中，开始时关闭调整层，停止/取消时隐藏红框。

## 三、品牌与文案

5. 应用显示名改为「MAC录屏」，`package.json` 的 `productName`、`electron-builder.json5` 的 `appId`（`com.macrecording.app`）/ `productName` / Windows `executableName` 相应调整。
6. 中英文界面（zh-CN / zh-TW / en 语言包及相关源码硬编码）中的「十一录屏 / Shiyi Recorder」改为「MAC录屏」；保留 TutorialHelp 中"基于 Recordly（webadderall），源自 OpenScreen……AGPLv3 与原始署名"的说明。
7. `electron-builder.json5` 的 macOS 权限说明文案改为中文，表述为「MAC录屏 需要……」。

## 四、构建与签名配套

8. `scripts/setup-selfsign.sh`（随 Skill 提供）— 生成自签代码签名证书、专用钥匙串、信任根并加入搜索链，使 DR 变为 `identifier ... and certificate root = H"...`，重建覆盖安装后 TCC 授权不失效（已实证）。
9. 构建流程增加：`export NODE_OPTIONS=""`（规避宿主注入的 fs shim 导致 electron-builder 锁清理失败）、Electron 国内镜像下载、cmake 走 user-site PATH。

## 未改动

- 上游的核心录制、剪辑、导出、字幕逻辑未改动。
- 其他语言包（es / fr / it / ko / nl / pt-BR / ru）未改动。
