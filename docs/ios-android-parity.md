# Elynear 双端开发与本地验收

本轮范围为面向海外的 iOS 和 Google Play 服务版。两端从同一提交构建，入口和手势遵循各自平台约定。原生交付结果、商店回执和主站可用性分别核对。这里记录的是开发环境结果，尚未签发新版本。

## 日常开发

1. 从同一提交确认共享页面、接口和两个原生宿主的行为。新入口先核对后台策略、平台能力和关闭状态。保留对已安装旧版本的兼容，未开通的服务不得给出成功反馈。
2. 为新增交互同时加上两端检查。至少走一遍首次使用和一次回访，涵盖拒绝、取消、弱网、小屏或大字模式中的相关约束。按实际用户任务验证操作后果和恢复路径。
3. 在配置好的 Mac 从仓库根目录运行下列命令。它只针对本轮创建的临时设备。登录渠道、私聊内容、动态和订单历史使用隔离数据。页面测试没有与主站建立真实会话。

```sh
mobile/mac-play run python3 -B mobile/verify_pair.py
```

脚本先运行移动端检查、前端类型与单元测试、Swift 和 Java 逻辑测试。再依次启动 iPhone Simulator 与 Android AVD，并核对首次登录、回访、聊天、通话确认、动态、隐私和钱包。最后对构建后的界面补测错误恢复和支付状态。日志位于命令首行给出的私有目录。任何一端缺少工具或关键断言都会使命令失败。测试结束回收该次创建的模拟设备。

大范围改动及打包前用 `mobile/mac-play run python3 -B mobile/verify_pair.py --extended`。它另做 30 组构建后界面检查，包括双端动效交接、人物、记忆、信件、动态图片、共同心愿、赠礼、账号删除和会话恢复。界面检查使用隔离数据。两台模拟器仍会分别启动，任何一个环节失败都将停止。

- Mac 需要 Xcode 和可用的 iOS 17 以上模拟器运行时，Node、pnpm、JDK、Android SDK 和 Python 版本见 [Mac 工具入口](../mobile/mac-play)。安装仓库锁定的依赖、Swift Package 和 Gradle 缓存。Python 需能导入 Pillow、Playwright 并找到 Chromium 和 WebKit。
- Android 测试使用命令行工具、Emulator 和 API 35 的 default 镜像，处理器架构跟随 Mac。测试用 SDK 可与构建 SDK 分离。非默认位置用 `--emulator-sdk` 指定。模拟器通过受限回环地址加载同一次生成的页面，ADB 命令指定临时设备序列号并再核对 AVD 名称。实际 Play 包另做静态核对。
- iOS 使用专用 `.invalid` 来源和模拟器本地签名。XCTest 仅向本轮模拟器提供虚构读数据。应用包检查排除调试脚本和商店样例配置。Android 调试签名也仅供临时模拟器运行。脚本不选择发行密钥、上传应用或操作实体手机。
- 涉及服务端改动时，另在临时 PostgreSQL 运行 Identity、Conversations、Gifts 对应的集成测试及恢复检查。涉及网页或原生资源时，对完整的 APK 和 iOS 模拟器程序运行 [verify-shared-ui.py](../mobile/verify-shared-ui.py)。它比较共同网页资源与服务来源，iOS 单文件入口和原生代码各自验收。

### 渠道差异

全球登录顺序由[身份服务](../backend/services/identity/src/login-policy.ts)按平台和可用渠道决定。验收时同时检查另一平台的登录方式能否找到和取消。原有 Play 商店渠道的年龄说明、邀请及共同心愿的历史查看限制仍按[版本标记](../frontend/src/commerce/freePlay.ts)应用。iOS 沿用自身的服务能力和地区策略。不能用浏览器预览、Android 调试包或在测试目录中打开的渠道推断真实商店用户一定能看到某个入口。

通话确认页保存两张模拟器截图，分别为 `ios-call-ready.png` 和 `and-call-ready.png`。在截屏前检查合成声音的提示没有被截断，随后退出，从未连接的状态回到聊天。测试脚本不会同意麦克风、隐私或交易提示。

## 本轮按任务核对

