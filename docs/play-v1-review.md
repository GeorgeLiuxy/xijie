# Elynear · 免费首发核对单

2026-12-16 · 新加坡 · 英文与简体中文 · Android 1.0.0（20261216） · app.elysium.xijie

这是候选包的核对记录。它连接 https://app.reunion.chat ，联网后以主站实际发布的网页为准。审核前要在 Play 安装的版本上重新核实所列入口。当前线上授权仍要求使用虚构人物和合成资料。下述个人资料用途尚未对外发布。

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
| 音频 | 候选清单有麦克风权限 | 必须对实际开放的录音、实时通话及上传抓取数据流。不能仅用权限声明作结论 |
| 应用互动、诊断 | 推荐送达及展示回执、使用统计、运行异常 | 统计可选，推荐计数独立，区分必要功能和可选分析 |
| 设备或其他 ID | 会话、平台、设备绑定、随机统计 ID、Firebase 安装标识和 FCM 注册令牌 | 已关闭 FCM 自动初始化。按自愿开通消息提醒时的实际数据流核对应用功能、处理方、可选性、留存与解绑。禁止将通知权限状态当作无数据传输的证据 |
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
