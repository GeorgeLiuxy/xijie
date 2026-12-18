# Elynear · 免费首发核对单

**12 月 18 日更新**　主站已更新并发布第 9 版隐私声明。移交签名包、继续 Google Play 验证和复查线上状态请从 [1.0.2 交接说明](play-handoff.md) 开始。下方按复核日期保留历史结果。

## 12 月 17 日体验复核与免费候选 1.0.2

当前主包为 `app.elysium.xijie`，构建号 `20261218`。继续使用原上传证书。签名 AAB 的 SHA-256 为 `5bf1c8bd086bdaf7e550fe9b9a527d3ce71454be011f9968caf771afe48b7a68`。已在本地生成，未上传。Play 内部测试上次回读为 1.0.0，后台双语草稿仍是上一稿。本节以下的 1.0.1 记录留作历史对照。

### 从用户的一次使用开始

| 场景 | 本轮处理和验证 | 仍需确认 |
|---|---|---|
| 第一次打开 | 当前账号不能选择 AI 回复时，在保存前说明这一步能做什么。用户仍可先逛逛。模拟服务测试覆盖拒绝、跳过、重进和网络失败 | 从 Play 装包后，用可重复登入的独立审核账号走到首条实际 AI 回复 |
| 聊到一半 | 已发言就停止展示开场短句。测试覆盖自然留白、打断、断线、历史消息、大字与减少动态效果 | 用匹配主站的模型评估更正、拒绝追问、跨天接话和不同人物的分寸 |
| 离开再回来 | 已查看或手动换过的重要日子当天不再自动置顶。当天关闭不会改变以后偏好。照片每次展示仍单独核验权限，相同授权范围内并发只下载一次 | Pixel 8 在账号切换、冷启动、弱网重连和未读通知点开后核对原会话 |
| 写完信 | 延迟回执下关闭重开，同一封信只提交一次。新信遇到服务暂停默认仅保存，旧草稿保留选择。举报受理后可单独隐藏 AI 回信，用户原信保留 | 在授权发布下验证真实回信与预约。预约指下一次当地 08:00 开始处理，不承诺准确送达时刻 |
| 小屏、大字号 | 中英文 320 × 568 测试检查标题、短提议和完整发送按钮。长姓名用省略号，完整姓名留在正文与资料页 | 真机输入法展开和多种系统字体 |

### 启动和进入聊天

现在登录检查和页面代码可以同时加载。回访用户通过账号校验后，同时读取联系人和摘要，联系人确认前不展示新摘要。点进已有单聊才读取最近 50 条，核对会话和人物后才显示。验证期间可先打字，历史到达不会覆盖这份输入或把它发出去。入口文件下载失败时提供中英文手动重试。

以下为同一台电脑上优化前后的本地服务构建，使用 Chromium、390 × 844 视口和虚构账号。每组交替运行 5 轮，各取中位数。每个站内请求加固定延迟，包括静态文件。未模拟带宽、Android 硬件、系统输入法和模型耗时。

| 用户看到的变化 | 120 毫秒延迟，优化前 → 本次 | 250 毫秒延迟且省流量，优化前 → 本次 |
|---|---|---|
| 登录按钮可用 | 784 → 652 毫秒 | 1211 → 924 毫秒 |
| 首页写入第一条会话预览 | 1183 → 794 毫秒 | 1989 → 1408 毫秒 |
| 点进聊天到输入框出现 | 90 → 47 毫秒 | 314 → 313 毫秒 |
| 点进聊天到首条历史出现 | 257 → 213 毫秒 | 612 → 340 毫秒 |
| 返回后再次点进同一聊天到历史出现 | 47 → 47 毫秒 | 47 → 47 毫秒 |

省流量网页仍等用户点击后才取聊天页面代码，输入框耗时几乎不变。Android 安装包可在空闲时从本地预读代码。两次进入同一会话只发生一次会话绑定和一次历史首页请求。另以 24 位联系人、220 毫秒接口延迟连续切换 5 轮，打开聊天界面中位数 47 毫秒，返回 72 毫秒，首页和「我」之间切换各 47 毫秒，首页未拉取人物记忆。

在仓库根目录用下列命令复测。双版本对照可在第一个目录前加上基线构建目录。

