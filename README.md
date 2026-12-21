# MAC录屏 — macOS 适配版

把原本只发布 Windows 安装包的屏幕录制工具，在 macOS（Apple Silicon）上打通构建链、修复平台缺陷、完成签名授权并落地安装的完整版本。

## 来源与授权（重要）

本项目是 **anshuyi/shiyi-recorder（十一录屏 / Shiyi Recorder）** 的 macOS 适配与改造版，遵循上游的 **AGPLv3** 协议。

- 上游项目：https://github.com/anshuyi/shiyi-recorder
- 上游是 **Recordly**（Copyright (C) 2026 webadderall，https://github.com/webadderallorg/Recordly）的独立衍生项目。
- Recordly 源自 **OpenScreen**（Copyright (c) 2025 Siddharth Vaddem），保留其 MIT 声明。
- 完整许可证见 [LICENSE.md](LICENSE.md)，第三方组件声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

依据 AGPLv3 要求：本项目以相同协议公开全部源码；不得使用 Recordly 的名称或品牌；必须在界面与仓库中保留对上游的署名。上述署名与许可文本均已随仓库与安装包提供。

**本适配版源码**（含下列全部改动）：https://github.com/wh18910316553-ai/recorder-mac

## 本适配版做了什么（改动点）

| 类别 | 改动 |
|---|---|
| 平台构建 | 打通 macOS arm64 构建链：Node 22 / Xcode CLT / cmake / Electron 国内镜像 / Swift helper / whisper runtime；`export NODE_OPTIONS=""` 规避 electron-builder 锁清理失败 |
| HUD 缺陷 | `electron/windows.ts`：macOS 关闭"鼠标穿透"，悬浮条从全屏透明窗改为底部居中 860×160，解决点不动、关不掉 |
| 选区缺陷 | `electron/regionSelector.ts`：macOS 不用原生 fullscreen，改用 `setBounds`+`screen-saver` 层级，且不订阅 `display-metrics-changed`，解决选区窗口 0.4 秒自杀 |
| 退出缺陷 | `electron/main.ts`：新增 `isAppQuitting`，未保存对话框选完后重新发起退出，解决无窗口残留进程；对话框本地化为中文 |
| 新功能 | `electron/regionFrame.ts`：自定义区域红色虚线框（点击穿透、内容保护不入镜）+ 选区确认后进入调整态，点击屏幕任意点扩大区域并持久化 |
| 品牌 | 应用名改为「MAC录屏」，Bundle ID `com.macrecording.app`，中英文界面文案统一；保留 AGPL 署名 |
| 签名 | 提供 `scripts/setup-selfsign.sh`：自签证书固定签名身份，重建后 TCC（录屏/辅助功能）授权不失效 |

详细逐文件改动与复现命令见 [HANDOFF.md](HANDOFF.md)（若随仓库提供）与本仓库提交历史。

## 环境要求

- macOS 13+，Apple Silicon（arm64）
- Node.js 22+、Xcode Command Line Tools、`python3 -m pip install --user cmake`
- 约 10 分钟构建时间；首次需用户手动在系统设置中授权

## 构建与安装

```bash
git clone https://github.com/wh18910316553-ai/recorder-mac.git
cd recorder-mac
npm ci --ignore-scripts
python3 -m pip install --user cmake
export PATH="$HOME/.local/lib/python3.13/site-packages/cmake/data/bin:$PATH"

# Electron 二进制用国内镜像（官方源慢且易坏）
curl -fL -o /tmp/electron.zip "https://cdn.npmmirror.com/binaries/electron/39.2.7/electron-v39.2.7-darwin-arm64.zip"
rm -rf node_modules/electron/dist && unzip -q /tmp/electron.zip -d node_modules/electron/dist
node node_modules/ffmpeg-static/install.js
npm run prepare:mediapipe-assets
npm run build:native-helpers

# 自签证书（可选但推荐：固定签名身份，重建后免重复授权）
# 默认参数：输出目录 ~/.workbuddy/local-codesign、身份名 "Local Dev Code Signer"、钥匙串密码 "local-sign"
bash scripts/setup-selfsign.sh
export NODE_OPTIONS=""            # 必须，否则 dmg 生成失败
export CSC_NAME="Local Dev Code Signer"
export CSC_KEYCHAIN="$HOME/.workbuddy/local-codesign/local-codesign.keychain-db"
security unlock-keychain -p "local-sign" "$CSC_KEYCHAIN"

npx tsc && npx vite build --config vite.config.ts
npm run normalize:electron-main-cjs && npm run smoke:electron-main-cjs
npx electron-builder --mac --arm64

# 安装
hdiutil attach release/MAC录屏-arm64.dmg -mountpoint /tmp/macrec-dmg -nobrowse
cp -R /tmp/macrec-dmg/MAC录屏.app /Applications/
hdiutil detach /tmp/macrec-dmg
open -a "/Applications/MAC录屏.app"
```

**首次启动后必须手动授权**：系统设置 → 隐私与安全性 → 「录屏与系统录音」和「辅助功能」给 MAC录屏 打开开关，然后退出重开。这一步只能由用户本人完成。

**换签名身份后**需清掉旧授权记录再重授一次：

```bash
tccutil reset ScreenCapture com.macrecording.app
tccutil reset Accessibility com.macrecording.app
```

**更省事的方式**：Skill「录屏适配mac」的 `scripts/install-mac-recording.sh` 已封装以上全流程（含补丁自动应用），一条命令装完。

> 构建也可用 `scripts/install-mac-recording.sh` 里同样的自签参数，无需手动填钥匙串路径。

## 已知限制

- 录制生成的 WebM 仅含视频轨（无系统音频），编辑器会提示"声音异常"——属上游既有行为。
- 录制中实时扩大区域尚未实现（当前为选区确认后的一次性调整态）。
- 自签证书需在本机信任一次；换机器或换签名身份需重新授权。

## 许可

AGPLv3。见 [LICENSE.md](LICENSE.md)。