| 用户任务 | 共同要求及已做的本地检查 | 还需单独验证 |
| --- | --- | --- |
| 第一次登录 | 在全球版且两种渠道都开放的测试目录中，iPhone 首选 Apple，Android 首选 Google。菜单保留另一渠道与账号入口。点选、取消、切换均不提交登录。 | 真实渠道开关、域名关联、本人选账号、外部登录与回跳。 |
| 回访和网络波动 | 两端按当前来源和会话显示可用缓存。隔离宿主已走过服务返回 503、重开聊天、恢复连接和会话过期。系统网络变化只唤醒前台读取，继续尊重服务端的等待时间。 | 真实路由切换、后台进程被系统回收、两台真机同时收取同一账号的消息。 |
| 聊天与草稿 | 近期文字和图片缓存按会话隔离。手输草稿单独加密，恢复时避开已输入内容，语音转写不纳入。清空、发送成功或失去权限后不能靠旧写入重新出现。图片展示仍需服务端允许。 | 真实相机拍摄、图库与文件提供方、取消和中断、跨端回读。 |
| Moments 和探索 | 使用有内容的动态列表，走过多图预览、切换、操作菜单和评论框。检查收起键盘后的页面位置、横屏进入世界和 Find them、返回后的操作区。 | 主站实际账号内容、上传后另一设备可见性及真实通知。 |
| 隐私及通知 | 保留分用途的主动确认与撤回。弹层打开后底部导航不能抢点击。Android 已到应用信息页。iPhone 模拟器能打开系统设置并回到原处，但只看见设置首页。推送登记、关闭、切换账号和点击路由分层测试。 | iPhone 权限页实际落点、APNs 和 FCM 的设备登记、锁屏收件与点开后会话归属。 |
| 语音与媒体 | 查看可用和不可用状态，进入通话准备后离开。两端桥接处理音频路由及中断，未发起真实通话。iOS 从包内加载内置场景图和媒体，远程业务数据仍归属 HTTPS 服务。 | 麦克风采集、听筒、免提、蓝牙和系统来电中断。 |
| 钱包与退款 | iOS 使用 StoreKit 2，Android 使用 Play Billing。核对空订单和使用记录，以及价格变化、待处理、恢复与退款界面。Apple 本地交易覆盖未完成、确认和撤销。数据库检查重复投递、跨账号、价格、退款与冲正。 | 两个商店的真实测试商品、测试账户、商店回执、通知和钱包流水逐笔核对。 |

双端全量体验走查还使用过隔离的模拟器宿主、虚构会话和受控故障。它们能复现聊天缓存与断线恢复。通用的回归命令只用空设备和只读样例，不能替代所有故障和设备场景。Android 单独的离线模型演示仅存在于调试变体，正式渠道未包含，未将它计入两端商店版本。

## 上线前的边界

- [iOS 工程](../mobile/ios/README.md)的 Apple 登录、回跳以及推送需要实际 App ID、团队、关联域和签名能力。主站是否对当前用户开放登录仍以运行时策略为准。没有为主站新增身份或改登录策略。
- [推送配置](../backend/services/conversations/README.md)分开 APNs 与 FCM 的环境、密钥与发送状态。私聊推送不带正文。应分别核对拒绝、退出、多账号、撤销后点击和旧设备令牌，未授权不主动登记。
- [App Store 配置与验单](../backend/services/gifts/README.md#app-store-consumable-postage)默认关闭。沙箱和生产订单不得进入同一钱包环境。上线前先验证备份、迁移和恢复，再联调商品、服务端签名验证、通知与退款。测试目录的金额没有写入商店或生产配置。
- [上一轮 48 项检查](elynear-1.0.7.md)保留了原始走查结果和当时的候选指纹。实际分发版本及后续发布步骤仍以[发布交接](play-handoff.md)为准。本轮到本地验收为止。

## 12 月 30 日本地候选

Android 使用 1.0.7（20261231）全球 Play 配置，未签名。iOS 为 Debug 模拟器构建，只使用本地模拟器身份。两端配置同一服务来源，没有在本次静态比对中启动主站会话。AAB 和 APK 中的 122 个应用文件一致。iOS 的 121 个共享文件逐个匹配，另一个文件为各平台的离线恢复页。设备启动时实际使用的资源与后台能力仍需在发布环境单独核对。

| 本地文件 | SHA-256 |
| --- | --- |
| AAB | `9571eae41e6746d5542b35a86834f12afcee73901ae853f64e04a3418276ba30` |
| 配套 APK | `9540eab36061a1c4c6d9759ecb90b553df3a71b0ddbf9d6a91ef0bb2c78e8fd8` |

在制作候选的 Mac 复核归档时，`--push` 仅检查包内的消息推送配置。以下命令会在本地重新生成校验记录。

```sh
KIT="$HOME/Library/Application Support/Elynear/Android/Play/Candidates/20261231/Elynear-Play-1.0.7-20261231-9571eae4"
ART="$KIT/mobile/artifacts/xijie-20261231-play-unsigned"
./mobile/mac-play run python3 -EB mobile/verify-release.py "$ART.apk" \
  --aab "$ART.aab" --web-root "$KIT/mobile/.tmp/release-web" \
  --origin https://app.reunion.chat --market global --play --push \
  --version-code 20261231 --version-name 1.0.7
bash mobile/ios/build.sh simulator https://app.reunion.chat
./mobile/mac-play run python3 -EB mobile/verify-shared-ui.py \
  "$ART.apk" mobile/ios/DerivedData/Build/Products/Debug-iphonesimulator/App.app
```
