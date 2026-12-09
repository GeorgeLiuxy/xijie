# 西界 V1.0 原项目功能核对

2026-12-09，Android 首发准备。按仓库指定的 `53d5293` 核对当前工作树。原型的本机账号、模拟回复和演示购买不进入正式版。首发应以 `VITE_XIJIE_AUTH_MODE=service` 构建，并在登录与游客两种状态分别验收。

## 结论与本轮证据

- 通过 TypeScript 语法树逐一比对 [App.tsx](../frontend/src/App.tsx) 中原有组件和传入属性。原来的 10 个内容路由均有渲染分支，各顶层组件按名称汇总后无原有属性名丢失。检查了交互调用方，仍需逐条验证权限、回读和异常状态。组件名保留不能证明功能可用。
- 修复「寻找 TA」在未返回 `privateStoryDrafts` 能力时无反馈、联系人被误报为空的问题。初始人物读取与世界列表共用一次请求。[浏览器用例](../frontend/test/visual/verify_people_recovery.py)覆盖相见菜单、错误提示、恢复能力并重试，星图、世界和礼物入口仍需在真实账号故障场景中复验。
- 当前电脑 5174 服务构建，Edge 无痕上下文，390 × 844，英文游客。实际保存虚构人物及一段回忆，重载后重新打开并读到两项原文。另一次从游客星图进入潮汐回廊，全景状态为真，从 10:08 白天切换至 00:00 深夜，上船后场景为 `cabin`，可见手记入口且保留深夜时间。两条路径均无页面异常、无网络写入。该证据对应本轮登录修改前的本机服务包，不覆盖正式签名包、低端机帧率或登录后迁移。
- 服务模式和 Pixel 8 已加载最新入口。在仅密码可用时直接显示密码表单和免登录入口。中英文及日夜切换、渠道部分失败、登录重试与游客入口已做浏览器回归。短信、第三方登录与原生支付使用隔离响应，未向真实用户发送验证码或扣款。
- 本机 Gifts 先备份并恢复副本演练，再执行 008 到 009 升级，29 张原业务表的行数与内容摘要一致。新 API 和结算进程在启动时检查迁移记录和关键表。迁移不启用内购。
- 最终 Node 测试有 750 项前端、运行时、部署与恢复检查，七个服务共 821 项，另有 2 项支付联通与隔离恢复检查。七服务分别为身份 126、人物 59、对话 269、记忆 92、空间 70、媒体 68、礼物 137。全部使用本机或隔离数据。另做浏览器支付界面和受限运营台检查。
- 仅生成本地验证用的未签名 Play 包。首发仍需自有 HTTPS 域名、可用服务、正式双语隐私资料及受理渠道、Google 授权与回跳、实际模型授权和用户同意、Play 签名及测试轨道。见[上线方案](./google-play-individual-rollout.md)和[站外注销说明](../deploy/production/public-privacy.md)。

## 原项目入口与正式验收

| 入口与源码 | 已核实的实现与差异 | 仍需在正式配置逐项验证 |
| --- | --- | --- |
| 登录、免登录体验 · [shell](../frontend/src/shell.tsx)、[游客草稿](../frontend/src/GuestJourney.tsx)、[游客星图](../frontend/src/world/GuestWorlds.tsx) | 登录入口分离预览与服务模式。游客可看公开风景或在本机写草稿。转入需核对当前账号并选择目标人物，服务返回记忆 ID 后标记完成 | 首次授权、取消、游客转入中断后重试、换号不串草稿，拒绝协议后仍可返回 |
| 相见、寻找 TA · [会话列表](../frontend/src/Conversations.tsx)、[创建人物](../frontend/src/seek.tsx)、[人物设置](../frontend/src/PersonSettings.tsx) | 保留发消息、写信、聚会、邀请、送礼与寻找入口。人物编辑从原聊天文件拆出，性格、经历、资料与迁居仍有调用。原型的更新推荐仅用于开发预览 | 无人物的新号完成首建，弱网重复确认不产生重号。编辑或迁居后重开，列表和星图同步 |
| 人物、档案、单聊、聚会 · [聊天与聚会](../frontend/src/person.tsx)、[档案](../frontend/src/profile.tsx)、[记忆阅读](../frontend/src/MemoryReader.tsx) | 服务会话与模拟对话分开。保留上下文回忆、珍藏、写信、档案、聊天记录定位。故事分支限制部分操作，不能把主线动作误计为分支功能 | 发送后退出重开、跨页搜索定位、回信未读、聚会成员变动、模型拒绝和断线，验证本人消息不丢且不出现伪造回复 |
| 空间、个人动态 · [动态](../frontend/src/moments.tsx)、[服务](../frontend/src/serviceSocial.ts) | 全部动态、单人和本人空间仍走已有界面。服务发布、点赞、评论、删除分流，私人照片按权限读取 | 图片待审核、失效、拒绝后原文保留。发布回执丢失后重试不重复，退出换号不显示上个账号草稿 |
| 星图、世界 · [星图](../frontend/src/atlas/AtlasCarousel.tsx)、[彼岸](../frontend/src/world/WorldView.tsx)、[主题](../frontend/src/world/worldTheme.ts) | 保留切换世界、人物标记、进入、返回及搜索。优先读取已发布主题，失败回落内置主题。游客不加载账号人物 | 三个世界分别检查已登录人物、记忆、聚会和返回视角。断网、坏资源、主题更换、低内存与触摸缩放需设备验收 |
| 我、账号管理 · [设置](../frontend/src/shell.tsx)、[数据权利](../frontend/src/auth/DataRights.tsx)、[举报](../frontend/src/ContentReports.tsx) | 昵称、主题、大字、朗读、减弱动效、音效、振动、切换与退出入口保留。增加授权、导出、举报与注销链路 | 无手机号 Google 账号重验、导出、撤回、注销与旧会话失效。外部删除申请需单独核对线上可访问性 |
| 照片、语音、视频 · [聊天动作](../frontend/src/person.tsx)、[通话登记](../frontend/src/CallInterestSheet.tsx) | 图片选择与相机走不同路径。当前服务版聊天里的语音和视频通话按钮打开开通提醒，人物照片预览不提供实时视频。聊天语音输入和通话需分别验收 | 拒绝权限、选图取消、拍照后进程恢复、换号与麦克风占用。商店截图和介绍不要把登记入口描述为已上线通话 |
| 礼物、钱包、订单 · [钱包](../frontend/src/gifts/AssetWallet.tsx)、[结算](../frontend/src/commerce/ServiceCheckoutSheet.tsx)、[Play](../frontend/src/commerce/playPayments.ts) | 保留送礼、回礼、资产、邀请和系统通知。服务模式交给真实结算组件，订单历史与能否新购分离 | 先验停购时可读历史订单、旧账不变，再经 Play 轨道核对下单、恢复、重复通知、退款和冲正。禁止以预览余额作为验收证据 |

## 可复核操作

从仓库根目录查看原版与当前入口，并运行本轮相同范围的契约测试。若后续新增测试文件，总数会相应变化。

```powershell
git show 53d5293:frontend/src/App.tsx
git diff 53d5293 -- frontend/src/App.tsx frontend/src/Conversations.tsx frontend/src/person.tsx
node --experimental-vm-modules --test --test-concurrency=4 "frontend/test/*.test.mjs"
python -B frontend/test/visual/verify_people_recovery.py dist
```
