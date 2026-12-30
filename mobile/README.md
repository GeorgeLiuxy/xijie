# 西界移动端

iOS 和 Android 按同一份[双端开发与验收清单](../docs/ios-android-parity.md)推进。在具备两端工具链的 Mac 上，从仓库根目录执行 `mobile/mac-play run python3 -B mobile/verify_pair.py`。该命令依次运行两台独立模拟器，不使用已连接的真机。iOS 工程与构建方式见 [iOS 说明](ios/README.md)。

## Android 版本与交接

Google Play 的内部测试、封闭测试和正式发布共用 `app.elysium.xijie`。从另一台电脑接手时，请先读[当前验收进度](../docs/play-readiness.md)与[签名和安装核对步骤](../docs/play-handoff.md)。下文的 `internal` 是早期独立安装的 APK，不能用于更新通过 Google Play 安装的应用。

桌面名称跟随系统语言。全球版默认显示 **Elynear**，简体和繁体中文显示「西界」。大陆版默认显示「西界」，英语显示 **Elynear**。应用、启动入口和聊天通知共用 `@string/app_name`。并排安装时用包名、签名和版本号核对渠道，不给桌面名称添加测试后缀。切换应用内的内容语言不会直接更改桌面名称。

## 在 Mac 上继续 Play 内测

在仓库根目录使用 [mac-play](mac-play)。它只调整子进程环境，不改终端配置，不继承 Android 签名变量。检查、测试和验包可以分开运行。验包只读原始文件，不重建、不安装、不启动手机应用。

```sh
./mobile/mac-play check
./mobile/mac-play test
./mobile/mac-play verify
```

- `check` 检查 [.mise.toml](../.mise.toml) 中的 Node 和 pnpm、Python 3.11+、JDK 21、PowerShell 7.4+、Android SDK 36 和 Build Tools 36.0.0，再用 Gradle 离线加载工程。首次使用需备妥 Gradle 8.13 和依赖缓存。可使用现有的 `PATH`、`JAVA_HOME` 和 `ANDROID_HOME`。也可在 `~/Library/Application Support/Elynear/Toolchains` 下使用专用的 `jdk21/Contents/Home`、`node22/bin`、`python3/bin`、`pnpm/bin` 和 `pwsh`。局部工具优先。
- `test` 运行移动端单元测试、TypeScript 检查、前端及 Android 登录回跳测试。需要项目的 Node 依赖。单独执行命令可用 `./mobile/mac-play run pnpm exec tsc --noEmit`。
- `verify` 从 `~/Library/Application Support/Elynear/Android/Play/Candidates` 读取[已选定候选](../docs/play-handoff.md)。检查未签名 AAB、匹配的 APK 和暂存网页。用 `--signed` 检查已签名 AAB 的摘要、Mac 上传证书及全部原始条目。Google 通知的生效时间之后，可用 `--play-upload-der` 再核对控制台最新下载的上传证书。用 `--transport-id` 只读查询手机的包名、构建号、安装来源和默认回跳。未指定设备时不访问手机。

## 早期主站内测与 USB 联调

早期的主站联调使用 `mobile/artifacts/elynear-v1-internal.apk`，包名 `app.elysium.figma.dev`，固定连接 `https://app.reunion.chat`。下列记录只供维护旧渠道。当前 Pixel 8 交付统一使用 Google Play 的内部测试轨道。停止使用 `--google-trial`，Gradle 也会拒绝 `-PxijieGoogleTrial=true`。

| 构建 | 版本与签名 | 使用范围 |
| --- | --- | --- |
| 主站内测 `internal` | 历史安装 `1.0.0-internal.9`，历史候选 `1.0.3-internal.10`，沿用原测试签名 | 包内网页，主站 HTTPS，关闭应用调试、WebView 调试、混合内容和明文网络，不带 Play 购买 |
| USB 联调 `debug` | `0.1-usb-debug`，`versionCode=1`，与内测同包名、同测试签名 | 本地开发服务器，需要 USB 反向转发。与主站内测占用同一安装位置 |
| 商店发行 `release` | 包名 `app.elysium.xijie`，独立版本序列与发行签名 | 使用 `build-release.ps1`。仅 Play 变体带购买能力，内测 APK 不用于上架 |

### 构建主站内测包

Windows 与 macOS 共用 [build-internal.py](build-internal.py)。准备 Node 依赖、Python 3、JDK 21、Android SDK 36 和 Build Tools 36.0.0。在仓库根目录执行，使用自己的 `JAVA_HOME` 和 `ANDROID_HOME`。已有推送的内测版需提供匹配内测包的 `XIJIE_FIREBASE_CONFIG`，避免升级后缺失通知功能。

**换电脑时只配置一次。** [内测版本清单](android/internal-version.json)记录已分发版本的内容摘要和原内测证书的公开指纹。签名检查只读公钥证书。签名构建开始前先检查原内测密钥库，结束后检查产物签名。旧 USB APK 可选，存在时仍比对。项目只提交公开指纹，任何密钥库、口令和原始 Firebase 配置都留在受控环境。

- 原电脑继续使用项目的 `mobile/.android-user-home/debug.keystore`。若已在安全位置保管，可将 `XIJIE_INTERNAL_ANDROID_HOME` 指向包含该文件的绝对目录，优先级最高。
- Mac 默认优先读取 `~/Library/Application Support/Elynear/Android/Internal/debug.keystore`。需要迁移时，仅由持有人经加密介质将原项目内测文件放入该目录，保留原件，将目录及文件权限分别设为 700、600。勿覆盖系统默认调试签名或使用 Play 上传密钥。项目中的旧目录仍可用。
- 原内测证书与 Play 上传证书、商店分发证书用途不同。缺原内测密钥时可使用 `--unsigned` 编译和验证。独立输出保存在 `mobile/artifacts/unsigned/`，不能直接安装。不要通过改指纹、卸载或清除数据强行更新。

```sh
python3 -B mobile/build-internal.py --jdk "$JAVA_HOME" --check-signer
python3 -B mobile/build-internal.py --jdk "$JAVA_HOME" --sdk "$ANDROID_HOME" --unsigned
# 首次签名核对通过后，正常更新只需执行这一条构建命令
python3 -B mobile/build-internal.py --jdk "$JAVA_HOME" --sdk "$ANDROID_HOME"
```

Windows 使用原来的构建命令。

```powershell
python -B mobile/build-internal.py --jdk "$env:JAVA_HOME" --sdk "$env:ANDROID_HOME"
```

默认构建 `global` 市场的服务模式网页，开启运营统计与投放，随后组装并核验 APK。脚本仅在核验通过后替换同名产物，打印 APK 和网页入口的 SHA-256，不连接手机或部署主站。Gradle 缓存齐全时可加 `--offline`。合并验收时加 `--verify-only`，构建并校验候选包，保留 artifacts 里的已发 APK。保留 Python 断言，不使用 `-O`。

