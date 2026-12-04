# Keycat 桌宠 · 桌面应用

[![build-windows](https://github.com/jinzicheng/keycat-pet/actions/workflows/build-windows.yml/badge.svg)](https://github.com/jinzicheng/keycat-pet/actions/workflows/build-windows.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
桌面上一只猫。**在任何软件里打字**，键帽就从它的键盘飞出来。

透明窗口、无边框、始终置顶、不占任务栏，菜单栏/托盘图标里可以开关。

---

## Mac 安装（发给朋友的那份）

文件夹 `Keycat-Mac安装包` 里有三样东西：

```
install.command    ← 双击这个
electron.zip       ← 运行时（别删）
app/               ← 应用代码
```

**装法：**

1. 把整个文件夹放到「下载」或任意位置（**三个文件必须在一起**）
2. 双击 `install.command`
   - 如果提示没有执行权限：右键 → 打开方式 → 终端
   - 或者在终端里：`cd ~/Downloads/Keycat-Mac安装包 && bash install.command`
3. 它会自动解压、组装、签名、打开

**第一次运行**，macOS 会问「辅助功能」权限：

> 系统设置 → 隐私与安全性 → 辅助功能 → 勾选 **Keycat**

授权后，在微信、Word、浏览器里打字，猫都会跟着动。

> 为什么要这一步：监听全局键盘在 macOS 上属于敏感权限，苹果强制要求用户手动授权。
> 不授权也能用，只是猫不会对打字有反应（其余功能正常）。

**为什么不是直接给 .app：** 没签名的 .app 从网上下载后会被 Gatekeeper 拦。
脚本里做了 `codesign --sign -`（临时签名）+ 去掉隔离属性，这样才能正常打开。

---

## Windows 安装

`dist/Keycat-win32-x64/` 整个文件夹拷到任意位置，双击 **Keycat.exe**。

第一次运行 Windows SmartScreen 可能提示「未知发布者」→ 点「更多信息」→「仍要运行」。

2026-12-01 SignPath Foundation 申请未通过，原因是项目公开可见度不足；当前 Windows 包仍未签名。

## Download / Privacy / Reputation

- Download: [DOWNLOAD.md](DOWNLOAD.md)
- Privacy policy: [PRIVACY.md](PRIVACY.md)
- Reputation and verification: [REPUTATION.md](REPUTATION.md)
## Code signing policy

Keycat currently has no trusted code-signing certificate. The SignPath Foundation application was not approved on 2026-12-01 because the project did not yet meet the Foundation's public-visibility requirements. Windows builds remain unsigned until a commercial certificate or paid signing service is available.

详见 `CODE_SIGNING_POLICY.md` 和 `docs/代码签名.md`。

---

## 数据目录

配置、日志、按键记录统一放在系统 userData：

- Windows：优先 `%APPDATA%\Keycat\`；如果该目录被安全软件以 `EPERM` 拒绝创建，会自动回落到程序目录下的 `userdata\`
- macOS：`~/Library/Application Support/Keycat/`

从旧版（配置放在 exe 旁边）升级时，首次启动会自动把 `keycat-config.json` 迁移到新目录，不会覆盖已有新配置。

---

## 用法

- **拖动**：按住猫拖到任意位置
- **打字**：在任何软件里敲键盘，键帽从猫的键盘飞出来
- **控制面板**：桌面「Keycat 控制面板」快捷方式，或托盘菜单「打开控制面板」；可显示/隐藏猫、暂停、换肤、调大小、重置位置\n- **托盘 / 菜单栏图标**：
  - 显示 / 隐藏
  - 暂停 / 恢复反应（猫仍陪着，但不飞键帽）
  - 鼠标穿透（让点击落到下面的窗口）
  - 大小（80% / 100% / 120% / 150%）
  - 皮肤（黑猫 / 果果灰猫）
  - 重置位置
  - 打开日志目录
  - 开机自启
  - 退出
- **声音**：默认关闭（桌宠不打扰）
- **窗口位置/大小**：自动记住；换显示器或拔掉显示器后会夹回当前工作区
- **不抢焦点**：启动、托盘恢复显示、重置位置都只显示窗口，不激活、不打断当前输入
- **真实连打反馈**：连续敲键时尾巴摆动和呼吸会加快；没有按键时不会自己生成键帽
- **按住/释放**：真实按键按下时键帽和对应爪子保持按下，松开回弹；丢失 keyup 时 1.5 秒自动释放
- **采集模式**：默认“BongoCat 兼容：仅低级钩子”；如果本机仍被拦，可在托盘切到“钩子 + Raw Input + 轮询”，重启生效
- **行为状态机**：`idle / typing / combo / rest`；连续 8 个真实按键进入连击，45 秒没有真实按键进入休息；Backspace/Enter 有专属头部反应
- **性能**：去掉重 SVG 模糊/颗粒滤镜；键帽节点对象池复用；rAF + 单一 33ms 兜底调度

---

## 自己改 / 重新打包

```bash
cd 桌宠app
npm install                 # 装依赖
npm start                   # 本地跑起来看效果
npm run pack:win            # 打 Windows 便携目录
npm run pack:win:portable   # 编译 hookserver + 打 Windows 便携 zip（可选 Authenticode 签名）
npm run pack:mac            # 打 Mac 版（必须在 macOS 上执行）
```

改猫的造型：`renderer/keycat.js` 里的 `SCENE`（黑猫）和 `SCENE_GRAY`（灰猫）。
Windows 便携包脚本在 `tools/build-windows.ps1`。无网络时可执行 `npm run pack:win:portable -- -SkipPack -RefreshApp`，复用现有 Electron 运行时并刷新 app 源码。设置 `KEYCAT_PFX_PATH` / `KEYCAT_PFX_PASSWORD` 或 `KEYCAT_CERT_THUMBPRINT` 后会调用 `signtool.exe` 做 Authenticode 签名；没有证书时只能生成未签名包，不能伪造签名。
`renderer/pet.html` 里把 `variant="black"` 改成 `variant="gray"` 就是果果；也可以直接右键托盘图标 → 皮肤。

---

## 结构

```
桌宠app/
├── main.js              主进程：窗口、托盘、全局键盘钩子
├── preload.js           安全桥（只暴露必要接口）
├── renderer/
│   ├── pet.html         窗口内容
│   └── keycat.js        猫的绘制 + 键帽动画（无依赖）
├── assets/              图标
├── installer/
│   └── install.command  Mac 安装脚本
└── tools/               构建辅助脚本
```

---

## 已知限制

| 情况 | 说明 |
|---|---|
| 没给「辅助功能」权限（Mac） | 猫不动，但其他功能正常 |
| 输入法组字过程 | 只认物理按键，拼音上屏前也能动 |
| 全屏游戏 / 全屏视频 | 置顶窗口可能被全屏应用盖住 |
| 未签名 | 首次打开会有安全提示；SignPath Foundation 申请未通过 |





