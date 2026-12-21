# 西界个人开发者首发与收款实施方案

2026 年 12 月 8 日 · Google Play 一次性邮资购买已完成本地开发与隔离验证，实收保持关闭。P0 至 P6 按实际外部条件逐项验收，每批记录版本、环境、实测证据和未验证项。

**首发选 Android Google Play，新加坡成年用户，Google 登录，应用内一次性购买邮资。** 开发者和收款人均为本人，按真实中国大陆资料申请。Google 向获准的本人同名大陆银行账户电汇美元。全程无需借用此前的个体户、银行卡或微信认证。

目标市场沿用[境外试点方案](./overseas-launch-individual.md)，需要能招募到当地用户。**这条路线不覆盖大陆普通安卓安装包里的微信、支付宝收款。** 如果必须先服务这一人群，在 P0 停下，保留可复用开发成果，不为本方案交注册费。首版不排期鸿蒙、iOS、网页收费、订阅或第二个支付渠道。

## 一、用户会经历什么

1. 用户从 Play 安装西界，通过系统浏览器完成 Google 登录，回到原操作位置。西界账号拥有回忆、订单和余额。设备上的 Play 付款账号可能与登录账号不同，不能用邮箱猜测归属。
2. 用户用昵称和一段回忆开始真实的 AI 文字交流。保留免费体验，提供应用内举报、隐私说明、导出和删除入口。首版收费对象只限虚拟礼物所用邮资，AI 对话不按次扣费，购买不影响角色是否回复。
3. 从原有「购买邮资」入口选择一个邮资包，看到 Play 提供的当地价格，确认后唤起原生购买框。服务器查到付款成功才更新钱包。用户能在「订单记录」查看进度，寄一件虚拟礼物后能核对扣减，重装登录仍有正确余额。
4. 用户取消时保留原选择。付款待处理、网络中断或回调丢失时显示真实进度并自动复查。用户可查单，无需再付一次。邮资只在西界内使用，不提现、不转给真人、不兑换现金。

## 二、P0 先核实能不能收款

以下各项由本人办理。仅记录答复日期、渠道和脱敏结论。涉及主体资格、区域或入账的否定答复都足以暂停收费。未确认前可开发独立的本地功能，不投放、不承诺到账。

| 核查 | 通过条件 | 未通过时 |
| --- | --- | --- |
| 个人主体与产品分类 | 确属个人开发，按真实演示核对付费陪伴、纪念书信、虚拟赠礼和健康功能申报。个人账号可变现，企业经营、专业活动或健康类应用须按适用要求选择组织账号。存疑时先向 Play 支持核实 | 若实际包含心理健康支持、哀伤咨询等并被要求组织资质，停止个人版收费送审。不得仅改分类或宣传词 |
| 本人大陆银行 | 开户行跨境收款部门确认该同名账户可持续接收美国汇出的应用商店美元收入，明确收款人拼写、账号、SWIFT、中转要求、手续费、申报材料及结汇条件 | 普通境外汇款能收、银行卡能消费都不足以通过。可向另一家本人开户行核实，禁止借卡或虚报用途 |
| 登记、税务和公开信息 | 向属地市场监管、税务部门确认个人持续销售软件数字权益的登记及申报要求，核对平台税务资料。接受变现后的法定姓名、开发者邮箱和完整地址公开 | 如须登记经营主体且本人不办理，或无法接受公开资料，暂停付费注册 |
| 用户与供应商 | 能触达新加坡成年 Play 用户并招募封测人员。按[已有申请清单](./overseas-api-checklist.md)优先核实本人账号使用百炼新加坡文字服务的商用、陪伴场景、私人数据处理、删除及费用条件 | 拿不到适用权限就只用虚构资料做内部验证，不向真实用户发送未经批准的第三方请求 |

**可直接问银行**

> 我是中国大陆个人软件开发者，没有营业执照。境外用户通过 Google Play 购买我的应用内虚拟商品，Google 从美国定期汇出美元销售结算款。本人名下这张卡对应的账户能否持续接收该性质的款项并结汇？是否需要营业执照或专用账户？请告知收款信息、申报用途、所需合同及平台报表、限额和各项费用。