- [internal-version.json](android/internal-version.json) 统一控制内测版本。当前 `versionName` 为 `1.0.3`，候选 `versionCode` 为 `10`，网页修订号自动生成为 `v1.0.3-b10`。版本名采用三段数字，构建号范围为 2 至 2100000000。可选的 `--revision` 只校验该修订号，不能指定功能分支名。
- 如需复用已构建的网页，用 `--web-root` 指向同一市场、同一修订号的完整服务模式产物。核对打包入口与待部署网页的哈希。单独更新线上网页不会更新已安装的首屏。
- 仅在明确需要大陆市场时使用 `--market mainland`，输出 `elynear-v1-mainland-internal.apk`。该变体不写入 Google Web 客户端 ID，与默认包共用包名和签名，无法作为另一款应用并装。

### 内测构建号与发布基准

同一包名的所有市场和大版本共用递增的 `versionCode`。脚本同时检查 [internal-version.json](android/internal-version.json) 中的 `published` 和 `mobile/artifacts/elynear-*-internal.apk` 内的实际包名及构建号。旧版同为 1 的历史包可以保留。当前已分发基准来自设备读回的全球版 `1.0.0-internal.9`，换机器后即使没有旧 APK，仍会校验基准。

1. **构建前**先同步最新发布记录，保留上一版 APK、源码版本、构建输入和哈希。只调整顶层 `versionName` 和 `versionCode`，保留 `published`。修改包内内容、切换市场或改变版本名时，使用比已发布和本地候选包都高的构建号。仅原市场、原版本、相同内容的重建可沿用当前最高号。
2. **构建后**记录脚本输出的 APK 文件 SHA-256、网页入口 SHA-256 和 `After release, record as published` 后的 JSON。脚本不会自动将候选包登记为已发布。同一个工作目录会阻止并发构建。多台机器发包时需协调构建号，发布前重新核对最新基准。
3. **确认分发成功后**，对实际分发的 APK 运行下方第一条命令，核对结果与输出 JSON 中的 `contentSha256` 相同。将整段 JSON 替换到 `internal-version.json` 的 `published` 字段，并将更新后的基准同步到仓库。保留本次版本名、构建号、市场和内容摘要。不要用尚未分发的候选包更新基准。

```powershell
python -B mobile/internal_version.py mobile/artifacts/elynear-v1-internal.apk
python -B mobile/test_internal_version.py -v
```

第一条命令只读 APK。它按 ZIP 中每个文件的路径和解压内容 SHA-256 生成映射，按路径排序后编码为紧凑 UTF-8 JSON，再计算 SHA-256。文件名或内容变化会改变摘要，时间戳、压缩方式、条目顺序和目录条目不会。签名证书另行核验。第二条命令只用临时 ZIP 验证版本规则。

### 保留资料更新与回退

1. 覆盖前核对目标设备、已安装的包名、签名证书、构建号和启用状态，留存旧 APK 和版本记录。APK 只包含程序，无法备份本机草稿。核实需要保留的未发送内容，尤其是旧 USB 来源或独立试验包中的内容。
2. 对同包名、同签名且版本符合要求的主包，在已获授权的设备上使用 `adb -s <设备序列号> install -r mobile/artifacts/elynear-v1-internal.apk` 原位更新。核对首次安装时间、应用数据目录标识、启用状态、版本号以及原主站账号和本机草稿。签名不符或版本倒退时停止，不卸载、不清数据、不强制降级。
3. 主站、USB 回环源和 `trial.reunion.chat` 的 Cookie 与网页存储相互隔离。原独立试验包 `app.elysium.xijie.googletrial` 的账号、会话、游客资料和草稿不会自动转入主包。已有主站账号应先用原凭证登录，再从账号设置关联 Google。同一邮箱不能代替绑定验证。确认旧资料得到保留前不要删除旧包。
4. 若需回退客户端，用已验证的旧功能代码和仍兼容当前服务与本机存储的构建配置，沿用主站来源、包名和签名，以更高的 `versionCode` 构建修复包，再原位更新。旧 USB 包的构建号为 1，不能作为 V1 的常规回退包。回退服务时保留已使用的登录与账号恢复渠道。

### 核对手机上实际安装的版本

服务构建同时核对入口、市场、模块、注册的原生插件和包内资源。只有校验通过才保存发行 APK、AAB 和报告。验包通过不能证明用户已经登录。下例中的设备号须取自 `adb devices -l` 对应行的 `transport_id`，替换示例中的 7。

```sh
python3 -B mobile/verify_installed_service.py --transport-id 7 --kind internal \
  --candidate mobile/artifacts/elynear-v1-internal.apk --web-root mobile/.tmp/internal-web-global
```

[回读工具](verify_installed_service.py)仅检查指定设备主用户的全球版基础包，临时副本用后移除。内测版核对原签名、HTTPS 回跳和完整 APK。临时并排版使用 `--kind localtest`，不得声明正式回跳，输出 `NO_GOOGLE_RETURN`。计费版使用 `--kind play`、对应的 AAB 及 `mobile/.tmp/release-web`，检查 Play 来源、分发签名、版本、DEX 与网页。Play 的语言、密度、架构等拆分包需另验。工具不安装、不启动、不读取账号或草稿。

交付主站体验时核对报告里的 `serviceOrigin` 为 `https://app.reunion.chat`。界面、版本号和包名相同也可能接到了 USB 只读服务。Pixel 8 上保留数据升级的独立包 `app.elysium.xijie.sessionqa` 用 `--kind sessionqa` 核验，候选文件必须是同一份已签名的主站 APK。旧的本机缓存测试包会被拒绝。这个独立包支持西界账号登录，报告中的 `NO_GOOGLE_RETURN` 表示它不接收正式渠道的 Google 回跳。验包不会读取用户账号、登录或提交人物资料。

### 主站 Google 验收

主站将 Google 浏览器回跳送往固定包名。Play 版与主站内测版各自接收自己的请求。其他后缀不能接收这两个包的授权结果。新宿主在展示和发起授权前都检查回跳能力，未注册的应用不会要求用户同意条款后再报错。

**可复现的原生准备检查。** 使用全新、无个人资料的 Android 模拟器和独立的 SDK 调试签名。指定模拟器编号和上一步的全球版未签名 APK。检查会拒绝真机、原内测签名及存在同包名程序的环境，不清空原安装。模拟器测试只走准备、重复点击、取消、重试与过期取消，不发起真实 Google 授权。

```sh
bash mobile/android/auth-preparation/run.sh emulator-5586 \
  mobile/artifacts/unsigned/elynear-1.0.3-internal.10-global-unsigned.apk
```

默认内测包只嵌入公开 Web 客户端 ID。系统账号选择还需同项目的 Android OAuth 客户端登记主包包名与实际测试签名 SHA-1，服务端启用 Google 和原生回流，设备具备 Google Play 服务。2026 年 12 月 22 日读取的主站策略仅向全球版 Play 客户端开放系统账号选择器。当前内测登录、账号关联和敏感操作的重新验证都走系统浏览器。

