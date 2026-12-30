# 正式运行准备

本次账号升级的产品范围、密钥管理、迁移授权、网关放行和回退顺序请见[独立账号上线清单](./account-access.md)。

这是七个现有 Node 服务的宿主进程编排、独立 AI 正式授权、静态配置预检和仅本机 TLS 入口示例。模板不会启动现有 runtime、迁移现有库、签发证书、开公网、配置短信商户或创建支付渠道。所有模型、增长与可选 worker 默认关闭；配置完成后由操作者明确启用。

## 准备独立环境

使用仓库约定的 Node 22.12+、pnpm 10，并对每个服务按已锁定的 lockfile 安装、构建。运行 `pnpm install --frozen-lockfile` 与 `pnpm build` 的目录为 `backend/services/{identity,people,conversations,memories,social,media,gifts}`；根目录另行安装与构建前端。保留仓库目录结构，所有模型 provider 在 src/dist 均引用 `backend/runtime/model-execution.mjs`，部署时必须携带该目录。

将 `runtime.json.example` 复制到操作者私有配置目录，按每项 `envFile` 放入独立 `.env` 文件；参考各服务已有 `.env.example`，改成 `NODE_ENV=production`、各自独立数据库及专用最小权限角色、`127.0.0.1` 监听、所有对外/内部服务源为 HTTPS。禁止把开发 `.tmp/*-dev/server.env` 作为正式配置。Unix 私有文件权限必须 0600；Windows 文件与模型凭据使用只允许指定服务账号、当前操作者及 SYSTEM 的 ACL。配置目录、数据库备份、模型密钥和签名资料均不提交。

每个调用服务使用自己独立的 64 位十六进制 `XIJIE_*_SERVICE_TOKEN`，在相应被调服务也配置同一角色；不同角色不可复用。数据权利使用独立 `XIJIE_DATA_RIGHTS_SERVICE_TOKEN` 与 `DATA_EXPORT_ENCRYPTION_KEY`。Media 还需私有 S3 兼容桶、专用凭据和独立读取证明密钥，正式 S3 endpoint 必须 HTTPS。OIDC issuer、注册 client、callback 及真实 SMS provider 由身份服务部署配置；本机 mock SMS 不能用于正式运行。

照片处理需应用 Media 至 `008_private_delivery.sql`，Identity 至少至 `037_material_policies.sql`。Identity 按完整文件名记录迁移，同前缀的两份 `036` 都要保留。先按[私人照片上线步骤](../media-review/README.md)核对并同步双语说明。更新 API、Worker 与客户端，使用 `MEDIA_REVIEW_MODE=private` 让四类新私人照片校验后直发。原有显式 `manual` 设置继续要求人工审核。保留独立 `MEDIA_REVIEW_OPERATOR_TOKEN`、审核人标识、策略版本和旧审核决定。审核路径仅供受控运维私网访问，不能开放 `/internal/v1/media-reviews` 到公网。

## Android 私聊回复通知

系统通知默认关闭。启用前确认应用已取得用户同意，Android 包含推送模块，设备可用 Google Play 服务，且客户端与服务端配置指向同一个 Firebase 项目。Google 登录和推送分别配置。构建时 `XIJIE_FIREBASE_CONFIG` 只指向匹配当前 Android 应用 ID 的客户端 `google-services.json`。服务账号文件不得进入 APK、前端或 API 环境。

