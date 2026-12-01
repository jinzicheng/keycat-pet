# BongoCat 拆解笔记（供 Keycat 学习）

调研对象：`https://github.com/vladelaina/BongoCat`  
当前克隆提交：`29ccda67802e6b6727acae0bdf42f50277f9aade`  
许可证：源码 `AGPL-3.0-only`；默认模型/贴图资产 `MIT`。

> 重要：BongoCat 源码是 AGPL-3.0，不能把它的代码直接复制进 Keycat（Keycat 当前是 MIT）。可以学习架构和交互思想，然后独立实现。

---

## 1. BongoCat 是什么架构

不是 Electron，而是：

- C11 + C++17
- SDL3
- OpenGL
- Live2D Cubism
- 原生 Win32 / macOS / Linux 平台层

核心分层：

```text
平台输入监听（键盘/鼠标/手柄）
        ↓
原子输入队列（key/mouse edge + 合并鼠标位置）
        ↓
主线程 app loop
        ↓
模型参数 / overlay / 快捷键 / 音频
        ↓
Live2D / OpenGL 合成
        ↓
透明置顶窗口
```

它最值得学的不是“用了 Live2D”，而是：

1. 输入监听与渲染线程解耦
2. 按键是 down/up 边沿，不是一次性“飞一个键帽”
3. 输入队列有容量上限和恢复队列
4. 鼠标移动合并，避免高频移动挤掉按键
5. 只有窗口可见、需要更新时才渲染
6. 窗口默认不抢焦点，支持点击穿透

---

## 2. Windows 输入路径的真实情况

BongoCat README 里提到 Windows Raw Input，但当前源码实际不是 Raw Input：

- `src/platform/windows_input.c` 使用：
  - `SetWindowsHookExW(WH_KEYBOARD_LL, ...)`
  - `SetWindowsHookExW(WH_MOUSE_LL, ...)`
- `src/platform/windows_direct_input.c` 的 DirectInput 只用于鼠标相对移动，不用于键盘。
- 源码中没有找到 `RegisterRawInputDevices` / `WM_INPUT` / `RIDEV_INPUTSINK` 的实际实现。

它还有一个独立输入线程：

- `CreateThread`
- `MsgWaitForMultipleObjects`
- 每 25ms 调一次 `bongo_cat_windows_keyboard_reconcile`
- 用 `GetAsyncKeyState` 只做“按键松开丢失后的对账”，不是主采集路径

### 对 Keycat 失焦收键问题的结论

BongoCat 的 Windows 键盘主路径仍然是 `WH_KEYBOARD_LL`。  
如果本机 HIPS 拦截后台低级键盘钩子，BongoCat 很可能也收不到失焦按键。

所以：

- 不要把 BongoCat 当成绕过 HIPS 的证据
- 不要因此重新打开已经排除的四条用户态路径
- 它值得学的是输入状态管理，不是“换一个 API 就能绕过”

---

## 3. BongoCat 的按键 → 动画映射

关键文件：

- `src/core/app_state.c`
- `src/render/overlay.c`
- `src/core/input_state.c`

流程：

1. 平台层发出 `KEY_DOWN` / `KEY_UP` 事件
2. `bongo_cat_app_apply_input` 调用 `bongo_cat_overlay_key`
3. overlay 根据键名找：
   - `resources/right-keys/<KeyName>.png`
   - `resources/left-keys/<KeyName>.png`
4. 按下时显示对应手的按键图，并设置手部 Live2D 参数
5. 松开时清除当前按键状态
6. 如果键帽/手部状态丢失，输入队列的 recovery 逻辑会补回 key-up

这带来的体验差异：

- 按住键时手会持续按住，不是只闪一下
- 快速连打有明确 down/up 顺序
- 键位左右手分工清晰
- 丢 key-up 时不会永久卡住

---

## 4. Keycat 可以直接借鉴的设计

### 4.1 输入事件从“只有 keydown”升级为“down/up 边沿”

当前 Keycat 主要是“收到一个键码 → 飞一个键帽”。  
可以升级为：

```text
keydown(code) → 按下状态 + 键帽飞出 + 爪子落下
keyup(code)   → 松开状态 + 爪子回弹
```

好处：