主站不在 `assetlinks.json` 发布内测调试签名。请验证内测浏览器到达 `https://app.reunion.chat/native-auth/complete-internal` 后，用户主动点击返回按钮，以 `/native-auth/complete` 唤起 `app.elysium.figma.dev`。浏览器停靠地址和传给应用的路径不同。发行包和 Play App Signing 的登记单独维护，保留原有域名关联。使用合成测试账号验证取消、冷启动恢复、原密码与 Google 登录后的账号一致性，以及免登录入口。包内静态检查无法证明实际授权成功。

## 登录渠道与联调

常规构建默认连接账号服务。未配置代理时使用同源 API，服务异常不会回退到演示账号。仅开发或测试环境可显式设置 `VITE_XIJIE_AUTH_MODE=preview` 运行隔离样例，不能连接业务服务。

短信由身份服务的 `OIDC_SMS_DELIVERY_ENABLED` 与 Logto 实际登录方式共同控制，默认关闭。本地 Mock SMS 不对外投递，联调时保持关闭。真实渠道配置后在身份服务设置为 `true` 并重启，客户端下次读取登录策略时更新入口，无须重新打包。密码登录、短信找回及第三方登录分别判断，读取失败后可重试。

## Android 和 iOS 如何同步功能

两个客户端共用仓库根目录的 `frontend/` 和 `backend/`。Android 宿主在 `mobile/android/`，iPhone 宿主在 `mobile/ios/`。两台电脑上的功能开发分支汇入同一个主分支。发版时从同一个提交或标签构建两端，部署该提交的服务模式网页和对应后端，并给两个安装包配置同一正式 HTTPS 域名。可以用 `git rev-parse HEAD` 对照提交号，用 `git status --short` 查看有没有只存在于本机的改动。未提交或只提交在另一分支里的代码不会随主分支同步。

构建后可以把 Android APK 带到 Mac，与 Xcode 产出的 App 一起核对。以下命令比较两个包内的服务地址，并逐文件比较共同网页资源的 SHA-256，发现缺失或差异时返回失败。Windows 上可先以 `mobile/ios/App/Generated` 替代最后一个参数，核对 iOS 准备阶段的资源。两个宿主有各自的离线提示页。

```sh
python3 mobile/verify-shared-ui.py /path/to/android-release.apk /path/to/App.app
```

可选参数 `--check-deployed` 会在两个包的网页资源一致后访问共同的 HTTPS 域名，核对首页、`/?action=delete-account` 注销入口和静态资源的实际内容，并检查脚本、样式和 HTML 的响应类型。默认只比较本地文件。

Android 宿主和网页构建将 Chromium 103 作为兼容下限。识别到更旧的内核时显示中英文更新提示，可查看更新方式后重新检查。无法识别版本时沿用原启动流程。安装包的 Android API 级别与 WebView 内核版本需分别验证。

Android HTTPS 内测版、正式版和 iOS 从应用包启动首页，保留配置域名的 HTTPS 来源和会话 Cookie。Android 读取包内 Vite 资源，iOS 由同一份源码另构建内联入口。仅发布网页不会更新已安装版本的首屏，更新前端需重新打包。服务端需保持已安装版本的 API 兼容性。USB 调试版继续从开发服务器加载。

原生端先在设备上检查当前来源的会话。没有登录记录或已确认失效时显示登录入口。登录方式和协议版本仍以在线服务为准。检测到会话时先进入「相见」，在后台联网核验。仅有 Cookie 时可以显示页面框架。只有匹配且在有效期内的本地记录才能用于只读展示。慢连接可重试，暂时超时不会被当成退出。连接期间点过的私聊仅在身份一致时衔接到在线内容，返回会取消这次选择。

原生端用当前会话核对账号和有效期后保存最多 200 条联系人和最近会话摘要，单份上限 512 KiB。Android 使用 Keystore 和禁止备份的应用私有文件，iOS 使用加密缓存文件。只读内容仅在来源、会话 Cookie 和有效期匹配时可用。首次升级需联网同步一次。退出、切换账号、会话失效和撤回授权时会清理或作废旧摘要。服务端远程撤销在设备离线期间无法即时获知，恢复联网后重新核验。离线不排队发送消息或执行交易。首次开通书信保存、回信或赠礼记录时，只有确认此前的私聊访问权限未变，才沿用聊天缓存。撤回、无法确认的授权变化和旧会话仍按原规则作废。

Android 构建 8 在同一登录校验下增加加密 SQLite 缓存。聊天和照片内容使用 Android Keystore 的密钥分别加密，每条记录用 AES-GCM 校验。索引不含明文账号、人物、会话或媒体编号。数据库位于应用禁止备份目录，类型、时间和密文长度等淘汰信息可见。退出或确认身份失效后清理，删除、覆盖和清空会使旧写入凭证失效。

