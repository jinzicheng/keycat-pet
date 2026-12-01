# SignPath Foundation 申请资料

## 项目信息

- Project name: Keycat
- Repository: `https://github.com/jinzicheng/keycat-pet`（建库后确认）
- License: MIT
- Platform: Windows (Electron 33 + C# helper)
- Description: A transparent desktop pet cat that animates keycaps from real keyboard input.
- Download page: GitHub Releases
- Code signing policy: `CODE_SIGNING_POLICY.md`

## 构建命令

```powershell
npm ci
npm run pack:win:portable
```

产物：

```text
dist/Keycat-win32-x64.zip
```

`tools/build-windows.ps1` 会先调用 `tools/build-hookserver.ps1` 编译 C# helper，再打包 Electron 应用。构建完全来自本仓库源码。

## 需要签名的文件

- `Keycat.exe`
- `resources/app/hookserver.exe`

## 申请入口

https://signpath.org/apply

## 申请前检查

- [x] MIT LICENSE
- [x] 公开源码仓库（待创建）
- [x] README 有功能说明和下载/构建说明
- [x] `CODE_SIGNING_POLICY.md`
- [x] GitHub Actions Windows 构建
- [ ] 仓库已公开
- [ ] SignPath 账号启用 MFA
- [ ] 指定 Authors / Reviewers / Approvers
- [ ] 提交申请并等待审核

## 审核通过后

1. 在 SignPath 创建 project / signing policy / artifact configuration
2. 把 workflow 中注释的 SignPath step 打开
3. 配置 `SIGNPATH_API_TOKEN` 与 `SIGNPATH_*` variables
4. 每次 release 手动批准签名
5. 用 `Get-AuthenticodeSignature` 验证 `Status = Valid`

## 重要说明

SignPath 签名解决“发布者可信度”，不保证联想管家一定放行全局键盘读取。HIPS 输入过滤仍需单独放行。
