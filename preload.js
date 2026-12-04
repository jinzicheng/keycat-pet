const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('keycat', {
  // 全局键盘钩子送来的按键
  onKey: (cb) => ipcRenderer.on('keycat:key', (_e, code) => cb(code)),
  onKeyUp: (cb) => ipcRenderer.on('keycat:keyup', (_e, code) => cb(code)),
  // 全局鼠标位置（屏幕坐标），用来让瞳孔跟着鼠标
  onCursor: (cb) => ipcRenderer.on('keycat:cursor', (_e, pt) => cb(pt)),
  // 钩子是否可用
  onHookStatus: (cb) => ipcRenderer.on('keycat:hook', (_e, ok) => cb(ok)),
  // 暂停/恢复反应（猫仍陪着，但不飞键帽）
  onPaused: (cb) => ipcRenderer.on('keycat:paused', (_e, paused) => cb(paused)),
  // 皮肤切换：black / gray
  onVariant: (cb) => ipcRenderer.on('keycat:variant', (_e, variant) => cb(variant)),
  // 主进程心跳：用来判断渲染进程的任务循环还在不在跑
  onTick: (cb) => ipcRenderer.on('keycat:tick', (_e, seq) => cb(seq)),
  tock: (info) => ipcRenderer.send('keycat:tock', info),
  // 渲染进程确认收到按键（用于排查「收到但没反应」）
  logKey: (info) => ipcRenderer.send('keycat:renderer-key', info),
  // 渲染层自己的 DOM keydown：告诉主进程「刚发生过真实按键」，用于自证时间戳
  realKey: () => ipcRenderer.send('keycat:realkey'),
  setClickThrough: (on) => ipcRenderer.send('keycat:set-clickthrough', on),
  quit: () => ipcRenderer.send('keycat:quit'),
  // 控制面板：读取状态、执行动作、接收状态推送
  panelState: () => ipcRenderer.invoke('keycat:panel-state'),
  panelAction: (action, value) => ipcRenderer.send('keycat:panel-action', action, value),
  onPanelState: (cb) => ipcRenderer.on('keycat:panel-state', (_e, state) => cb(state)),
  platform: process.platform,
});