- 私聊只保存打开过的、服务端确认可见的普通文字。默认最近一页 50 条，翻看更多后最多保留最近 150 条。每人最多 512 KiB，总计最多 64 个会话、12 MiB，写入 14 天后过期。旧窗口用新读取的窗口替换。离线阅读不会标记已读，开启隐藏摘要时离线详情也隐藏文字。
- 私照和缩略图每次展示前仍申请服务器读取授权。内存最多 48 项、12 MiB、10 分钟。两端原生缓存各最多 256 项、48 MiB、48 小时，每项上限 1 MiB。缩略图最长边 768 像素，原图另存。超过单项上限时仍可在线读取。所有记录还受会话有效期限制。
- iOS 使用相同的会话和授权边界，在应用缓存目录加密保存会话和图片。两端都可以在身份仍可核对时恢复近期手输的聊天草稿。最多保留 32 份、每份 32 KiB、24 小时。语音转写不写入草稿。用户清空、成功发送、切换账号或撤回相关授权后，旧内容不得恢复。
- 前台有一条[会话事件流](../backend/services/conversations/README.md#前台会话变化)。健康连接下，空闲聊天和会话列表每 90 秒核对一次，生成中、等待回执或审核时可加快。退后台关闭连接，断线和重连补读，旧服务自动回退到原刷新路径。

### 构建 9 的 Android 私聊通知

全球版沿用 `app.elysium.figma.dev`、原登录项目和签名。构建前在当前进程设置 `XIJIE_FIREBASE_CONFIG`，指向 Firebase 下载的 Android 客户端 `google-services.json`。本机可使用下面的命令。应用服务账号文件只能交给后端发送进程。

```powershell
$env:XIJIE_FIREBASE_CONFIG = Join-Path $env:LOCALAPPDATA 'Elynear\Android\google-services.json'
python -B mobile/build-internal.py --jdk "$env:JAVA_HOME" --sdk "$env:ANDROID_HOME" --verify-only
```

未设置该变量时，应用没有推送 SDK、通知权限、通知设置入口和接收服务。单独验包时也应使用相同配置或显式指定 `--push`。不同包名需分别登记，当前内测客户端配置不能用于上架包名。生成的 APK 包含客户端所需的公开标识，原始 JSON 和后端私钥不应出现在包内或 Git 中。

先完成[服务端配置](../deploy/production/README.md)，测试手机需具备可用的 Google Play 服务。登录后在「我 → 消息通知」手动开启，首次默认 22:00 至次日 08:00 免打扰，可调整或关闭，也可以按人物静音。前台仍用事件流，后台只显示通用提醒，点开后校验当前会话及目标消息。换号、退出或撤销授权后不应再打开旧聊天。关闭通知后先在本机停用，若服务端未确认需联网重试。

实测时先确认普通未读私聊可以触发通知，再把应用切到后台，使用 `adb shell am kill app.elysium.figma.dev` 模拟可回收的后台进程，确认进程消失后再触发回复，验证通知和点击定位。系统设置里的「强行停止」会使应用进入停止状态，需要重新打开，不能用来代替进程回收测试。还应分别验证拒绝权限、静音、已读、重新登录、离线后重连及无 Google Play 服务的降级行为。

验收时分别用未登录和已同步账号，在飞行模式下强停应用后重开，再恢复网络。另测网络连接正常但接口超时、返回 503、401、切换账号和隐藏消息摘要。前端受控验证命令为 `python frontend/test/visual/verify_offline_startup.py dist`，需先生成服务模式构建。登录回跳、系统返回、相机、键盘和购买依赖平台实现，需在两端分别验收。比如当前 iOS 支持查看订单，购买仍显示暂未开放。跨设备数据用正式服务的同一测试账号验证：一端发一条消息，另一端重新打开同一对话，核对消息内容与条数。本机演示账号、草稿与演示回复只用于本机体验。

## USB 联调环境

本目录承载仓库内的 [共享 React/Vite 前端](../frontend/)。以下内容仅适用于本地调试。按各服务说明准备本地数据库、Logto、对象存储和七份私有 `.tmp/*-dev/server.env` 并完成构建与迁移后，可从仓库根目录运行 `node mobile/run-usb-services.mjs`。仅用于默认 5174 调试源，进程占用本机 3101–3107 端口，退出时同步停止。另行启动同源前端预览并设置 USB 反向转发。该命令不会启动数据库、迁移或后台任务。

- 包名：`app.elysium.figma.dev`；名称：`西界`。
- Android API 24+；compile/target SDK 36；JDK 21；Gradle 8.13；AGP 8.13.2；Capacitor Android 8.5.2。
- 官方模板及 runtime 已复制到本目录，来源与 runtime 构建版本调整见 `sources.json`；许可证随 runtime 保留。
- `MainActivity` 继承 Capacitor `BridgeActivity`，注册 `WindowSurface` 以同步前端主题与窗口底色，并让前端优先处理应用内返回。Manifest 声明 `adjustResize`。
- SystemBars 保留默认 `insetsHandling: css`、默认系统栏样式和显示状态；Capacitor 按 WebView 版本及 `viewport-fit` 处理自身 inset，并提供 `--safe-area-inset-*`。这里没有额外消费或覆盖这些变量。

### 构建 USB 调试包

本轮登录接入补充 Google 的系统浏览器回流和微信官方 OpenSDK `6.8.40`。微信公开 AppID 通过构建参数 `-WechatAppId` 提供，默认空值不初始化 SDK；AppSecret 只在 Logto 服务端。debug／release 只导出各自 `${applicationId}.wxapi.WXEntryActivity`，保留微信 SDK 对回调来源的信任检查，未增加 Android 权限。包验证器读取真实 APK／AAB Manifest、DEX 和能力方法，检查官方 SDK、Google、正确回调类和精确权限集合。

独立 API34 模拟器已通过 51 条原生受控断言，覆盖 Google prepare、同账号重新验证、加密私有授权记录、实际进程终止后原键恢复、socket 断流、未知结果、取消及迟到回包。见[原生验证](../.tmp/login-native-research-20261117/verification.json)。这些受控端点和 instrumentation 结果不等于真实微信／Google／Apple 授权，也没有把它们计作物理手机验证。实际渠道、正式签名与域名配置见[登录渠道配置](../deploy/logto-auth/README.md)。

设置 `JAVA_HOME` 指向 JDK 21，从 `mobile/` 在 PowerShell 运行 `./build-debug.ps1`。SDK 优先使用 `ANDROID_HOME`，其次是 `ANDROID_SDK_ROOT` 和 Windows 默认 SDK 目录。脚本也支持 `-Jdk` 和 `-Sdk` 参数。Gradle 依赖从 Google/Maven Central 获取。缓存完整后可加 `-Offline`。脚本不启动服务或安装到手机。环境变量仅在进程内设置，结束后恢复；不会改变系统持久环境变量。TEMP/TMP 临时指向本目录 `.tmp/`，避开本机 JDK 的默认临时目录管道连接错误。debug 签名保存在本目录的 `.android-user-home/`，不应提交或分享。

输出：`artifacts/xijie-figma-usb-debug.apk`；日志：`artifacts/build-debug.log`。更换机器可通过参数指定已安装的 JDK/SDK。

调试服务使用不同端口时，可加 `-Origin http://127.0.0.1:5184`。只接受带明确端口的 HTTP 回环源，不接受外部主机、凭据、路径、查询或片段；构建脚本在 `mobile/.tmp/` 暂存独立 debug assets，不改仓库默认的 `5174` 配置或 release 配置。Gradle 只将该暂存目录用于 debug variant。对应核验执行 `python verify-apk.py --origin http://127.0.0.1:5184`；不传参数时仍核验默认 `5174`。手机使用同一端口做 `adb reverse tcp:5184 tcp:5184`，服务的 CSRF／cookie 源配置也必须精确匹配，不改写请求的 Origin 头。

运行 `python verify-apk.py` 可重新核验 APK 包名、名称、debug 标记、launcher、API 级别、adjustResize、实际打包的 loopback 网络策略及 v2 签名；结果保存为 `artifacts/verification.json`。它不连接设备。

2026-11-06 本机结果：正常官方依赖解析后构建成功（71 tasks），上述 APK 核验 PASS。首次纯离线尝试缺少部分 Maven 元数据，不能称为首次离线构建成功；过程日志保存在 `artifacts/`。

## 可选本机语音与离线模型调试

仅用于独立的 ARM64 调试设备。此预览和主站内测共用 `app.elysium.figma.dev`，版本为 `0.1-experience`、构建号 1。不要替换已安装的主站或 USB 包，也不要降级、卸载或清理其数据。此模式使用预览身份，禁止导入真实账号资料。只使用本人或已获明确授权的声音。参考声音用到的 ZipVoice 和 Vocos 组合仅供非商用试验，模型、运行库缓存、录音及产物均不得入库或随正式版本分发。

从仓库根目录运行，需已安装项目依赖、Python 3.11+、JDK 21 和 Android SDK 36。以下准备命令会下载并校验各自的固定依赖，保存在仓库根目录的 `.tmp/`。构建时只从本机校验过的缓存暂存模型。已缓存 Gradle 依赖时可加 `-Offline`。

```powershell
./mobile/prepare-local-voice.ps1
python -B mobile/prepare-local-tts.py
python -B mobile/prepare-local-clone.py
python -B mobile/prepare-local-chat.py
./mobile/build-debug.ps1 -BundledPreview -OfflineModels -LocalChat
```

完整预览输出到 `mobile/artifacts/xijie-local-arm64.apk`。仅需语音时可跳过聊天准备并省略 `-LocalChat`。如需分包，请先生成含聊天模型的完整预览，再用相同的调试签名生成轻量主包及四个可选包。脚本检查资源摘要、签名与主包大小，不会自动安装。

```powershell
./mobile/build-debug.ps1 -BundledPreview -OfflineModels -LocalChat -SplitModels
python -B mobile/verify-apk.py --bundled-preview --split-models
```

分包保存在 `mobile/artifacts/split-models/`。只在获授权且没有其他同包名应用的测试设备上运行 `./mobile/install-model-packs.ps1 -Serial $env:ANDROID_SERIAL -Packs voice,tts,clone,chat`。可按需选择，`clone` 自动带上 `voice` 与 `tts`，默认保留已装的可选包。安装后可在「我」的偏好设置核对可用功能。主站内测及发行构建不包含这些插件、权重或运行库。

## USB 体验边界

从仓库根目录运行 `pnpm dev --host 127.0.0.1 --port 5174`，手机获准 USB 调试连接后，由操作者执行 `adb reverse tcp:5174 tcp:5174`，再安装并启动本包。相对 `/api/gifts`、`/api/invites` 请求仍到同一个 Vite 服务。

USB 调试包与主站内测共用包名。已有 V1 的设备请保留主站安装，使用另一台联调设备或模拟器运行 USB 调试包。设备 WebView 本地资料与电脑浏览器分开。连接不可用时显示等待连接页面。

HTTP 例外只在 debug XML 中允许 `127.0.0.1`，没有全局明文放行。debug config 才包含开发 URL 和 WebView debugging；main config 没有开发地址且关闭调试；release variant 默认关闭，只有以下独立脚本提供完整正式输入才可构建。

安装包核验与真机验收分开：键盘、安全区、系统返回和业务路径仍须在实际设备检查。

原生资料导出有一项旧网页组件兼容限制：在独立 Android8.0/API26 镜像自带的 Chrome69 上，浏览器可以携带 `SameSite=Lax` 会话 cookie，但原生 `CookieManager.getCookie()` 返回空。原生导出现在仅在 cookie 为空、API26+ 能确认实际宿主是 Chromium 标准提供程序且主版本低于74时，返回 `EXPORT_WEBVIEW_OUTDATED`，提示到应用商店更新 Android System WebView 或 Chrome、重新打开应用后重试；不再把这一已知情况当作登录失效。API24/25、无法读取版本或厂商自有版本号不据此推测拦截。74仅是这项已知原生导出问题的判断边界，不是整个应用的最低 WebView 版本声明。HttpOnly、SameSite、固定第一方源、账号归属及会话校验保持原有规则；不能通过去除安全属性兼容旧组件。受控端点与系统 SAF 的真实保存、文件回读、取消和写后校验失败证据见 [API26验证说明](../.tmp/phone-ux-followup-20261116/legacy-export/README.md)，其中省略 SameSite 的诊断路径不能代替现行会话策略下的业务验收。

麦克风的安装包检查同时要求 `RECORD_AUDIO` 和 `MODIFY_AUDIO_SETTINGS`：当前 Capacitor 的音频捕获权限请求包含这两项，后者是 Android normal 权限，无需另一个运行时确认框。缺少后者可能在用户已允许录音后仍被 WebView 拒绝，人物原声录制和 AI 通话的 `getUserMedia` 都受影响。2026-11-16 已在 Pixel 8／Android 16 定位该缺失并补充主 Manifest；严格检查器已对修复前 debug／unsigned release 实物明确拒验，修复后的最新构建见文末。设备录音仍须独立复验，不能沿用旧哈希或旧 PASS 记录。

原“拍摄”通过系统相机意图取回文件，不直接使用相机设备。主 Manifest 仅为 `android.media.action.IMAGE_CAPTURE` 增加 `<queries><intent>`，不增加 `CAMERA` 或 `QUERY_ALL_PACKAGES`。这是针对 Android 11+ 包可见性查询限制的最小声明，参见 [Android 官方包可见性说明](https://developer.android.com/training/package-visibility/use-cases)。Pixel 8／Android 16 修复前曾在系统可解析相机时仍退回照片选择器；此前补验已实际完成系统拍照、确认、上传和冷启动后的照片字节回读，范围见 [完整实拍证明](../.tmp/phone-ux-followup-20261116/photo-full-path-proof.json)。这项既有正常路径验收不代替下述进程中断恢复验收。

Android 原私聊的“拍摄”现接入 `ChatCapturePlugin`：启动前保存当前账号、会话、收件人物与本次拍摄身份，相机完成后仅在私有缓存生成一次固定 JPEG。正常返回仍立即发送；进程重建后先显示“继续发给原 TA／丢弃本机照片”，不自动发送。照片最多在本机保留一小时，恢复区显示截止时间。继续时重新核验身份与原聊天权限，沿用原媒体、消息和续传标识；发送结果未知时保留进度。确认发送成功、用户明确丢弃／停止、照片到期，或核实原身份／权限已失效时，按对应范围清理原图；清理失败不会显示成功，丢弃不会撤回可能已发送的照片。暂时无法核验登录状态不当作退出。图库、浏览器和非 Android 的原流程保留。

此恢复实现已完成独立 API34 AVD 的受控原生相机中断／重建、重复读取字节一致、保存进度、清理及权限隔离测试，也完成前端故障反例和独立源码复查。[原生受控证据](../.tmp/phone-ux-followup-20261116/chat-capture-native/final-device-cases.json) · [字节回读](../.tmp/phone-ux-followup-20261116/chat-capture-native/readback-proof.json) · [前端拍摄冻结与测试](../.tmp/chat-capture-recovery-20261116/frontend-freeze-evidence.json) · [独立审查](../.tmp/chat-capture-recovery-20261116/frontend-independent-review.json)。独立 API34 AVD 运行新调试宿主与真实本地服务，由全新合成账号走原页面：正常拍摄立即发送；相机前台真实终止宿主后恢复原操作，不自动发送；明确丢弃后消息数不变，待发记录与管理文件清零。最终首次“继续”已在新聊天初始化后成功处理；真实 202 受理回包被截断时保留原图与完整进度，再次终止进程并冷启动后，明确继续沿用原消息键、正文、媒体与生成任务。最终三条照片、三个媒体，重试零新媒体分配，已确认发送后的待发记录和管理文件清零；原界面实际加载 2788／2954／2858 字节图片。[完整 App 原页面证明](../.tmp/phone-native-capture-20261116/complete-app-capture-proof.json) · [丢弃结果](../.tmp/phone-native-capture-20261116/discard-full-app-proof.json)。随后另留一张尚未发送的 ready 原图，从原账号页面注销；原生待发与管理文件由应用自动清空，原会话返回 401，七域 121 张私有表、三个照片对象及相关队列／授权均通过删除回读。原生图片在测试工具清理前已为空，没有手工删除图片来代替产品清理。[最终账号核查](../.tmp/phone-native-capture-20261116/lifecycle-erase-proof.json) · [设备清理范围](../.tmp/phone-native-capture-20261116/device-cleanup-proof.json)。以上是 AVD 各自范围的证据；后续物理手机快速补验见下段。真实模型与支付仍关闭。

这次真实 API34／WebView113 原页面整合还复现了另一项兼容问题：运行时已有 `AbortController` 和 `AbortSignal.timeout`，但缺少 `AbortSignal.any`，使声明在请求前就显示读取失败，而独立 GET 会话、授权和政策均为 200。现在仅在缺失时，于前端入口最先安装组合取消兼容方法，保留原生方法、超时和请求取消规则。补丁后实际页面的 `any` 为 function，声明能读完，一次点击综合同意后可继续原预览与人物创建。[原反例](../.tmp/phone-native-capture-20261116/webview-113-before-private.json) · [恢复后声明](../.tmp/phone-native-capture-20261116/01-statement-on-webview113.png) · [一次同意后续接](../.tmp/phone-native-capture-20261116/02-after-one-agreement.png) · [补丁检查](../.tmp/chat-capture-recovery-20261116/abort-signal-verification.json) · [独立源码复查](../.tmp/chat-capture-recovery-20261116/abort-signal-independent-review.json)。本批早期授权回读发生在处理进行中，只看到 10 项，不能用它宣称 18 项终态全部齐备；完整用途语义沿用此前单次同意验收及本次综合流程完成后才续接的规则。这项兼容只覆盖现有组合取消调用，不代表全部旧 WebView 功能均已支持。

原页面还暴露首次“继续”可能在原会话未绑定前就消费恢复请求，随后开发模式的挂载清理使旧请求被隔离，表现为进入聊天却未发送。最终只在恢复效果中增加等待原会话绑定的条件与依赖，不改正常拍摄或服务权限。真实 ReactDOM StrictMode 与实际 hook／Talk 反例已由零图片读取／发送变为读取一次并保存一条原照片，独立源码复查通过。[最终本地检查](../.tmp/chat-capture-recovery-20261116/strict-replay-freeze-evidence.json) · [独立复查](../.tmp/chat-capture-recovery-20261116/strict-continuation-independent-review.json)。该隔离浏览器文档的 Vite HMR 传输错误单列保留，组件错误与业务网络漏出均为零，不记作整个测试页面没有错误；新宿主原页面结果仍由当前整合记录单独证明。

本批独立 AVD 已关闭，仅移除它自有的 5184／9225 调试映射，最终 ADB 设备列表为空；没有操作用户物理手机或其他模拟器。[收尾记录](../.tmp/phone-native-capture-20261116/device-teardown-proof.json)

2026-11-17 用户重新连接 Pixel 8／Android 16 后，已覆盖更新同一新调试包，并用全新合成账号完成核心新增路径的快速实测：原 UI 一次综合同意后 18 项用途均有效并创建人物；正常系统拍照立即保存一条照片；相机在前台时真实终止宿主，新 PID 恢复同一操作，首次继续遇真实 202 受理回包截断后仍保留原图与进度。返回桌面再次终止宿主并冷启动后，进度逐字段一致，明确重试使用同一操作、消息键、逐字节相同正文、媒体及任务，只有一次重放、零新媒体分配，最终两条照片／两个媒体。原界面实际加载 34776／36284 字节图片，确认发送后待发记录与管理文件为空。[物理手机完整路径](../.tmp/phone-native-quick-20261117/complete-app-capture-proof.json) · [完成后的同意回读](../.tmp/phone-native-quick-20261117/completed-agreement-private.json)。该账号已从原 UI 注销，七域 121 张私有表、两个照片对象、身份／会话／队列及导出授权均清理，手机回到正常登录页；只移除本轮一个精确测试 XML 和本机私有 OTP，手机与调试服务保持连接。[账号清理](../.tmp/phone-native-quick-20261117/lifecycle-erase-proof.json) · [手机收尾](../.tmp/phone-native-quick-20261117/device-cleanup-proof.json)。本次快速实测没有重测“丢弃”或“带未发原图注销”，这两条仍只引用前述 AVD 证据；真实看图 AI 和支付没有开启。

## Google Play 主站发行

全球正式包使用 `app.elysium.xijie` 与 `https://app.reunion.chat`，沿用同一个 Play 应用的测试轨道和正式轨道。默认构建不包含 Billing，WebView 标记为 `ElynearMarket/global ElynearRelease/free-v1`。显式传 `-Play` 时包含 Billing，标记为 `ElynearMarket/global ElynearRelease/play-v1`。仅带 `ElynearMarket/global` 的旧内测包使用单独的登录回跳。标记只用于界面和登录路径选择，不能授予服务权限。推送配置独立于 Billing，仅当提供与正式包名匹配的 `XIJIE_FIREBASE_CONFIG` 时打包 FCM。

全球发行和内测共用 `android/internal-version.json` 中的 Google Web Client ID。正式版本号从命令行单独传入。Gradle 和验包器分别检查 Web ID、分发标记、包名和授权桥。正式 Android OAuth 客户端需要 Play 应用签名证书 SHA-1，域名关联需要它的 SHA-256。还要核对主站返回的 Google `nativeSdkEnabled`，从 Play 安装实测账号选择和回跳。

2026 年 12 月 16 日，Pixel 8 上的 Play 版已通过系统选择器完成 Google 登录，正式回跳地址解析到 `app.elysium.xijie`。旧内测包与 Google 试验包均已停用，保留原数据。该机正式包已验证自愿订阅、解绑和重新开启，回收后台进程后收到一次无正文诊断通知。实际未读聊天触发和点击定位仍需单独验收。后续在该机测试优先通过同一 Play 轨道更新。详见[商店安装验收记录](../docs/play-v1-review.md)。

**当前归档为 1.0.6（20261230）。** 仅签署并上传 AAB，配套的未签名 APK 用于离线核对。发布及真机状态见[单人内测记录](../docs/elynear-1.0.6.md)。按[当前复核步骤](../docs/play-handoff.md)使用 `--play-baseline` 核对原始包、基包和分包、网页、签章及回跳。没有独立 Play 通用 APK 时，`--play-device-only` 会报告 `PARTIAL`、`DEVICE_ONLY` 并退出 3，保留独立 DEX 比对待办。仅元数据匹配、部分证据和完整交付核验须分开记录。

以下命令仅用于今后有客户端变更的新候选。先核对控制台与已交接的构建号。Mac 上从仓库根目录执行 `./mobile/mac-play run pwsh -NoProfile`，在该 PowerShell 会话中使用正式包专用 Firebase 配置。构建依赖已缓存时可加 `-Offline`。

```powershell
$release = @{ VersionCode = [int](Read-Host '未使用的新构建号'); VersionName = (Read-Host '新版本名'); Jdk = $env:JAVA_HOME }
if ($release.VersionCode -le 20261230) { throw '请使用高于已发布版本且未被 Play 占用的新构建号。' }
$priorFirebase = $env:XIJIE_FIREBASE_CONFIG
try {
    $firebase = Join-Path $HOME 'Library/Application Support/Elynear/Android/Play/google-services.json'
    $env:XIJIE_FIREBASE_CONFIG = (Resolve-Path -LiteralPath $firebase -ErrorAction Stop).Path
    ./mobile/build-release.ps1 @release -Origin https://app.reunion.chat -Play -Unsigned
} finally {
    $env:XIJIE_FIREBASE_CONFIG = $priorFirebase
}
```

构建后保留同批未签名 APK、AAB 和暂存网页，逐一核对版本、摘要、主站、Google 登录、FCM 和计费能力。缺少正式 Firebase 配置的结构检查包不能发行。签名在构建进程之外进行。Mac 专用上传密钥、受钥匙串保护的口令、签名产物与本机签名程序均保留在仓库外。签发程序限定每次审核的版本与原始摘要，后续版本继续使用同一把密钥。仅签署 AAB 时，用对应版本的 `mac-play verify --signed` 核验原始条目和上传证书。只有 APK 与 AAB 都已签署时，才用 `verify-release.py --signed --upload-cert-sha256` 同时核对这两份签名。

`play-upload.ps1` 是历史 Windows 流程，其原口令受该用户 DPAPI 保护。密钥重置后不要用旧脚本重新初始化或给新版签名。上传证书不用于 OAuth 或域名关联。安装与升级均须经 Google Play 核验。

### 其他本地构建验证

发行签名构建与 Play 部署共用公开域名检查。执行 `verify-release.py` 时追加 `--web-root <准备发布的前端目录>`，与包内入口和静态资源逐一比对。报告的 `webIndexSha256` 可与已部署站点的未压缩入口文件对照。联调用的未签名包只能用于本地检查。

`build-release.ps1` 先以真实 service 模式构建仓库 React 前端并打包到 APK/AAB，随后使用正式包名 `app.elysium.xijie`、海外名称 `Elynear`、中文名称 `西界`，关闭 debuggable、WebView 调试及混合内容。应用从安装包加载启动页和内置静态资源，使用指定的第一方 HTTPS 来源。所有相对 `/v1/...` 请求仍同源，并沿用现有 HttpOnly 会话 Cookie 和服务验证。它不需要 USB reverse。断网时从包内打开登录页或可用的只读首页，不创建演示账号或成功结果。登录、完整对话及写操作依赖正式服务。

构建脚本不安装到设备、不上传商店、不创建 keystore。从 `mobile/` 目录运行下列命令可验证未签名的发行产物。这里使用独立的示例构建号和不可连接的 `.invalid` 域名，不占用内测版本序列。

```powershell
./build-release.ps1 -Origin https://release-validation.xijie.invalid -VersionCode 10001 -VersionName 1.0.0-local-unsigned -Jdk "$env:JAVA_HOME" -Unsigned
python verify-release.py artifacts/xijie-10001-unsigned.apk --aab artifacts/xijie-10001-unsigned.aab --origin https://release-validation.xijie.invalid --version-code 10001 --version-name 1.0.0-local-unsigned
```

另有既有独立签名环境可用的 Gradle 路径，需同时配置 `XIJIE_ANDROID_KEYSTORE` 绝对路径、`XIJIE_ANDROID_KEY_ALIAS`、`XIJIE_ANDROID_STORE_PASSWORD`、`XIJIE_ANDROID_KEY_PASSWORD`，去掉 `-Unsigned` 后构建。可用 `XIJIE_ANDROID_UPLOAD_CERT_SHA256` 指定预期证书。当前主站上传密钥只使用上面的隔离签名流程。keystore、口令、APK/AAB 和日志均不提交到 Git。

`verify-release.py` 会从实际产物读取版本、SDK、权限、调试标记和登录回跳域名，并检查 APK 的启动图标、网络策略及断网重试链接。传入 `--aab` 后会一并比较两份产物的版本信息、前端文件清单和内容哈希。传入 `--signed` 后还会校验 APK 签名，并使用 JDK 21 检查所提供 AAB 的每个内容条目及其与同次构建 APK 的签名证书是否相同。签名构建不能使用 `.invalid` 验证域名。

仅全球版支持 Billing。给上述构建命令增加 `-Play`，验收时增加 `--play`。构建和验包都会拒绝大陆版搭配 Billing。例如上述未签名示例的计费版产物为 `artifacts/xijie-10001-play-unsigned.apk` 和 `artifacts/xijie-10001-play-unsigned.aab`，报告为 `artifacts/release-play-verification.json`。免费版仍使用 `artifacts/release-verification.json`。验包器会检查计费版的本地网页是否包含两个正式版标记。向测试轨道分发前，还要确认主站网页及身份服务能识别两者，分别验证成年确认、Google 原生登录、正式回跳和自愿订阅推送，并检查旧免费版仍隐藏购买入口。静态检查不代表商品可售或支付成功。

Play 变体的「资产与记录 → 购买邮资」通过原生 BillingClient 拉起购买。仅当服务端目录允许购买、当前商店仅有一个受支持的购买选项、商品与意图的 SGD 金额和实时商店价格全部相符时才可下单。iOS 使用独立的 StoreKit 交易流程。未开放购买的版本保留订单查询，不能打开网页收银台。客户端只传递商店凭证，后台负责验单、发放和消费确认。购买中断后，登录原账号并切回前台会自动检查未完成的交易，也可以在购买页手动查询。

从仓库根目录运行 `python -B frontend/test/visual/verify_play_checkout.py`，可用本地隔离响应验证购买界面、关闭页面恢复、订单和退款申请。真实验收须从 Google Play 测试轨道安装签名版，使用许可测试账号，核对取消、待支付转成功、杀进程恢复、到账后再购、切换账号与退款。具体服务开关和验收要求见[发布计划](../docs/google-play-individual-rollout.md)。

实际签名归属、域名关联、服务部署、短信与第三方授权、支付、通知、拍摄、返回和升级保留资料仍需正式凭据与真机验收。安装后 WebView 打开指定的服务源，离线页上的“重新连接”会返回该 HTTPS 源。检查本地前端文件无法证明远端已经部署同一版本。


原生第三方登录使用手工注册的 `NativeAuthPlugin`，不依赖浏览器与 WebView 共享 cookie，也不放行 Apple/Logto 在主 WebView 导航。私有 verifier 以 AndroidKeyStore AES-GCM 加密后存入 app-private SharedPrefs；仅固定第一方 `/v1/auth/native-launch/:id` 可以启动系统浏览器，仅构建时源域的 `/native-auth/complete` AppLink 能提交对应 pending ticket。App 被杀后重启可读取私有 pending 并按相同幂等键恢复兑换，普通网页不读取此私有存储。会话 cookie 只由后端在原 WebView 的兑换响应设置，URL 不包含会话或 OAuth token。

启用需要服务端 `OIDC_NATIVE_HANDOFF_ENABLED=true`、实际第三方 connector 和正式签名域关联。`deploy/production/assetlinks.json.example` 的指纹必须来自最终安装包的签名证书，发布到实际 HTTPS 域名的 `/.well-known/assetlinks.json`；空列表不建立关联。构建与 aapt 检查已验证桥类、Keystore调用及 AppLink 声明，但 Keystore 实机行为、域验证与真实认证仍需真机，不把 Edge 的 synthetic nativePromise 恢复测试当作 Android 实测。


## 历史记录 · USB 调试及未签名发行产物（2026-11-17）

以下版本、哈希和验收记录仅对应当时的构建，V1 内测需单独核验。当时在物理 Pixel 8／Android 16 用 `install -r` 保留数据更新下表 debug 包，手机实物 SHA 完全匹配。短信／密码／找回入口、显示密码、键盘滚动和系统返回已做提交前实际点击检查，第三方未配置状态正确。此轮未发送短信、登录或更改账号。[部署与界面证据](../.tmp/login-phone-preview-20261117/phone-ui-proof.json)。

以下记录取代此前同路径产物的哈希。本次密码登录、设置／找回、Google、同主体再认证、微信官方SDK和取消操作修复冻结后，既定版本 `1`／`0.1.0-local-unsigned`、验证源 `https://release-validation.xijie.invalid` 实际完成 Vite service production build（4750 模块）与离线 Gradle `assembleRelease/bundleRelease`（BUILD SUCCESSFUL; 125 actionable tasks, 10 executed, 115 up-to-date）。发行产物保持 unsigned。

| 产物 | 字节数 | SHA-256 |
| --- | ---: | --- |
| [USB debug APK](artifacts/xijie-figma-usb-debug.apk) | 4,299,392 | `33c179fa93c2d57a84f9a4c88dfcb7c54a82fe855e45075dc49c3860110c7e5b` |
| [unsigned release APK](artifacts/xijie-1-unsigned.apk) | 11,928,954 | `f9c31c835d318f24f7936b603db17e9568d99fb228a98a3b2ca19ed0e767cf10` |
| [unsigned release AAB](artifacts/xijie-1-unsigned.aab) | 11,762,766 | `6e1a521787afebb886990aa106dd3c46777154e697f4e4eb630df25ab78eb932` |

本节采用主代理刚构建并通过 [debug 实物报告](artifacts/verification.json) 的新 debug APK 作为基线，源为 `http://127.0.0.1:5184`；release 构建前后其字节数、SHA-256 及报告均未变。本轮已重建并核验 debug 壳，最终两次 release 构建保持该壳和报告不变；没有安装设备，debug 页面由当前 Vite 服务提供。

release 双包各 72 个 public 文件逐个 SHA-256 与最新 staging 一致，各 26 个 JS 实际包含“从文件添加记忆”“添加到记忆”“领取赠礼券”“去挑礼物”“重选原照片”“停止重试这张照片”及语音识别服务断网提示，并保留综合声明、授权 bundle 与首次 Seek 继续回调。DEX 均包含原导出／拍摄桥、NativeAuth 的 Google 能力方法及微信官方 SDK 和正确 applicationId 的回调；JS 含 password-attempts／password-challenges、wechat_sdk 和同主体再认证接线。文案与字节存在是实际打包证据，不能单独证明设备上的保存或恢复操作成功；已知过旧的 WebView 返回兼容提示，也不能当作旧设备导出通过。

release 双包 [实物报告](artifacts/release-verification.json) PASS：正式包名、非 debuggable、固定 HTTPS 源、关闭 WebView 调试／混合内容、service 前端、voice WebAudio、shared-goal review、NativeAuth／AndroidKeyStore 与 AppLink 声明。APK 查询树及 AAB 均有 `RECORD_AUDIO`、`MODIFY_AUDIO_SETTINGS` 和限定的 `IMAGE_CAPTURE` 可见性声明，没有直接 `CAMERA` 或 `QUERY_ALL_PACKAGES`。可从仓库根目录重复执行：

```powershell
python mobile/verify-release.py mobile/artifacts/xijie-1-unsigned.apk --aab mobile/artifacts/xijie-1-unsigned.aab --origin https://release-validation.xijie.invalid
```

实际签名工具结果保存在 [unsigned-signature-check.json](artifacts/unsigned-signature-check.json)：`apksigner verify` 返回 1／`DOES NOT VERIFY`；`jarsigner -verify` 返回 `jar is unsigned`。这证明产物未签名，不是发行签名验证成功。构建输入、产物字节／SHA、JS／DEX 断言及 264 个冻结输入（含全部 203 个前端源码文件）和新 debug 基线未变的核对见 [final-build-evidence.json](artifacts/final-build-evidence.json)，Vite／Gradle 原始日志在 `artifacts/build-release-web.log`、`artifacts/build-release.log`。

全部 45 个前端测试文件实际执行 **410/410**，失败／取消／跳过均为 0，测试文件在运行期间未变。覆盖本轮密码登录／设置／找回、同主体再认证、原生能力判断、未知结果与取消请求、切号迟到隔离，并保留原授权、拍摄、下载、记忆与赠礼等回归。根 TypeScript `--noEmit -p tsconfig.json` 返回 0、无诊断。[实际命令、计数与日志哈希](../.tmp/phone-final-artifacts/frontend-validation.json) · [前端测试日志](../.tmp/phone-final-artifacts/frontend-tests.log) · [TypeScript 日志](../.tmp/phone-final-artifacts/frontend-ts.log)

本节仅记录当时的构建、自动化测试与静态实物检查。USB debug 真机路径见[历史交付记录](../docs/backend-local-completion.md)。当时的 release 使用不可达的 `.invalid` 源且无发行签名。实际 HTTPS 服务、AppLink 域关联、正式包安装／更新、Keystore 实机行为、系统音频路由、真实身份和支付仍需独立验收。