**可直接问 Play 支持**

> I am an individual developer based in mainland China. My app offers AI-generated fictional conversations and remembrance letters for adults in Singapore. Users can purchase non-transferable in-app credits for virtual gifts. The app does not offer clinical care or counseling. Can I publish and monetize this app with an individual account and receive USD payouts to my own mainland China bank account? Which declarations or additional documents apply?

发送前核对描述与实际功能一致，尤其是有无咨询服务。保留平台书面答复，最终仍以账户审核及实际结算为准。

平台依据见[中国支持开发者和商家注册](https://support.google.com/googleplay/android-developer/answer/9306917?hl=zh-Hans)、[账号类型](https://support.google.com/googleplay/android-developer/answer/13634885?hl=zh-Hans)、[健康功能申报](https://support.google.com/googleplay/android-developer/answer/14738291?hl=en)、[公开资料](https://support.google.com/googleplay/android-developer/answer/13628312?hl=en)、[中国商家收款字段](https://support.google.com/googleplay/android-developer/answer/7161440?hl=en)和[电汇条件](https://support.google.com/googleplay/android-developer/answer/2700656?hl=en)。

## 三、项目现状与首批改动

| 位置 | 已有能力 | 下一步 |
| --- | --- | --- |
| [Android 工程](../mobile/android/app/build.gradle) · [发布脚本](../mobile/build-release.ps1) | Release 包名为 `app.elysium.xijie`。`-Play` 变体已接入 Billing 9.1.0 的商品查询、原生购买、回调和未完成购买恢复。普通版不引入计费 SDK。两个变体的未签名 APK/AAB 均使用验证域名通过静态检查 | 准备正式 HTTPS 域名、上传签名和 Play 应用签名，通过测试轨道验证商店安装、授权与购买 |
| [登录会话](../frontend/src/auth/useIdentitySession.ts) · [开关模板](../deploy/production/social-login.env.example) | 已有 Logto 与原生回流逻辑，模板默认关闭 Google 和原生回流 | 真实 OAuth、域名和 Play 签名证书验证。先跑通无手机号的新用户登录、重验与删除 |
| [文字回复](../backend/services/conversations/src/provider.ts) · [世界行动](../backend/services/conversations/src/world-action-provider.ts) | 当前限制模型主机，相关记忆任务也有独立校验 | 先接经确认的文字模型适配器，逐项核对实际开放的调用方、告知、审计和预算。禁止仅替换地址或放开任意主机 |
| [钱包](../frontend/src/gifts/AssetWallet.tsx) · [购买服务](../frontend/src/commerce/playPayments.ts) · [收银台](../frontend/src/commerce/ServiceCheckoutSheet.tsx) | 复用原钱包、订单、退款入口，按商店本地价格展示。原生端隔离网页支付，支持补交、查单及异常进度 | 在测试轨道实测跨端恢复、取消、退款及再次购买 |
| [支付服务](../backend/services/gifts/src/play-store.ts) · [共用入账事务](../backend/services/gifts/src/commerce-settlement.ts) · [支付表](../backend/services/gifts/db/009_play_payments.sql) · [留存迁移](../backend/services/gifts/db/010_play_retention.sql) · [售后迁移](../backend/services/gifts/db/011_play_support.sql) | 已实现凭证加密收件、双重查单、原账本入账、消费确认、通知、退款冲正、补偿及留存 | 用许可测试订单核对商店、钱包和账本，演练故障停购 |
| [运营台与对账](../backend/services/gifts/PLAY-ADMIN.md) | 本地受限运营台支持分权查单、审批、异常复核与审计。命令行支持规范化销售明细比对 | 部署独立操作员身份和告警，核对平台实报、拒付及银行回单 |

## 四、按批实施

P0、P1 的本地验证和支付入口隔离可以并行。P1 先以免费邀请环境和测试签名验证，P2 取到 Play 签名后再验收商店安装版回流。P3 依赖 P2 的真实商品。P4 可与 P3 并行建设，真扣费必须等两批验收通过。

| 批次 | 本人操作 | 开发任务与完成标准 |
| --- | --- | --- |
| P1 免费登录与文字体验 | 准备域名、支持邮箱、云环境、批准使用的模型和 Google Web OAuth 客户端 | 系统浏览器 → Logto Google 连接器 → 西界 `/v1/auth/callback` → HTTPS App Link `/native-auth/complete`。Google 后台填连接器显示的回调。用 Play 应用签名证书 SHA-256 配置 [assetlinks.json](../deploy/production/assetlinks.json.example)，检查返回为 JSON。真实用户能登录、对话、重开回读、举报和申请删除。取消、换号、杀进程均不串号 |
| P2 商店测试包 | P0 通过后按本人资料办 Play 个人账号、支付资料、商家及银行验证，确认包名归属和设备验证。准备测试名单 | 接入 Billing Library 9.x，核实现行版本及兼容性。实现仅 Play 可用的原生桥，限制可信来源、参数和导航。同步更新[包检查](../mobile/native_auth_package_checks.py)。先上传含 Billing 的签名 AAB 到内部轨道，再在 Console 配单品、地区和价格。初始禁用下单，真机可查到正确商品及本地价 |
| P3 测试购买与发放 | 在 Cloud 启用 Android Publisher API，按应用授予专用服务账号所需权限，配置许可测试者 | 接入下节的购买意图、原生购买、服务端查单、入账和消费确认。先用许可测试账号与测试付款方式，完成购买、寄礼、再购买和异常恢复。测试账和正式账隔离 |
| P4 异步通知与售后 | 建立 Pub/Sub 主题和授权推送订阅，授予 Play 发布权限，开启包含一次性商品的全部通知。确定退款联系人及财务留存要求 | 接入 RTDN、补查、退款、删除和恢复。更新[反向代理](../deploy/production/Caddyfile.example)、[后台任务配置](../deploy/production/runtime.json.example)及[灾备校验](../deploy/recovery/gifts-commerce.mjs)。以真实测试交易验证通知、漏单补偿、异常告警和回滚 |
| P5 封测和限量实付 | 新个人账号安排至少 12 人连续加入封测满 14 天，保留反馈及改进记录，达标后申请生产权限。另行确认是否授权真扣费 | P1 至 P4 通过且审核资料齐全后，才允许自愿知情的非许可测试用户小额实付。核对购买凭据、Play 订单、账本、寄礼和售后。封测达标、获生产权限、应用审核通过分别留证 |
| P6 本人到账 | 核对付款资料、结算报表及本人银行入账回单 | 在受控范围内积累正常销售。按实际币种逐笔核对实付、退款、税费及平台费用，按报表核对汇兑、美元打款、银行扣费与净入账。成交通知、已打款、实际到账分别记录。到账核对完成后再扩大投放 |

预算按阶段释放。新账号注册费一次性 **25 美元**，需可验证的未 root、Android 10 或以上实体设备。Google 电汇通常须达到 **100 美元可付余额**，另受付款周期、验证和暂停付款影响。一笔小额订单只能验证交易。未达门槛记为待结算，不自买凑额。测试轨道中非许可测试者可能真实扣费，开测先确认账户和购买框。云、模型、汇费另计，定价前根据实际用量核算每名活跃用户成本和每包净收入，设置每日预算与停用开关。

参照[注册费用](https://support.google.com/googleplay/android-developer/answer/6112435?hl=en)、[设备验证](https://support.google.com/googleplay/android-developer/answer/14316361?hl=en)、[新加坡 Android 开发者验证及包名登记](https://developer.android.com/developer-verification)、[Billing 准备步骤](https://developer.android.com/google/play/billing/getting-ready)、[开发者 API 授权](https://developers.google.com/android-publisher/getting_started)、[测试付款](https://developer.android.com/google/play/billing/test)和[封测要求](https://support.google.com/googleplay/android-developer/answer/14151465?hl=en)。

## 五、购买接口和数据约定

下列接口已接入 [Gifts HTTP 服务](../backend/services/gifts/src/http.ts)，沿用登录态、写操作校验、UUID 幂等键和错误格式。保留原网页订单兼容性。Play 环境关闭网页收银，服务端不以客户端上报的渠道或 User-Agent 授权支付。

| 调用 | 数据与责任 |
| --- | --- |
| `GET /v1/play/products` | 服务端返回可用商品映射及版本。首批商品为 40 邮资，内部 `postage-40` 映射 Play `postage_40`，创建前确认数量和定价。仅一件、一个购买选项、无折扣。由 BillingClient 查最新 ProductDetails 和本地价。禁止展示写死的预览美元价 |
| `POST /v1/play/intents` | 提交内部 SKU 和版本。服务端从会话确定账号，保存待购意图和商品快照，返回意图 ID、商店商品 ID 及不含个人信息的稳定账号混淆值。原生端用 `setObfuscatedAccountId` 传入。相同账号和商品同一时间只启动一次购买 |
| `POST /v1/play/purchases` | 原生回传购买令牌和可恢复的意图 ID。禁止客户端指定受益账号、实收金额或到账数量。失去意图 ID 时按 Google 返回的账号绑定和商品映射恢复。服务端持久收件后返回处理进度或已存在的订单号 |
| `POST /v1/callbacks/payments/google-play` | 验证 Pub/Sub 签名、签发者、受众和推送身份，校验订阅及包名。消息持久化后确认接收，按订阅与消息 ID 去重。按购买令牌重新查单。通知先到时先查可信绑定，无法匹配则隔离和告警 |
| 现有 `GET /v1/orders`、`GET /v1/orders/:id`、`GET /v1/wallet` 和流水 | 只读当前西界账号。意图阶段未产生正式订单时提供受所有权保护的 `GET /v1/play/intents/:id` 和 `GET /v1/play/purchases/:id` 查询。客户端恢复前台及重连时用 `queryPurchasesAsync` 补交未完成购买，已消耗的历史由服务端账本恢复 |

**付款与发放规则**

1. 独立存储意图、购买凭证、异步收件和重试任务。原始令牌仅服务端加密持有，限制解密权限，禁止进入普通日志、网页持久缓存、分析和用户导出。沿用验单器的包名与令牌指纹做数据库全局唯一约束，另约束商店订单归属。使用短期、自动刷新的鉴权凭据。
2. 用 [ProductPurchaseV2](https://developers.google.com/android-publisher/api-ref/rest/v3/purchases.productsv2/getproductpurchasev2) 和 [Orders](https://developers.google.com/android-publisher/api-ref/rest/v3/orders/get) 核实包、环境、账号绑定、商品、数量、令牌、币种、实付及退款状态。只接受 `PURCHASED` 且订单为 `PROCESSED` 的一致证据。金额精确换算为最小货币单位并保留原始金额快照。新加坡首批仅放行已核准的 SGD 价档。改价时保留旧版本以处理迟到付款。
3. 现有订单要求关联报价。在取得可信实付后，以核验的商品快照和金额生成内部报价与订单，不伪造网页跳转。单一数据库事务完成凭据去重、成功的支付尝试、支付证据、订单确认、邮资批次、流水、事件和待消费任务。保留数据库对证据金额、交易归属及入账流水的关联约束。重复请求返回原订单。已消耗且本地无入账记录时先核查恢复，禁止盲发。
4. 事务提交后由后台调用 [consume](https://developers.google.com/android-publisher/api-ref/rest/v3/purchases.products/consume) 完成商店消费确认，允许再次购买。消费确认不会扣掉用户钱包中的邮资。失败先复查再重试，禁止再次发放。以分钟为目标，正式购买转为已付款后三天内须完成确认。许可测试的确认窗口更短，测试时立即处理。
5. `PENDING` 保持待处理并复查，取消未扣款不发放。客户端关闭购买框不能推翻服务端付款证据。账号冲突返回 `GOOGLE_PLAY_ACCOUNT_MISMATCH`，不泄露另一账号或触发自动退款。临时查单失败进入重试。确认无法履约的真实付款经授权及时[退款并撤销](https://developers.google.com/android-publisher/api-ref/rest/v3/orders/refund)，保留处理记录。
6. RTDN 通知、客户端补交和定时查单进入同一处理逻辑。按游标加重叠时间窗扫描[撤销清单](https://developers.google.com/android-publisher/api-ref/rest/v3/purchases.voidedpurchases/list)，每日与报表核对。平台已退款时只冲正一次，未使用部分冲回原批次。部分退款、拒付或邮资已花转人工核对差额，不挪用其他余额，不再次退钱。

实现依据见[数字商品支付政策](https://support.google.com/googleplay/android-developer/answer/9858738?hl=zh-Hans)、[一次性购买生命周期](https://developer.android.com/google/play/billing/lifecycle/one-time)、[交易安全](https://developer.android.com/google/play/billing/security)及[推送鉴权](https://cloud.google.com/pubsub/docs/authenticate-push-subscriptions)。

### 本地结果与平台验收（P3、P4）

- [x] 本地隔离验证使用实际前端购买逻辑、HTTP 服务与 PostgreSQL。登录依赖、Android 计费桥和 Google 端由测试替身提供。覆盖并发上报、入账、消费、审批退款和冲正。另有运营台浏览器检查、独立灾备恢复测试及双变体包检查。
- [ ] 在 Play 内部轨道安装签名包，用许可测试账号核验购买、寄礼、再购买、取消、断网、重启、换号和待支付转成功。逐笔核对商店单号、入账和消费状态。
- [ ] 用实际 Pub/Sub 推送、平台退款、撤销清单和财务报表核对漏单、差额、保留及停购恢复。交易测试与银行结算分别留证。

### 联调部署与停购

1. 为测试和实付分别准备数据库、凭据与密钥。在 Gifts 目录构建，备份并暂停写入，执行 `node dist/migrate.js`，核对已应用 [009](../backend/services/gifts/db/009_play_payments.sql)、[010](../backend/services/gifts/db/010_play_retention.sql) 和 [011](../backend/services/gifts/db/011_play_support.sql)，再统一升级 API、工作进程和本机财务台。未安排售后值班时保持 `GIFTS_GOOGLE_PLAY_SUPPORT_ENABLED=false`。发现已退款批次仍有余额时，010 会中止，须先核对订单、投递冲正和流水。即使不开通支付，订单查询等代码也依赖新表。首次启动会绑定环境、包名与加密密钥指纹，禁止混库或直接换钥。脱敏灾备副本禁止执行交易。
2. 以 [Gifts 环境模板](../backend/services/gifts/.env.example) 配置私有文件。下列缩写均加 `GIFTS_GOOGLE_PLAY_` 前缀。设置 `CATALOG_ENABLED=true`，确认包名、商品 ID 与唯一购买选项。按批准的含税新加坡元价格填入整数分 `PRICE_MINOR`。保持 `GIFTS_COMMERCE_ENABLED=false`。另须明确 `GIFTS_FINANCIAL_RETENTION_POLICY_VERSION` 和 `GIFTS_FINANCIAL_RETENTION_DAYS`。
3. `SERVICE_ACCOUNT_FILE` 指向专用 Publisher 服务账号 JSON，`ENCRYPTION_KEY_FILE` 指向独立、安全随机生成的 32 字节密钥文件，内容为 64 个十六进制字符。使用私有绝对路径，限制文件权限，密钥和数据库分开备份。配置 `PUSH_EMAIL` 为推送服务账号，`PUSH_AUDIENCE` 与订阅中 HTTPS 受众完全一致，`SUBSCRIPTION` 使用完整的 `projects/…/subscriptions/…`。回调路径见上表。
4. 测试环境先设 `VERIFICATION_MODE=test`、`PAYMENTS_ENABLED=true`、`PURCHASES_ENABLED=false`、`LIVE_APPROVED=false`。在[运行配置](../deploy/production/runtime.json.example)启用 `gifts-settlement-worker`，与 API 共用同一份私有 Gifts 配置。执行[部署预检](../deploy/production/README.md)，启动后核对心跳、首轮撤销扫描、推送测试及运营台。仅在确认 Play 设备账号属于许可测试名单后，把对应西界账号 UUID 以逗号分隔填入 `TEST_ACCOUNTS`，再开启 `PURCHASES_ENABLED`。两个名单分别核对。
5. 需要停购时同步关闭 API 与工作进程的 `PURCHASES_ENABLED` 并按部署流程重载，保留 `PAYMENTS_ENABLED`、密钥、回调和工作进程。核对新意图被拒，历史交易仍能处理。心跳超过 90 秒或扫描报错会暂停新购买。撤销扫描正常每 15 分钟执行，重叠一小时，最多回溯 29 天。出现历史缺口须保留告警并人工补齐报表。
6. 按[运营手册](../backend/services/gifts/PLAY-ADMIN.md)安排值班、退款复核、限时平台处理及每日对账。支付运营台只监听本机，需绑定独立操作员身份。平台待审通知须人工赴 Play 处理。销售明细需先转换成指定 CSV，月末另核收入报告与银行回单。正式环境仅在单独批准后使用 `VERIFICATION_MODE=live` 和 `LIVE_APPROVED=true` 开通购买。

## 六、放行和回滚

- **安全与隐私**　面向新加坡成年用户，核对受众年龄、地区、隐私说明、数据安全表、应用内及网页注销入口、审核访问方式。落实数据保护联系人、跨境处理、保留和删除。初期不要求真实人脸、声纹或健康资料。明确 AI 虚拟演绎，处理未经授权的真人资料、误导性冒充、自伤危机及投诉。禁止角色索要付费礼物或利用丧亲压力促销。商店地区按 Play 账号划分，服务注册和邀请另做范围控制。面向境内公众前须单独评估适用要求。[AI 内容](https://support.google.com/googleplay/android-developer/answer/13985936?hl=zh-Hans) · [账号删除](https://support.google.com/googleplay/android-developer/answer/13327111?hl=en) · [地区设置](https://support.google.com/googleplay/android-developer/answer/7550024?hl=en) · [新加坡 PDPC 指引](https://www.pdpc.gov.sg/-/media/Files/PDPC/PDF-Files/Advisory-Guidelines/AG-on-Key-Concepts/Advisory-Guidelines-on-Key-Concepts-in-the-PDPA-17-May-2022.pdf#page=122) · [境内拟人化互动服务规定](https://www.cac.gov.cn/2026-04/10/c_1777558395078289.htm)
- **财务与删除**　按确认的依据、期限和访问范围配置[财务留存](../backend/services/gifts/src/financial-rights.ts)。覆盖待购、付费、退款与销户后迟到通知。未决款项给出跟进路径，不能无限期阻塞用户申请。演练付费账号删除和备份恢复，确认隐私数据不会随账本恢复复活。
- **故障处置**　监控已付未发、发放未确认、通知积压、重复凭证冲突和退款差异。任何串号、重复发放或账实不符，立即服务端关闭新购买，保留查询、已付款履约、消费确认、退款与申诉。按订单核对差异，修复后小范围复测再开放。

| 必测场景 | 判定通过的证据 |
| --- | --- |
| 正常购买、使用、再购 | 初始余额 B，购买后 B+40，寄出消耗 N 的礼物后 B+40−N，再购后 B+80−N。两笔订单各对应一条发放流水 |
| 取消、拒付、待处理转成功或取消 | 成功前余额不变，成功后仅一次，取消无发放。已发放后的拒付形成独立冲正或人工差额记录 |
| 网络中断、杀进程、通知先到、重复投递、跨设备重装 | 同一凭据只有一次入账。模拟消费成功但响应丢失，重试后不重复发放。丢失通知时能主动补查 |
| 换账号、改商品、伪造推送、测试凭证进入生产 | 越权和伪造均不能发放或读他人订单。测试数据不进正式报表。Play 包所有入口都不能唤起网页支付 |
| 外部退款、已花邮资、删除与恢复 | 可追溯对应订单和处理人，无重复退款、负向误扣、二次发放或已删内容重现 |
| 真实结算 | 留存脱敏的 Play 销售明细、付款报表、本人银行入账回单及差额解释。未收到回单时明确记录为待验证 |

**下一步**　由账号持有人核实 P0，先完成免费登录回流及签名包的商品检查。随后按上文顺序接入许可测试环境。身份证件、完整银行卡号、密码、验证码、私钥和服务账号密钥均只在官方平台或私有部署环境配置。
