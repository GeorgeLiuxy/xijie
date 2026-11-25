# 西界 iOS

`App/App.xcodeproj` 包含 iPhone、iPad 的应用目标和共享的 `App` scheme。最低部署版本为 iOS 16.4，与当前共享前端的 Safari 构建目标一致。工程固定使用 Capacitor 8.5.2 的官方 Swift Package。默认 Bundle ID 为 `app.elysium.xijie`，图标沿用 Android 自适应图标的前景和背景。

## 构建与运行

在仓库根目录安装依赖。Node 和 pnpm 版本见 [工具链配置](../../.mise.toml)。Mac 需要安装 Xcode 26 或更新版本、iOS SDK 和对应的模拟器。首次构建需要下载 Swift Package。

```sh
pnpm install --frozen-lockfile
bash mobile/ios/build.sh simulator https://app.example.com
```

把示例域替换为已部署西界服务的 HTTPS 域名。构建脚本会准备服务模式前端、编译模拟器 App，并回读包内的域名、Bundle ID、前端资源及隐私清单。随后打开 `mobile/ios/App/App.xcodeproj`，选择 `App` 和 iPhone 模拟器运行。相机使用实体 iPhone 验证。

也可以在 Windows 或 Mac 单独运行 `node mobile/ios/prepare.mjs https://app.example.com`。生成的资源位于 `App/Generated/`，每次换域或更新前端后重新生成。域名同时决定 WebView 起始页、原生服务请求、App-Bound Domains 和登录回跳。应用在设备上加载该域名已部署的页面，使用同源 `/v1` API 和 HttpOnly 会话，因此该域也要部署本版本的**服务模式**前端。连接失败时显示随包提供的离线提示。

## 登录与发行

1. 在 Apple Developer 中为实际 Bundle ID 启用 Associated Domains。在 Xcode 选择对应的开发团队，或为命令行归档准备好该团队的签名证书和描述文件。
2. 将[域关联示例](../../deploy/production/apple-app-site-association.example)中的两个 App ID 换为签名应用的完整 application-identifier。将文件部署到同一正式 HTTPS 域的 `/.well-known/apple-app-site-association`，返回 200 和 JSON。示例 Caddy 配置从站点构建目录 `.well-known/` 提供该文件，文件缺失时返回 404。登录服务按[渠道配置](../../deploy/logto-auth/README.md)启用真实连接器和原生回跳。
3. 在实体 iPhone 上完成登录与回跳。iOS 17.4 及以上使用系统认证窗口的 HTTPS 回调，较早支持版本使用系统浏览器和 Universal Links。微信走已配置的浏览器渠道。待完成的登录记录保存在本机钥匙串，业务会话由原 WebView 向后端兑换。
4. 发行归档可使用下列命令，依次传入真实域名、开发团队 ID、营销版本和递增构建号。脚本将签名归档保存在 `mobile/ios/App-<版本>-<构建号>.xcarchive`。上传 TestFlight 可在 Xcode Organizer 中选择该归档。

```sh
bash mobile/ios/build.sh archive https://app.example.com YOURTEAMID 1.0.0 1
```

## 功能验收

- 先在 iPhone 和 Android 登录同一测试账号。在 iPhone 选择已有聊天对象，拍照、确认发送，在 Android 的同一对话回读消息和照片。另测取消、相机权限拒绝、拍摄完成后终止并重新启动应用、切换账号，以及断网后的手动重试。核对待发照片只对原会话开放，重试后服务端只出现一条消息。
- 从资料导出入口选择“文件”中的目录，保存后打开 JSON 核对对应的导出请求。另测取消保存、原文件同名、保存过程中退出账号。测试机分别覆盖本机目录和 iCloud 文件提供方。
- 邮资余额和历史订单由共享后端提供。当前 iOS 购买使用已有的“购买暂未开放”反馈，保留查看和刷新订单。StoreKit 商店商品、服务端验单与权益发放仍需独立接入和沙箱验收。
- 在 iPhone 的浅色和深色模式下检查聊天输入框、键盘、底部安全区和系统文件选择器。语音能力需按已有功能开关和系统麦克风权限在真机验证。

当前已在 Windows 构建服务模式前端，登录、拍照、导出和订单相关的 60 个前端回归用例通过。已用 Swift 6.2.4 解析 11 个 Swift 源文件，并在 Linux 运行登录回跳规则和待发照片持久化、重试状态的验证。已交叉检查 Xcode 工程、scheme、资源和权限清单。iOS SDK 编译、模拟器启动、真实外部登录、实体机拍摄与文件保存、签名归档及 TestFlight 仍待具备 Apple 构建环境和实际服务后验收。