1. 先更新 Identity，确保其与 Conversations 共用同一角色的 `XIJIE_CONVERSATIONS_SERVICE_TOKEN`。Worker 通过 `XIJIE_IDENTITY_URL` 的私有 HTTPS 源核验 `POST /internal/v1/conversations/push-session`。保持公网 `/internal/*` 禁用。`Caddyfile.example` 现有 `/v1/conversations/*` 路由已覆盖设备登记、解除和点击解析。
2. 构建 Conversations，并在备份后用原有 `launch.mjs migrate` 或该服务的 `dist/migrate.js` 应用到 `029_worker_presence.sql`，保留 028 和先前迁移。请核对[各用途与处理进程的对应关系](../../backend/services/conversations/README.md#围坐故事分支照片与偶遇的可用性)。API 与所有参与发送的 Worker 使用同一个 Conversations 数据库、相同的 `FCM_ENABLED=true` 和独立生成的 `XIJIE_PUSH_TOKEN_KEY`（32 个随机字节，编码为 64 位十六进制字符串）。密钥更换后设备需要重新登记。
3. 选择现有的回复 Worker 入口。托管文字模型的站点使用 `elynear-text-worker.service` 时，将模板工作目录指向本次构建，单独用 `/etc/elynear/text/push.env` 提供 `FCM_SERVICE_ACCOUNT_FILE`。该变量指向仅服务账号和运维可读的绝对路径。通用入口 `dist/worker.js` 使用 `runtime.json.example` 中独立的 `private/conversations-worker.env`，在其中提供完整会话环境和服务账号路径。无需为了推送同时启动两个入口。托管文字模型的开关不控制推送。
4. 允许发送进程使用 HTTPS 访问 Google OAuth 和 FCM。静态 `check` 不会验证 Firebase 权限。用已授权的测试账号访问 `GET /v1/conversations/push/availability`，确认 `available=true` 后在设备手动开启，验证退到后台、进程被回收、点击回到原聊天、已读、免打扰和退出账号。该接口只确认本地配置、存储授权和存活心跳，不代表 Google 接受请求或真机已送达。

全局停发时把 API 与所有发送进程的 `FCM_ENABLED` 和 `APNS_ENABLED` 都显式设为 `false` 并重启，保留带清理逻辑的 Worker 运行。正常关停立即撤销该进程心跳，异常中断最多保留 60 秒。确认没有活跃的旧 Worker，且待发和发送中的投递已清空再恢复。异常中断时至少等一次心跳失效及后续清理周期。已交给 Google 的消息可能仍在途中。回退应用版本时保留迁移记录和表，避免改写已执行迁移。详见[会话服务说明](../../backend/services/conversations/README.md#android-私聊回复系统通知)。

## iOS 服务与双端核对

先核对[双端本地验收](../../docs/ios-android-parity.md)。只读核对和模拟器测试不需要线上密钥。关联域、实际回跳和通知资格见 [iOS 构建说明](../../mobile/ios/README.md)。

APNs 与 FCM 可独立开关。[发送进程](../../backend/services/conversations/README.md#ios-和-android-私聊回复系统通知)需要与 API 使用同一环境和绑定密钥。APNs 签名文件只挂载到发送进程。开发令牌和生产令牌不能通用，停用两端发送时要同时关闭两个开关。

Gifts 服务启用前先核对备份与迁移，确认已包含 `014_app_store.sql`。App Store 验单与新购买默认关闭。Apple 签名材料只用于 Gifts API。核对[验单配置、回调与退款](../../backend/services/gifts/README.md#app-store-consumable-postage)，同一数据库里的两家商店必须处于对应的测试或生产环境。既有订单核验与暂停新购买分别处理。

## Android 与 Google Play 联调

执行 `check-play` 时须同时配置账号数据导出与注销、内容举报的 API 和处理进程。按实际运行清单启用 `rights-worker` 与 `reports-worker`，核对六个业务服务的地址和对应角色凭据、导出加密密钥、队列名及身份提供方删除配置。检查只读配置，不会开启收款或发起删除。对外发布前还要按[公开隐私与注销网页](./public-privacy.md)核实中英文页面和收件渠道，按[内容审核](../operations/README.md#内容审核)验证审核权限、处置结果与复核。构建与部署 Identity 时保留服务目录下的 `shared/`。

身份服务通过 `GET /v1/auth/password-policy` 返回密码、短信和找回密码的状态。短信需要同时满足 `OIDC_SMS_DELIVERY_ENABLED=true` 和 Logto 中已启用手机号验证码登录。默认关闭，正式开启前先在隔离环境验证真实投递和找回流程。客户端读取失败时保留输入，不能通过旧版客户端调用已停用的短信挑战。

联调内购时，先按[支付部署与停购步骤](../../docs/google-play-individual-rollout.md)迁移 Gifts 数据库，启用 `gifts-settlement-worker` 并与 API 共用私有配置。预检会检查工作进程及 Play 配置一致性。上线前另行核验平台回调、真实许可测试订单和[财务操作权限](../../backend/services/gifts/PLAY-ADMIN.md)。

针对 Google 登录和免费试用的 Play 环境，从仓库根目录执行下列检查。使用实际应用 HTTPS 源、私有运行配置路径和 Play 的应用签名证书 SHA-256。商店分发时，上传密钥证书和本机调试证书不能替代 Play 应用签名证书。

```sh
node deploy/production/launch.mjs check-play --config "$RUNTIME_CONFIG" --origin "$APP_ORIGIN"
node deploy/production/android-links.mjs prepare "$BUILT_WEB_ROOT" --play-v1
```

第一条在已有逐服务配置检查之外，核对七个 API 的公开源、Google 登录、原生回跳及网页收银隔离。它只做静态检查，不连接数据库。第二条按[三张分发证书](play-v1/assetlinks.json)在已构建的前端目录生成 `.well-known/assetlinks.json`。已有文件会保留原样并接受核验。签名变更时核对控制台的全部分发证书，更新受信集合和测试。也可将 `--play-v1` 替换成按空格分隔的全套 SHA-256 指纹。每次重新构建后重新执行准备命令，部署时须包含隐藏目录。

在自有的真实 HTTPS 入口发布后，再运行以下只读验证。该命令要求无重定向的 JSON 响应，检查正式包名、关系与完整指纹集合。安装来自 Play 的包后，还需在手机上完成登录、取消和换号的实际回跳验证。参见 [Android App Links 验证文件](https://developer.android.com/training/app-links/configure-assetlinks)。

```sh
node deploy/production/android-links.mjs verify "$APP_ORIGIN" --play-v1
```

## 预检、迁移、启动

### 发布登录页的隐私政策

登录页的《隐私政策》和账号内的详细告知共用 Identity 的版本记录。全新库应用图片审核迁移后，内置总告知为第 5 版，用于开发联调，要求使用虚构人物与合成资料。已有环境会从当前版本递增，请在迁移后核实实际版本和公开联系方式。启用真实用户前，请用实际运营资料准备两个语言版本。运营者应确认公开联系方式可供未登录者使用，并从相应地区实际测试联系渠道。

将以下字段保存在运营者私有目录的同一个 UTF-8 JSON 文件。预览命令会组合中英文正文，包含资料用途、接收方、处理地点、保存期限、账号内的权利入口及公开联系方式。

| JSON 字段 | 填写内容 |
| --- | --- |
| `previousVersion` | 目标环境已有的最后一个 `privacy_notice` 版本号，可从 `GET /v1/policies/current?locale=zh-CN` 核对。工具会在发布事务中再次核对。 |
| `publicContact` | 已核实、有人处理的公开邮箱地址或 HTTPS 联系页面，两种语言使用同一渠道。 |
| `zh-CN`、`en` | 两个对象，各自包含下面四个文本字段。 |
| `operator` | 该环境实际提供服务的个人或机构对外名称。 |
| `dataUses` | 该环境已开放的服务、实际收集的资料及对应目的。注明哪些处理需要单独选择。 |
| `recipientsAndRegions` | 实际接收资料的服务方、处理地点及适用条件。按已启用的身份、存储、AI 或支付服务核对。 |
| `retention` | 该环境各类信息的实际保留期限或确定方式、删除请求与备份副本的处理安排。 |

先从仓库根目录运行离线校验，检查输出的两份完整正文，留存这次校对的 SHA-256。此步不连接数据库，也不向联系地址发请求。联系方式的实际归属、可达性及正文所述运营事实由发布者核实。

```sh
node backend/services/identity/scripts/privacy-notice.mjs check /private/xijie/privacy-release.json
```

准备正式启用时，使用目标 Identity 的私有环境文件、同一份发布配置及刚核对的摘要执行一次显式发布。目标数据库需要有读取及追加 `policy_versions` 的权限。命令追加版本后立即生效，服务重启和常规迁移均不会自行发布。

```sh
node --env-file=/private/xijie/identity.env backend/services/identity/scripts/privacy-notice.mjs publish /private/xijie/privacy-release.json "$REVIEWED_PRIVACY_SHA256"
```

生效后，登录页会读取新版，历史正文和用户决定仍按旧版本可追溯。当前授权机制要求已确认旧版的用户重新确认新告知，再明确选择绑定该告知的处理用途；发布工具不会代用户确认或授予权限。再次提交相同版本与正文只会核对结果。发布后分别读取 `zh-CN`、`en` 的 `/v1/policies/current` 及对应 `documentUrl` 验证显示名称、联系方式和全文；勘误也应准备下一版。

Identity 迁移 037 用于记录总告知里的公开联系渠道和各用途可接受的资料范围。已有工具发布的双语告知中，两个语言版本按原格式列出同一渠道时，迁移会提取该值供账号恢复页使用。

### 为选定用途开放真实资料

人物故事、人物照片、动态配图和虚拟赠礼记录各有独立授权。内置版本只覆盖虚构或合成资料。准备开放其中一项时，先核实该环境已发布总告知中的运营资料与实际服务相符，再从 `GET /v1/policies/current` 取得总告知和选定用途的当前版本。以下配置示例只选择文字与人物照片。

```json
{"noticeVersion":6,"purposes":{"private_story_storage":2,"private_person_photo_storage":2}}
```

将配置存入私有目录，通过以下命令校对两种语言的完整授权正文。在数据用途、处理地点、保留与删除安排都和实际部署相符后，使用校对摘要发布。

```sh
node backend/services/identity/scripts/material-policies.mjs check /private/xijie/material-release.json
node --env-file=/private/xijie/identity.env backend/services/identity/scripts/material-policies.mjs publish /private/xijie/material-release.json "$REVIEWED_MATERIAL_SHA256"
```

同一批次在一个事务中追加。其他用途维持原授权，旧正文继续可查，用户需对新版重新选择。上线时回读选定用途的中英文正文及 `materialScope`，并在对应填写页验证提示。用途索引中的 `personal_material` 表示该版本涵盖获准使用的个人资料；账号是否同意仍以当前回执为准。私人动态文字与配图可能在不同时间开放。

上线“仅允许私聊文字回复”时，先应用 Conversations 的 019 和 Identity 的 036 迁移，更新全部会话服务及回复 worker，再更新 Identity 和登录前端。这个顺序保证新授权产生的第一条消息就带有私聊范围，后台记忆读取也会检查该范围。

登录的短信、密码、Google、Apple、微信（网页和 Android SDK）配置见 [登录渠道配置](../logto-auth/README.md)。自建固定 Logto 版本的手机号读取必须使用独立只读视图角色，不能给 Identity 配置 `all` 管理权限来代替 reader；密码更新仍走提供方原策略。正式短信和第三方应用资质未就绪时保持相应渠道关闭。

以下命令从仓库根目录运行，替换私有配置绝对路径：

```powershell
node deploy/production/launch.mjs check --config D:/private/xijie/runtime.json
# 先完成可恢复备份与恢复演练，再明确对这些独立库执行迁移：
node deploy/production/launch.mjs migrate --config D:/private/xijie/runtime.json
node deploy/production/launch.mjs start --config D:/private/xijie/runtime.json
```

`check` 读取私有文件、检查固定入口、生产/TLS模式、独立数据库、loopback 监听、端口与令牌格式，并在隔离子进程调用现有服务的 `readConfig`；不会连接数据库或 OIDC，不会启动 worker。它不能证明网络可达、数据库授权、真实商户或模型已通过验收。`migrate` 才显式写入选定库。`start` 只启动 manifest 明确启用的固定入口；某一进程退出便结束同组进程。它不自动无限重启失败服务。请用操作系统服务管理器运行并持久保管日志，不把会话令牌、提示正文或私有文件内容写到监控中。

先只启动 API 并完成 HTTPS 配置、备份和健康核查，再逐个启用 worker。对模型、自动记忆、回响、相册、回礼、真实支付、权利处理及举报任务，应分别完成其源系统配置和操作验证，不能只依据某一个 worker 启动成功。

## HTTPS 与真正前端

`Caddyfile.example` 提供同源网页/API 路由及七个私有 HTTPS 服务源，全部仅监听 127.0.0.1。替换域名、绝对路径和已有证书；配置私有名称解析到本机；若使用私有 CA，配置各 Node 进程的 `NODE_EXTRA_CA_CERTS`，不要关闭证书验证。私有端口 9443 和 `/internal/*` 不经外部入口。例子中的 8443 不是已发布服务，公网域名、证书、反向代理及防火墙仍由操作者配置并验收。

根目录构建前设置 `VITE_XIJIE_AUTH_MODE=service` 和 `XIJIE_IDENTITY_URL=https://你的同源网页域名`，执行 `pnpm build`；由 TLS 入口提供根目录 `dist/`。静态构建中的相对 `/v1/...` 统一经入口分发，不使用 Vite 开发代理或预览成功数据。收到未知 API 必须返回 404，不能回退成 index.html。支付回调路径在同一个 HTTPS 公网入口转发至 Gifts，并保留原始请求内容及签名头。

## 正式 AI

把 `model.env.example` 的适用项合入 Identity 和四类模型 worker 的私有配置，配置绝对 `MODEL_API_KEY_FILE`，模型只允许 `https://api.openai.com/v1`。保持 `MODEL_EXECUTION_ENABLED=false` 与 `MODEL_PRODUCTION_APPROVED=false`，直到运营明确批准该环境后才同时置 true。小范围可指定 1–100 个账号 UUID；普通用户发布可明确设置 `MODEL_ALLOWED_ACCOUNT_IDS=*`，此值只在 production 且已批准时有效。

数据库迁移 023 引入独立 `production_model_execution` 当前政策，并为八个具体 AI 用途增加版本；不改历史政策、不替用户授权。原隐私设置提供独立的正式处理阅读/允许/撤回。每次实际模型调用既要求该账号当前正式 grant，也要求该用途所有独立 grant。旧合成账号许可不足以调用正式模型。

Identity 事务统一限制每账号 UTC 日调用尝试数和全局并发。默认每日 100、并发 4，可分别通过 `MODEL_DAILY_ACCOUNT_LIMIT`（1–10000）和 `MODEL_MAX_CONCURRENT`（1–100）调整。每个 attempt 只 claim 一次；失败仍计次数；45 秒 lease 不释放日额度；transport 最长 30 秒，完成时再次核对账号、全部当前授权及 lease。结果迟到或撤回后的写入会被拒绝。后台自动记忆/回响在 wildcard 模式下按 UUID 游标每页至多检查 100 个 active 账号，只读取当前符合全部授权的账号，再使用原来源分页与确认机制。

邀请和公开相册还各需独立 `REFERRALS_PRODUCTION_APPROVED=true` / `SHARED_ALBUMS_PRODUCTION_APPROVED=true`、原 feature 开关、独立 token key、HTTPS 公共源和可用审核/worker；默认不会因模型获准自动开放。

## 核心使用路径的只读指标

给 `XIJIE_METRICS_IDENTITY_DATABASE_URL`、`XIJIE_METRICS_PEOPLE_DATABASE_URL`、`XIJIE_METRICS_CONVERSATIONS_DATABASE_URL`、`XIJIE_METRICS_MEMORIES_DATABASE_URL` 配置只读连接，再运行 `node deploy/production/activation-metrics.mjs --since 2026-11-01 --until 2026-11-18`。日期使用 UTC，结束日期不计入注册范围。输出仅含汇总及计算口径。

统计覆盖当前有效账号的建人、私聊发送和回复、首条正式珍藏、实际回信及已读确认。第七日观察注册后第 168 至 192 小时内是否主动发送过私聊文字，分母只含已走完该窗口的账号。本机结果包含测试账号，只用于验证统计实现。

## 尚需操作者和真实环境验收

真实短信和第三方身份凭据、正式 OIDC 回调、支付商户/Stripe 钱包域验证/PayPal 等渠道、模型真实生产账号及费用、私有存储、域名与证书、正式签名 keystore、备份恢复介质及通知支持流程，均需实际配置和验证。这里的本机编译、SDK 合成传输或静态检查只证明各自范围，不代表真实生产发布。Android 发行准备见 `mobile/README.md`。

## Apple / 微信网页登录

原登录页的「其他方式 → Apple/微信 → 确认」流程已连接真实 OIDC attempt。`GET /v1/auth/providers` 仅返回两项配置能力；未启用时原按钮仍不可继续。对已启用方式，确认后发起固定 provider 的幂等请求并同 tab 跳转，回调复用原 browser cookie、nonce、state、PKCE、issuer/subject 验证和会话切换约束；取消和失败返回原登录页。不会以第三方邮件或昵称自动合并账号。

在独立自建 Logto 1.46.0 中配置官方 Apple Universal 和 WeChat Web connector，并在 sign-in experience 启用；固定上游与原始源码见 `social-login-source-lock.json`。Logto direct-sign-in 的 social 目标是 connector 的 `target`（apple / wechat），不是控制台随机 connector id。Apple / WeChat 各自的回调地址须复制 Logto 控制台显示的 callback，而西界注册 OIDC client 的 callback 是 `https://网页源/v1/auth/callback`，两者不能混淆。[Logto 官方 direct sign-in 文档](https://docs.logto.io/end-user-flows/authentication-parameters/direct-sign-in) 与 [Apple connector 说明](https://docs.logto.io/integrations/apple) 提供渠道配置入口。

Apple 的 Services ID、Team ID、Key ID 与私钥、WeChat Web 网站应用的 App ID/secret、各自审核域名和 HTTPS 回调，在 Logto 的私有 connector 配置中保存，不交给前端或西界普通 API。按 `social-login.env.example` 仅启用已配置的具体方式。手机号短信仍走原独立 Experience API；本功能不替代真实 SMS 配置，也不绑定或猜测手机号。

本地验证使用真实 openid-client 的发现、code exchange、RSA/JWKS 签名与 S256 校验，合成身份和独立库；它不能证明 Apple/WeChat 已审核或实际认证成功。Capacitor 使用独立系统浏览器完成授权，cookie 不搬到 WebView。Identity026 的短时一次性 handoff 与固定第一方 HTTPS AppLink，需原 WebView 私有 verifier、browser cookie 和捕获 ExpectedSession 才能兑换会话。原生 NativeAuth bridge 通过 AndroidKeyStore AES-GCM 加密私有 pending；App 被杀后能恢复，取消和注销清除 proof，失败不产生会话。`OIDC_NATIVE_HANDOFF_ENABLED` 默认 false；原生代码和真实 OIDC/数据库协议反例已在本机验证，真实 Android AppLink/Keystore、Apple/微信渠道与发行证书仍需实机验收。发布时把 `assetlinks.json.example` 的空指纹列表填写为实际安装 APK 的签名证书 SHA256（商店重签时使用实际应用签名证书），经实际域名 `/.well-known/assetlinks.json` 提供并核验；空列表不会授权任何 App，不要把示例域或 unsigned APK 标成已关联。


## 有界 AI 语音部署

采用运营中心受管文字服务的站点还需完成[独立语音审批与验收](managed-voice.md)。默认关闭。文字服务的可用状态、用户申请开通提醒、原声样本授权均不会启用实时语音。

`model.env.example` 的 `VOICE_CALLS_ENABLED` 默认 false；启用 Conversations 前先迁移 Identity027/Conversations015，确认独立 voice grant、production v2 grant、共享中央日预算与并发限制。官方 key 仍从私有绝对文件读取；普通文字许可或原声样本保存许可不允许语音模型处理。`VOICE_MODEL` 默认 `gpt-realtime-2.1`，最大时长默认 60、上限 120 秒。

允许 Conversations 服务器出站 TLS/WebSocket 至 `api.openai.com:443`，并为客户端到第一方 `/v1/call-sessions/*` 配置原生 WebSocket upgrade；Caddy 模板已匹配该路由。不要记录 WS 子协议／Cookie／消息 payload，不加跨域反代，不把提供方 key 或一次 grant 放 query。调用后端仍绑定原 verified session，失效、撤权、人物变更、超时或无法及时复核均停止音频。恢复介质中的 grants 一律删除；活跃通话隔离，不自动重拨。

本地受控提供方和浏览器音频路径已验证；一次 5 秒真实提供方探测未收到有效握手而超时。启用前必须在实际域名、网络、模型凭据、合法用户许可和真机上完成接通、静音／打断／挂断、撤权、后台与断网核查；unsigned 构建和协议测试不代替这些结果。