```powershell
python -B -X utf8 frontend/test/visual/verify_entry_latency.py mobile/.tmp/release-web --rounds 5 --delay 120
python -B -X utf8 frontend/test/visual/verify_entry_latency.py mobile/.tmp/release-web --rounds 5 --delay 250 --slow
python -B -X utf8 frontend/test/visual/verify_entry_latency.py mobile/.tmp/release-web --isolation
python -B -X utf8 frontend/test/visual/verify_entry_recovery.py mobile/.tmp/release-web
python -B -X utf8 frontend/test/visual/verify_mobile_latency.py mobile/.tmp/release-web --rounds 5 --latency 220
```

### 本地证据

- 896 项前端测试、20 项移动端检查、25 项发布检查通过。浏览器复验覆盖登录、注销、Google 账号、游客移交、邀请、回复节奏、寻找与聊天恢复、通知、举报、日期、书签和 Play 入口。另用 6 种脚本加载失败场景验证中英文手动重试，检查切换账号、联系人被拒、授权撤回、隐藏举报内容和历史先于会话确认到达时的输入保留。使用虚构资料，不包含任何真实对话。
- PostgreSQL 隔离回归覆盖身份、账号注销与导出、推送、人物、书信举报和模型用途。仅验证模型请求与合成响应。Google Play 支付后端 45 项及网页到本地钱包的订单和退款联调通过。测试使用模拟 Google 回执。此免费包关闭购买。
- APK 与 AAB 均通过原上传证书验签，包内网页和 4 份原生库逐一匹配。原生 Google 和自愿消息通知已配置，付费关闭。两包各扫描 3 个 DEX，未发现已列出的广告 ID 客户端或权限标记。Gradle 完成构建，lint 在分析 Google ID 1.2.1 时仍报告 Kotlin 元数据 2.4 与分析器 2.2 不匹配。保留该诊断，后续升级构建工具时复查。
- bundletool 1.18.1 校验 AAB 通过，配置为 `PAGE_ALIGNMENT_16K`。按 API 36、420 dpi 分别为中文 ARM64 和英文 x86_64 生成两组未签名的拆分样本。两组均为 4 个 APK，每组 120 份资源和配置与 AAB 对应内容一致，原生库字节、ZIP 偏移和 64 位 ELF 加载段符合 [Android 的 16 KB 检查方法](https://developer.android.com/guide/practices/page-sizes)。拆分样本只用于检查结构。
- Android 16 的 4 KB 模拟器从本地 1.0.0 签名包升级通过，安装后核对 APK 摘要。另一台全新模拟器切断网络后安装和冷启动，显示游客与隐私入口，重连后自动出现 Google 登录。两次均无应用崩溃和自动通知授权。域名关联返回 `none`，主站登记的是三张 Play 分发证书。Google 登录、域名关联与通知仍须在商店安装的本版验收。
- Android 16 的 16 KB 模拟器使用 Google APIs x86_64 第 7 版镜像，`getconf PAGE_SIZE` 返回 `16384`。第一次运行因主机中断导致 ADB 超时，换全新隔离环境复测通过。断网安装后核对已装 APK 摘要，游客和隐私入口可见，联网后自动恢复 Google 登录入口。未见崩溃、应用错误或通知弹窗。Activity 冷启动 5.277 秒。打包报告的 `native16KbDeviceTest` 只反映打包时未运行设备测试，模拟器结果另存。没有在 16 KB ARM64 实机执行。
- 4 KB 模拟器升级后的 Activity 冷启动为 2.438 秒，断网首次打开为 2.528 秒。前一项在命令返回 5.6 秒后尚未读到完整登录入口，9.8 秒时读到。无障碍树采样受模拟器负载影响。Pixel 8 上仍需分别测量冷启动、热启动和离线回读至可操作的时间。
- Android 主页面和自带资源来自安装包。核对了 [WebView 路由](../mobile/vendor/capacitor-android/capacitor/src/main/java/com/getcapacitor/BundledWebAssets.java) 和 APK 内 107 份静态文件。主站继续提供账号、消息、法律页面及发布后的场景等在线数据。主站网页和安装包要分别更新。

### 12 月 17 日拟定的上线顺序（前两项中的服务部署和隐私更新已于次日完成）

1. 先复核现网披露和审核账号。公开检查免费 7/8，连同未来计费 8/11。第 8 版缺少 Google 登录和 FCM 披露。第 9 版继续留作候选，未改用户同意范围或照片人工审核。计费版的身份服务和线上网页仍未识别标记。
2. 获准后按服务依赖备份，先应用 People 013 再切换 People。更新匹配的 Identity、Conversations、受管 worker 和网页。回信及独立生活按[独立用途说明](../deploy/production/managed-companions.md)核对，语音按[语音审批说明](../deploy/production/managed-voice.md)核对。保留已受限回信的过滤规则。视频只有开通提醒，现有语音授权不允许摄像头传输。
3. 手动传递自定义日子和书签默认关闭，本次免费包未展示。只有在完成用途披露后才同时开启服务的 `PEOPLE_KEEPSAKE_SYNC_ENABLED` 和网页构建的 `VITE_XIJIE_KEEPSAKE_SYNC_ENABLED`。授权用户手动保存的副本仅含自定义日子的名称、月日、关联编号和书签编号。导入保留本机改动。删除副本保留本机数据。撤回故事存储后仍可清除副本。删除人物和注销账号已纳入清理。
4. 使用[更新的商店预览](play-listing/index.html)核对第 4 张截图和两种语言的介绍。首发仅承诺写信和保存，明确虚构资料、合成图片和人工审核。原控制台草稿未变。检查 Sign in details、分级、目标受众、数据安全、交易者身份及适用条款，按实际发行区域完成设置。
5. 独立测试者持续加入满足[封测要求](https://support.google.com/googleplay/android-developer/answer/14151465?hl=zh-Hans)后才能申请生产权限。付费留待商家就绪后，以[许可测试账号](https://developer.android.com/google/play/billing/test)在同一应用逐项验收待付款、购买、重装恢复、单次到账、消费、取消和退款。

## 历史版本

2026-12-16 · 新加坡 · 英文与简体中文 · Android 1.0.0（20261216） · app.elysium.xijie

下文保留 1.0.0 内部测试记录。[免费封测候选与剩余项目](#免费封测候选-101)已转入 1.0.1。应用连接 https://app.reunion.chat ，首页和随包网页随应用更新，接口与公开政策取自主站。审核前要在 Play 安装的版本上重新核实所列入口。当前线上授权仍要求使用虚构人物和合成资料。下述个人资料用途尚未对外发布。

## 免费封测候选 1.0.1

2026-12-16 复核。沿用正式包名和上传证书。Play 内部测试仍为 1.0.0（20261216），本地免费候选为 1.0.1（20261217），未上传。封测尚未开始。按现有首发方案准备新加坡成年用户测试，地区以 Play 最终设置为准。

| 检查项 | 可复核结果 |
|---|---|
| 免费候选 | `mobile/artifacts/xijie-20261217-signed.aab` 的 SHA-256 为 `54a58e0b4fe0e5bb16518b5f19feb4975926b91d63151f977db307abd390292d`。包名、版本、上传签名及网页文件比对通过，已包含 Google 原生登录和自愿订阅的 FCM，无 Billing。详情见同目录 `release-verification-20261217.json` |
| 本地升级 | 全新 Android 16 模拟器，4 KB 内存页，依次安装两份上传签名 APK。升级前后冷启动均可见账号、游客、Google、条款和隐私。未登录，未发生应用崩溃。还需验证 Play 分发升级和已有账号数据 |
| 交互和服务 | 前端 857 项测试和 11 组模拟界面场景通过，涉及成人确认、登录、授权、举报、注销、对话节奏、恢复、推送和购买开关。未使用真实审核员账号 |
| 主站 | 免费封测匿名检查通过 7/8。两种语言的当前隐私页与第 8 版一致，仍缺 Google 登录和 FCM 披露。[第 9 版候选](../deploy/production/play-v1/privacy-synthetic.md)保留四项合成资料限制和照片人工审核，未部署。与后文的个人资料候选互斥 |
| 计费准备 | 两个配置在同一工程构建。仅免费版签名。45 项支付服务测试及 1 项网页到本地数据库的联调通过，模拟 Android 和 Google。待付款不入账，重启后恢复、重复校验、单次到账与消费、退款回收均已覆盖 |

### 控制台与审核

发布联系邮箱前，仪表板标记 5/12 完成，包括英文隐私网址、无广告、非政府应用、无金融功能和无健康功能。金融问卷的奖励项归类在购买协议下，本次免费封测不提供购买或购买积分活动。历史赠礼券只用于应用内虚拟赠礼。若改变获取规则，需重新核对[金融功能问卷](https://support.google.com/googleplay/android-developer/answer/13849271?hl=en)。

- 发布概览已回读娱乐分类。获准后仅发布了主站已公开的联系邮箱，Play 回执为 `Change published`，与保存的邮箱摘要一致。电话、网站和站外推广选项未变。分类和联系方式在仪表板合并计数。双语商店详情仍是草稿。
- 先完成 `Sign in details` 再填 `Target audience`。游客不能进入所有功能。按[审核登录要求](https://support.google.com/googleplay/android-developer/answer/15748846?hl=en)准备可持续复用、不限地区的独立西界账号，实测[英文指引](play-listing/app-access-en.txt)。不得使用真实用户数据、管理员身份或个人 Google 密码。账号中预置虚构联系人，验收首次及再次登录、授权后两轮聊天、记忆、举报与回信，另用专用账号验收注销。不要把主站匿名注册检查当成审核员登录通过。
- 其余问卷包括分级、数据安全和交易者身份及条款。应用内容页已单独保存不使用广告 ID 的声明，未送审。两个版本的 APK 与 AAB 清单均无 AD_ID，12 份 DEX 中未发现广告 ID 客户端或相关权限标记。更换 SDK 后应再次复核。
- 封测名单仍在招募。使用[双语体验指引](play-closed-test.md)收集真实反馈，记录参与、复现问题、修复及复测，不记录私聊内容。以 Play 后台实际连续加入人数和天数核算[封测要求](https://support.google.com/googleplay/android-developer/answer/14151465?hl=zh-Hans)。

### 封测版本说明草稿

**简体中文**　欢迎参加西界免费封测。用虚构角色聊聊，隔几天再回来，看看故事能否接着说下去。请只使用虚构资料和合成图片。你可以在「我」里调整隐私选择和消息提醒。

**English**　Welcome to the free Elynear closed test. Chat with a fictional character, then come back a few days later and see how the story continues. Please use only fictional details and synthetic images. You can adjust privacy and notifications in Me.

### 可重复的公开预检

从仓库根目录运行。第一条验证免费封测。第二条额外检查未来计费包登录、旧内测包浏览器回跳和主站实际加载的网页模块。两条仅执行公开读取，任一差异会返回非零状态。

```powershell
node --use-system-ca deploy/production/play-v1/check.mjs --closed-test
node --use-system-ca deploy/production/play-v1/check.mjs --closed-test --include-billing
```

计费预检通过 8/11，除隐私披露外，线上身份服务和网页仍未识别计费标记。Android 主入口使用包内网页，更新网页和安装包需分别验证。商家开通后先配单次商品、受限验证权限、测试账号和后端目录。使用新版本号，保留同一包名。按 [Play Billing 测试说明](https://developer.android.com/google/play/billing/test)确认许可测试账号与测试支付方式，逐项核对商店价格、取消、拒付、待付款、进程退出重启、断网重试、重复回调、消费和退款。仅加入封测不能保证购买免费。真实 Play 订单尚未验证。

## 12 月 15 日实测（历史记录，当前状态见下方 12 月 16 日复核）

- 主站于北京时间 13:55 切换到 `5e0c73c` 对应的网页及服务。备份和回滚演练后已应用身份库 051。复核全部 129 个网页文件、9 个身份服务与迁移文件、20 个会话服务文件。身份、会话和文字服务运行正常，登录策略和回跳页面保持不变。
- 主站部署检查通过 25 项，覆盖首页、网页注销入口、核心资源、中英文政策与条款、匿名请求保护及支持入口。商店发布还需单独核实。中英文条款和注销链接通过，Android 原生 Google 登录尚未启用，应用关联地址返回 404。隐私声明沿用第 8 版，四项资料用途维持合成资料范围，与个人资料候选方案存在预期差异。保留照片审核。
- 上传签名的 APK 已在独立 Android 36 模拟器中冷启动并显示登录页，未发现崩溃。Pixel 8 仍使用原内测包，未增装另一个图标。设备上的 Play 发行签名、账号登录和真实推送仍待验证。
- 控制台截图确认 Elynear 处于 Draft，内部测试的创建版本步骤已勾选。尚未核实草稿内的文件、版本号及签名绑定。本次未向 Play 上传、提交审核或分发。

## 12 月 16 日控制台复核

Play Console 原有的第一个内部测试草稿为空。上传本次签名 AAB 并保存英文版本说明后，刷新回读确认版本为 `20261216 (1.0.0)`，最低 API 24、目标 API 36。北京时间 09:52 该版本已向指定的一名内部测试者开放，控制台显示 `Available to internal testers`。测试者已接受邀请。未公开发布或提交正式审核。封闭测试尚未开始，内部测试人数不计入封闭测试。

在 Elynear 原 Google Cloud 项目为正式包及三张 Play 分发证书分别登记了 Android OAuth 客户端。证书为 `deployment_cert.der`、`hybrid_classical_cert.der` 和 `hybrid_pqc_cert.der`。已回读客户端列表，保留试验包与 Web 客户端。原 Firebase 项目已登记正式包，AAB 和 APK 均包含自愿订阅所需的 FCM。未启用 Analytics 或 Billing。登记阶段未发送通知。单机实测结果见下文。

从 Play 的 Upload key 区下载公开证书后，核对本机上传证书和实际签名包，三者 SHA-256 一致。构建号已使用，请勿重复上传。Play 版本页显示支持 16 KB 内存页。预览时两项诊断文件警告均未阻止内部测试。此版本未开启 R8 混淆，没有混淆映射。原生库来自 AndroidX DataStore 1.1.7，上游已剥离调试符号，未找到匹配的独立符号文件。该库的原生崩溃定位能力有限。

## 12 月 16 日主站和模拟器复验

北京时间 09:08，身份服务、网页及两条回跳路径完成切换。切换前核对 139 个旧文件、52 条已执行迁移的摘要并备份。身份库 052 先在事务内演练回滚，随后提交一次。首次切换后的 HTTPS 探测误用了本机监听地址，自动恢复旧服务和网关。核实公网监听地址、已提交的迁移和旧服务状态后重新切换。新版 271 个文件、进程配置和 25 项公开检查通过。

- 主站的 Android App Links 返回三张 Play 分发证书，未加入上传或调试证书。正式全球包获得 Google 原生挑战，旧内测包保留浏览器登录。无效凭证未获会话，两种客户端分别取消授权后回到对应路径。检查在访问 Google 授权页之前结束，没有验证真实账号身份。
- 既有发送进程使用同一个 Firebase 项目。正式包需用户自愿订阅，不能继承内测包的设备令牌。部署期间未发送测试消息。
- 独立 Android 36 模拟器（4 KB 内存页）以同一上传签名从 20261215 升级。部署后应用冷启动，模拟器系统界面等待一次后，账号、游客、Google 和隐私入口均可见。未观察到应用崩溃或通知权限弹窗。主站与包内首页摘要一致。上传签名下的链接状态为 `legacy_failure`。下方真机使用 Play 分发签名，单独验收。

## 12 月 16 日 Pixel 8 商店安装

- 已加入指定账号的内部测试。初次访问详情时手机显示找不到应用，网页返回 404。稍后使用接受邀请页面的完整下载链接，两个端点均显示安装入口。商店当前展示临时名称 `app.elysium.xijie (unreviewed)`。
- 北京时间 10:11 在 Pixel 8（Android 16，4 KB 内存页）从 Play 商店安装并首次打开。系统安装来源为 `com.android.vending`，版本 `1.0.0 (20261216)`。基础包及 4 个拆分 APK 均通过签名校验，签名与 Play 的 Android 16 分发证书匹配。安装包内 143 个网页文件与原始 AAB 逐项匹配。
- Android 已验证 `app.reunion.chat` 归属。按默认可启动 Activity 的条件解析，`/native-auth/complete` 指向正式包，`/native-auth/complete-internal` 指向浏览器。未使用真实回跳票据。设备实测仅覆盖本机使用的分发证书。
- 用户在 Android 系统账号选择器完成 Google 登录。登录后真机「我」页显示账号管理、重要日子和消息通知。浏览器登录仍可手动选择。未读取账号内容，未核对旧账号的身份映射。
- 登录成功后按用户选择停用旧内测包，Google 试验包保持停用。设备当前用户仅启用 `app.elysium.xijie`，系统桌面及正式登录回跳均指向 Play 版。旧包仍安装在原处，未清除数据或跨包迁移。恢复旧版时可在 Android 应用设置中重新启用。
- 初装未授予通知和麦克风权限。登录后「我 → 消息通知」显示可操作的开启按钮，系统未自动授予通知权限。此前超时的两个 Firebase 登记端点已能从这台手机建立 TCP 443 连接。

## 12 月 16 日 Pixel 8 后台通知

- 用户自愿开通并亲自允许系统通知。主站只读检查确认初始无绑定、命令或投递记录。随后逐次核实首次绑定、关闭解绑、再次启用。重新绑定的账号、会话、安装标识和设备令牌均与首次匹配，未发现第二台设备。保留开启状态。
- 北京时间 10:38，应用返回桌面后用 `am kill` 模拟系统回收后台进程。发送前确认进程已退出、系统停止标记为假，正式包的私聊通知数为 0。通过主站发送器向该安装发出 1 次 FCM 请求，限定包名 `app.elysium.xijie`，数据仅含两个随机编号。FCM 接受后，Android 回读到 1 条正式包通知（ID 1738），应用进程重新出现，未进入前台。未发送聊天正文或写入聊天记录。
- 独立离线演练覆盖并发、第二台设备、静音、过期会话和网络失败等 11 项。临时验证程序及服务器端校验文件已移除，本机短时授权已关闭。此结果仅覆盖本机进程回收后的单次直达。尚未实测真实未读私聊触发和点击定位，没有测试系统设置中的「强行停止」。

## 12 月 16 日双语商店草稿

已在现有应用的默认商店详情页保存[双语商店资料](play-listing/index.html)。重新加载后，Play Console 显示 `Draft`，两种语言的名称、简短说明、完整介绍及图片文件名和顺序均与预览一致。英语（美国）仍为默认语言。

| 语言 | 商店名称 | 宣传图 | 手机截图 |
| --- | --- | --- | --- |
| en-US | Elynear – AI Character Chat | 英文 1 张 | 英文 7 张 |
| zh-CN | 西界 Elynear · AI 角色聊天 | 中文 1 张 | 中文 7 张 |

两套资料共用深蓝玻璃蝶图标。手机截图依次展示聊天、渡口、记忆、写信、空间、重要日子和星图。后台批量上传后的排序曾与文件编号不同，已在各语言下调整并回读。以后替换素材时也要检查最终排列。截图使用本地正式服务模式的网页，在 Chromium 的 Android 布局下以虚构资料和手写对话拍摄。

这次仅保存草稿，未送审或公开发布。未更换安装包、桌面图标或测试范围。内部测试商店页仍可能显示临时名称，正式展示效果待审核后复核。

## 送审前需补充的隐私说明

公开检查中，Google 登录、应用关联、中英文条款和注销入口均通过。另有四项与未发布的个人资料候选不一致，分别是中英文总声明和两种语言下的资料授权集合。现网保持第 8 版和四项合成资料限定，保留照片人工审核。当前双语总声明未明确写出 Google 和 Firebase。以下内容供修订审阅，须与实际数据流、供应商处理地区、留存和删除方式一起复核。补齐披露可以独立于扩大资料授权范围进行，不能据此启用个人资料用途。参见 [Google Play 用户数据说明](https://support.google.com/googleplay/android-developer/answer/10144311?hl=zh-Hans)和 [Firebase SDK 披露说明](https://firebase.google.com/docs/android/play-data-disclosure)。

**中文草案**　选择 Google 登录时，西界使用 Google 提供的账号标识和已验证邮箱核实身份并处理账号关联。你也可以使用西界账号登录。只有在你自愿开启私聊通知后，应用才会请求 Firebase 消息令牌。Google Firebase 处理应用安装标识、推送令牌及随机编号。西界处理推送令牌、设备绑定编号、提醒偏好和投递状态。发送到 Firebase 的提醒不含聊天正文、人物姓名或照片。你可以在「我」的通知设置中关闭此设备的提醒。

**English draft**　If you choose Google sign-in, Elynear uses the account identifier and verified email provided by Google to check your identity and link accounts. You can also sign in with an Elynear account. The app requests a Firebase messaging token only when you opt in to private chat alerts. Google Firebase processes an app installation identifier, a messaging token and random IDs. Elynear handles the token, a device binding ID, alert preferences and delivery status. Alerts sent to Firebase contain no chat text, character names or photos. You can turn off alerts for this device in the notification settings under Me.

## 版本与提交顺序

1. 沿用已开放的内部测试轨道。后续若有包体变更，递增构建号并沿用已登记的上传密钥。签名轮换时按 [Google 签名说明](https://support.google.com/googleplay/android-developer/answer/9842756?hl=zh-Hans)核对全部分发指纹。
2. 原生 Google 正常登录已在 Play 版通过。还需用专用测试账号核对已有账号关联、登录取消、切换和敏感操作重验。
3. 用分发证书 SHA-256 和 [关联工具](../deploy/production/android-links.mjs) 校验 /.well-known/assetlinks.json。不要公开调试签名。用商店安装包复验浏览器回跳、拒绝通知、换号清理，以及专用测试账号收到未读私聊后从通知定位到原会话。
4. 后续变更前按[发布说明](../deploy/production/public-privacy.md)复核备份、迁移状态和网页版本，保留原登录、照片审核、已有推送账号和权利处理进程。无需重复执行迁移 051 或 052。
5. 用虚构账号核实全新安装、正常账号登录、AI 授权与撤权、人物创建、连续两轮聊天、关注记忆或纠正、清缓存和注销。注销测试使用单独账号，避免审核凭据作废。未登录进入网页注销不得创建新账号。审核员需要独立且可重复登录的账号，密码只填受限 App access 字段，不写入文档或代码。
6. 根据产品实际开放范围核对 [隐私候选](../deploy/production/play-v1/privacy.candidate.json)、[四项用途](../deploy/production/play-v1/material.candidate.json) 及其他用途的独立授权。确认运营者资料、供应商处理与删除条件、留存及备份清理周期。上线新版授权会导致用户需要再次确认，旧授权不能自动扩展。不得同时改变照片人工审核策略。
7. [中英文商店预览](play-listing/index.html) 内的说明与当前虚构资料范围一致。开放其他资料后需同步核对文案。完成商店所有声明及发布地区设置，复核 AI 素材来源与声明。若为 2023 年 11 月 13 日后创建的个人开发者账号，按[封测规则](https://support.google.com/googleplay/android-developer/answer/14151465)至少 12 名测试者连续加入封测满 14 天，再按实际反馈申请正式发布权限。

## App content 填报底稿

| 字段 | 本轮可核实的内容 | 提交前需复核 |
|---|---|---|
| 目标受众 | 成人 18+，当前免费版在账号和游客入口有年龄自我声明，不采集出生日期 | 根据实际功能与地区核对控制台限制和适龄设置，自我声明不能充当年龄核验 |
| 分类与内容分级 | 私人 AI 角色、个人故事、回忆和探索。按实际可达功能回答 IARC 问卷 | 若允许多人投稿、互动、历史邀请，须如实申报。服务端独立检查新邀请、投稿和转发策略，不能依靠客户端标记控制权限 |
| 广告 | 未发现首发包接入第三方广告 SDK | 核对运营推荐位无商业广告、赞助推广或引导站外支付 |
| 金融功能 | 不售邮资、不提供提现或用户间转账。已有礼物、余额、退款记录可读 | 按控制台实际分类核对已有数字权益，未接 Billing 不能证明没有历史交易 |
| 健康 | 产品说明提供故事与陪伴。未承诺诊断、咨询、治疗或危机干预 | 逐项核对应用实际功能，若出现心理健康服务，复核分类与开发者主体 |
| AI 生成内容 | 清晰区分 AI 与原文，点击回复可举报，支持查看处理进度和复核 | 用合成资料检查有害输出预防、冒充、误导付费、未成年人、申诉及后台受理。规则样例不能证明所有开放式回复均安全 |
| 访问 | [英文操作指引](play-listing/app-access-en.txt) | 用限测试用途的账号从审核地区确认无额外验证码、设备绑定或地区拦截，人物与聊天可用 |
| 隐私与删除 | [英文隐私政策](https://app.reunion.chat/v1/policies/privacy?locale=en) · [网页删除入口](https://app.reunion.chat/v1/policies/delete-account?locale=en) | 链接可读与申请实际完成分别验收。分别测试无登录、重新认证、清理与回执查询 |

## Data safety 逐项核对

按实际发行版本和服务端传输填报。记录用户可否选择、是否发出设备、接收方、用途和保留情况。提供商是否属于受委托处理方，要核对合同与实际处理方式。不要仅凭存在第三方 API 或加密传输就选择“共享”或“不共享”。依据 [Google Play 数据安全说明](https://support.google.com/googleplay/android-developer/answer/10787469?hl=en) 和 [Firebase SDK 数据说明](https://firebase.google.com/docs/android/play-data-disclosure)。

| 控制台数据项 | 产品中的数据流 | 核对结论或条件 |
|---|---|---|
| 个人信息与用户 ID | 用户名、账号 ID、Google 身份标识和已验证邮箱用于认证、账号管理和安全 | 登录后服务端处理。邮箱与登录方式相关。角色姓名与故事另核本人和第三人资料 |
| 应用内消息、其他用户生成内容 | 角色资料、私人聊天、回忆、书信、帖子、反馈、举报与申诉 | 分别核实账号存储、个性化、AI 和内容治理。账号保存的内容按持久处理核对 |
| 照片 | 用户选择上传的头像、配图、聊天图片及赠礼照片 | 自愿。按用途保存与人工审核。只有单独允许的看图用途才发给模型 |
| 音频 | [人物声音](../frontend/src/PersonVoiceInput.tsx)可录制或选文件，[上传代码](../frontend/src/servicePersonVoices.ts)有向服务端上传的路径。[私聊语音与转写](../frontend/src/useDirectVoice.tsx)分别受开关控制 | 分开核实人物声音、语音消息、实时通话、转写的可达性及实际上传、处理方和留存，不凭麦克风权限推断 |
| 应用互动、诊断 | 推荐送达及展示回执、使用统计、运行异常 | 统计可选，推荐计数独立，区分必要功能和可选分析 |
| 设备或其他 ID | 会话、平台、设备绑定、随机统计 ID、Firebase 安装标识和 FCM 注册令牌 | 已关闭 FCM 自动初始化。主动开启后[主站](../frontend/src/mobile/chatPush.ts)还处理时区、静音人物和免打扰时段。[FCM 投递请求](../backend/services/conversations/src/fcm.ts)含令牌和随机绑定、投递编号，不含聊天正文。复核服务方合同、功能可选性、留存与解绑 |
| 购买历史等金融信息 | 历史订单、钱包和权益明细 | 此版没有新购。按账号实际请求复核历史记录与交易留存 |
| 地点、通讯录、日历、健康等 | 人物世界、故事日期不等于读取定位、通讯录或日历 | 核查 SDK、服务端地址处理和实际可访问功能，含 IP 是否用于确定位置 |
| 数据保护 | 主站使用 HTTPS，Android 有加密历史和本机缓存 | 复查登录、模型、媒体上传和各 SDK 全链路。只在设备本地处理的数据单列，不能误报端到端加密 |

## 本地复核

下列命令只检查候选文案和已发布的公开信息，不写入生产数据。需要先编译身份服务才能运行页面预览。最后一条还会拿个人资料候选与线上声明比对。当前保留合成资料范围，预期有四项差异，不能据此自动更新授权。

```powershell
node docs/play-listing/check.mjs
node --test deploy/production/play-v1/check.test.mjs
node deploy/production/play-v1/preview.mjs
node --use-system-ca deploy/production/android-links.mjs verify https://app.reunion.chat --play-v1
node --use-system-ca deploy/production/play-v1/check.mjs
```

最后一条命令默认核对本次下载的全部三组 Play 签名 SHA-256。若有签名轮换，按实际分发证书逐一传入并复核保存的签名集合。该检查只核对公开配置与文案一致性，登录、真实设备、生产处理流程和控制台审核另行验证。
