# 西界 iOS

`App/App.xcodeproj` 包含 iPhone、iPad 的应用目标和共享的 `App` scheme。最低部署版本为 iOS 16.4，与当前共享前端的 Safari 构建目标一致。工程固定使用 Capacitor 8.5.2 的官方 Swift Package。默认 Bundle ID 为 `app.elysium.xijie`，图标沿用 Android 自适应图标的前景和背景。

全球版默认显示 **Elynear**，大陆版默认显示「西界」。`prepare.mjs` 根据 `XIJIE_MARKET` 生成默认名称和语言。系统再从 `InfoPlist.strings` 选择本地化名称，英语为 **Elynear**，简体和繁体中文均为「西界」。构建脚本会核对产物内的名称和三份本地化文件。

## 构建与运行

在仓库根目录安装依赖。Node 和 pnpm 版本见 [工具链配置](../../.mise.toml)。Mac 需要安装 Xcode 26 或更新版本、iOS SDK 和对应的模拟器。首次构建需要下载 Swift Package。

```sh
pnpm install --frozen-lockfile
bash mobile/ios/build.sh simulator https://app.example.com
```

把示例域替换为已部署西界服务的 HTTPS 域名。构建脚本会准备服务模式前端、编译模拟器 App，并回读包内的域名、Bundle ID、前端资源及隐私清单。随后打开 `mobile/ios/App/App.xcodeproj`，选择 `App` 和 iPhone 模拟器运行。相机使用实体 iPhone 验证。

也可以在 Windows 或 Mac 单独运行 `node mobile/ios/prepare.mjs https://app.example.com`。生成的资源位于 `App/Generated/`，每次换域或更新前端后重新生成。域名同时决定 WebView 起始页、原生服务请求、App-Bound Domains 和登录回跳。

应用从包内 `AppEntry.html` 启动。WebKit 仅对配置的 HTTPS 根地址提供本地页面响应，入口脚本、样式及登录背景随包加载。首屏更新需要重新构建应用。API、条款及其他线上内容继续使用原 HTTPS 源，仍需部署兼容的服务模式前端和后端。无网络时可正常打开登录页。若本机有未过期且与当前会话 Cookie 匹配的首页摘要，可先只读查看。系统清理缓存、退出登录或会话过期后，需要联网重新获取。快照保存在应用缓存目录，使用当前来源和 HttpOnly 会话派生的密钥加密，单份上限为 512 KiB。

## 登录与发行

1. 在 Apple Developer 中为实际 Bundle ID 启用 Associated Domains。在 Xcode 选择对应的开发团队，或为命令行归档准备好该团队的签名证书和描述文件。
2. 将[域关联示例](../../deploy/production/apple-app-site-association.example)中的两个 App ID 换为签名应用的完整 application-identifier。将文件部署到同一正式 HTTPS 域的 `/.well-known/apple-app-site-association`，返回 200 和 JSON。示例 Caddy 配置从站点构建目录 `.well-known/` 提供该文件，文件缺失时返回 404。登录服务按[渠道配置](../../deploy/logto-auth/README.md)启用真实连接器和原生回跳。
3. 在实体 iPhone 上完成登录与回跳。iOS 17.4 及以上使用系统认证窗口的 HTTPS 回调，较早支持版本使用系统浏览器和 Universal Links。微信走已配置的浏览器渠道。待完成的登录记录保存在本机钥匙串，业务会话由原 WebView 向后端兑换。
4. 发行归档可使用下列命令，依次传入真实域名、开发团队 ID、营销版本和递增构建号。脚本将签名归档保存在 `mobile/ios/App-<版本>-<构建号>.xcarchive`。上传 TestFlight 可在 Xcode Organizer 中选择该归档。

```sh
bash mobile/ios/build.sh archive https://app.example.com YOURTEAMID 1.0.0 1
```

## 功能验收

- 在已安装 Playwright Python 及 WebKit 的环境中，准备资源后从仓库根目录执行 `python -B mobile/ios/tests/verify_offline_entry.py`。该检查使用模拟的原生桥和网络响应。使用 Swift 工具链时可在 `mobile/ios` 下执行 `swiftc App/App/Capture/CaptureRecord.swift App/App/Platform/OfflineHomeIdentity.swift tests/OfflineHomeIdentityTests.swift -o /tmp/verify-offline-home && /tmp/verify-offline-home`，验证会话、过期和大小边界。
- 在模拟器和设备验证首次安装断网冷启、登录后断网重启、网络恢复、退出和切换账号。检查已登录时的首页摘要、退出后的缓存清除、WebKit 进程终止后恢复，以及同源会话、原生授权回跳与拍摄。未验证会话时不能执行账号操作。

- 先在 iPhone 和 Android 登录同一测试账号。在 iPhone 选择已有聊天对象，拍照、确认发送，在 Android 的同一对话回读消息和照片。另测取消、相机权限拒绝、拍摄完成后终止并重新启动应用、切换账号，以及断网后的手动重试。核对待发照片只对原会话开放，重试后服务端只出现一条消息。
- 从资料导出入口选择“文件”中的目录，保存后打开 JSON 核对对应的导出请求。另测取消保存、原文件同名、保存过程中退出账号。测试机分别覆盖本机目录和 iCloud 文件提供方。
- 邮资余额和订单由共享后端提供。iOS 的 StoreKit 2 连接[验单与账本](../../backend/services/gifts/README.md#app-store-consumable-postage)。服务开关默认关闭，仍可查看记录。只有在服务开放、商品和价格匹配、登录身份有效时才可购买。Xcode 本地 StoreKit 数据不能用于线上验单。Apple 沙箱仍需另验。
- 私聊回复通过 [APNs](../../backend/services/conversations/README.md) 和绑定到会话的设备登记投递。由用户主动开启。调试与发布使用不同环境，开启前需为目标 App ID 和签名配置 Push Notifications。退出、切换账号和撤回后的投递与点击也要做实机验收。
- 在 iPhone 的浅色和深色模式下检查聊天输入框、键盘、底部安全区和系统文件选择器。语音能力需按已有功能开关和系统麦克风权限在真机验证。

2026 年 12 月 22 日在 Mac 完成 iOS 模拟器编译、仅供本机运行的签名与资源核验。使用正式主站的 HTTPS 来源，比对 Android 计费候选与 iOS 模拟器程序的 119 个共用文件。启动页和 WebKit 首次加载共用蝴蝶标志，浅色、深色启动均已查看。应用登录页随后使用应用内主题。当时的公开策略在 iOS 提供账号和免登录入口。

本轮核对见[双端验收](../../docs/ios-android-parity.md)。登录入口按后端策略、市场和可用渠道决定，全球版在渠道均可用时 iOS 优先 Apple、Android 优先 Google。使用测试目录走到确认与取消，不代表相应渠道已经在主站开放。离线聊天、手输草稿、音频路由、权限设置和包内媒体由两端各自的原生桥承接。

[启动图源文件](LaunchEmblem.svg)沿用[共享标志的轮廓](../../frontend/src/auth/auth-launch-mask.svg)。更新时用 `rsvg-convert` 分别以 1、2、3 倍输出到 `App/App/LaunchEmblem.png`、`LaunchEmblem@2x.png`、`LaunchEmblem@3x.png`。构建会检查启动故事板、三个尺寸、独立入口与公共资源。模拟器使用本地签名，发行归档仍需原团队配置。真实外部登录、实体机拍摄和文件保存、分发签名及 TestFlight 尚待验收。