- 长按不重复乱飞
- 左右爪/头部可以持续保持按压姿势
- 连击状态机更准确
- 更接近 BongoCat 的“手在键盘上”的感觉

### 4.2 自动释放 + 恢复队列

借鉴 BongoCat：

- 每个按下的键记录时间
- 如果超过阈值没有 keyup，自动释放
- keyup 事件丢失时，用恢复队列补发
- 按设备/窗口切换时清空按压状态

Keycat 可以先做简化版：

- `Map<code, { downAt, releasedAt }>`
- 500ms~1s 没有 keyup 自动释放
- 只影响动画，不发送任何系统输入

### 4.3 鼠标移动合并

BongoCat 把鼠标位置单独合并，避免高频 mousemove 挤占按键队列。  
Keycat 目前已经做了“移动 20fps / 静止 4fps”的 IPC 降频，可以继续：

- 光标只保存最新坐标
- 不进入按键队列
- 渲染线程按帧取最新值

### 4.4 按需渲染 / dirty 标记

BongoCat 只在窗口可见且 dirty 时渲染。  
Keycat 当前固定 30fps，可以继续优化为：

- 有按键、鼠标移动、状态变化：30fps
- 纯待机：15fps
- 窗口隐藏：停止 rAF/补帧
- 没有可见变化：不写 DOM style

### 4.5 皮肤/模型包思路

BongoCat 把模型、按键贴图、动作、声音分成可发现/可导入的资源包。  
Keycat 现在只有黑猫/灰猫两个内置 SVG 场景。  
下一步可以做轻量皮肤包：

```text
skins/<id>/
  skin.json
  scene.svg
  preview.png
```

`skin.json` 里声明：

- 名称/作者/版本
- 主色/强调色
- 左右爪锚点
- 键帽位置映射
- 可选音效

不要一开始就做 Live2D，成本太高。

### 4.6 快捷键与托盘

BongoCat 有可配置快捷键：

- 显示/隐藏猫
- 打开设置
- 镜像
- 点击穿透
- 置顶

Keycat 可以后续加：

- `Ctrl+Alt+K` 显示/隐藏
- `Ctrl+Alt+P` 暂停反应
- `Ctrl+Alt+T` 点击穿透
- 快捷键只在应用内/托盘配置，不改变输入采集

---

## 5. 不建议照搬的部分

1. **不要重写成 C/SDL/OpenGL**  
   Keycat 是 Electron，现有动画和皮肤已经能跑，重写收益低、风险高。

2. **不要复制 BongoCat 源码**  
   AGPL-3.0 会传染；只学思想和数据流。

3. **不要用 BongoCat 证明 Raw Input 能绕过 HIPS**  
   它实际用的也是 `WH_KEYBOARD_LL`。

4. **不要直接引入 Live2D**  
   需要 Cubism SDK、模型授权、资源管线；对当前桌宠不是必要项。

5. **不要做自动按键/自动节奏**  
   用户已经明确否决。BongoCat 的输入也是真实输入驱动。

---

## 6. 建议的 Keycat 下一步顺序

### P1：按键 down/up 状态机（Keycat 已实现，见交接文档 18.6）

- 主进程/渲染层增加 keyup 通道
- `press` / `release`
- 长按保持爪子/头部状态
- 自动释放兜底
- 不影响失焦采集逻辑

### P2：输入队列与恢复

- keydown/keyup 边沿队列
- 鼠标位置合并
- 丢 keyup 自动补发
- 窗口切换/隐藏时清理按压状态

### P3：按需渲染

- 待机 15fps、活动 30fps
- 隐藏时停止绘制
- 只更新变化中的 DOM 属性

### P4：轻量皮肤包

- `skins/<id>/skin.json + scene.svg`
- 托盘切换
- 保持内置黑猫/灰猫作为 fallback

### P5：快捷键

- 显示/隐藏、暂停、点击穿透
- 托盘可配置
- 不新增系统输入模拟

---

## 7. 一句话总结

BongoCat 最值得学的是：

> 把键盘当成“按下/松开的持续状态”，而不是“按一次飞一个键帽”；  
> 用独立输入队列、自动释放和按需渲染，让桌宠稳定、低耗、可扩展。

但它不是 HIPS 绕过方案。Keycat 的失焦收键问题仍然需要系统级放行或内核/驱动级方案，不能靠换一个开源桌宠来绕开。