# 西界公开隐私政策与注销申请

Google Play 的两个链接使用正式应用的同一 HTTPS 源。英文可直接用下表路径。中文将 `locale=en` 换成 `locale=zh-CN`，页面也提供切换入口。

| 商店字段 | 公开路径 |
| --- | --- |
| 隐私政策 | `/v1/policies/privacy?locale=en` |
| 删除账号 | `/v1/policies/delete-account?locale=en` |
| 隐私工单 | `/privacy-help?locale=en` |

隐私政策和注销说明由 Identity 直接返回，阅读时无需下载应用、登录或启用 JavaScript。保留现有网关对 `/v1/policies/*` 的转发和静态文件 `/elynear.png`。部署时与 Identity 的 `dist/` 一起带上 `backend/services/identity/shared/`，其中的联系方式校验器也供发布脚本使用。

独立的工单页面和浏览器自助注销操作需要 JavaScript。当前内测公开受理地址为 `https://app.reunion.chat/privacy-help`。中英文政策页和注销页均提供直达链接。网页自助入口为 `/?action=delete-account`，仅在已发布政策且身份服务已启用数据权利功能时展示。登录、身份重验、核对当前账号和明确确认缺一不可。申请受理后原会话失效，可在原设备登录页凭本地回执查询进度，失败时继续清理。回执有效期为 7 天。受理后不能撤销。

## 内测部署与复查

先按顺序应用 Identity 迁移至 [052](../../backend/services/identity/db/052_internal_android_return.sql)，再更新身份服务，最后发布同版本的网页和移动客户端。用未注册的测试身份检查自助注销登录不会创建账号，用已有测试身份检查网页登录后仍回到注销入口。原生应用请从常规登录进入「我 → 账号管理 → 注销账号」验证。

网页与移动端使用同一市场、同一修订的服务模式产物。按[移动端验证说明](../../mobile/README.md)核对包内资源与服务域名。若两个平台均有构建产物，在仓库根目录执行 `python3 mobile/verify-shared-ui.py /path/to/android-release.apk /path/to/App.app`。站点发布后加 `--check-deployed` 比对首页、注销入口和静态文件。资源一致仍需分别验收登录、重验和注销。

1. 数据库管理员先核对[数据权利最小权限清单](./rights-grants.sql)中的数据库角色与环境，确认队列专用 schema 的所有者。从 Identity 工作目录执行 `node rights-ready.mjs prepare-queue`，随后执行 `node rights-ready.mjs check-db`。脚本来自同目录下的 [rights-ready.mjs](./rights-ready.mjs)，使用与运行进程相同的受限数据库角色和环境。首次初始化前由数据库管理员建立该角色拥有的专用队列 schema。先查明任何已存在的未完成请求，避免误执行历史任务。
2. 保证身份 API 与独立的 `dist/rights-worker.js` 使用同一数据库、队列、服务令牌和独立的导出加密密钥。两者都需要六个业务服务的内部 HTTPS 地址与受信 CA。保留共享运行模块 `backend/runtime`。在新身份 API 就绪后执行 `node rights-ready.mjs check-routes`，验证匿名访问拒绝、受信请求参数校验和回调。该命令不会调用删除接口。核实任务进程开机自启，再用授权的虚构账号端到端验收。
3. 将 [公开工单路由](../operations/app-operations.caddy) 放在通用 API 拒绝规则之前。仅放行页面及脚本、样式的 GET 和 `/v1/operations/privacy-requests` 的 POST。网关过滤 Cookie 和 Authorization。运营端仅在管理站开放 `/admin/privacy-cases`，要求主管理员会话和 CSRF 校验。共用 Caddy 安全头时使用 `+Content-Security-Policy` 追加基线，保留上游页面自己的严格策略。重载后核实政策页样式哈希、工单页同源脚本和 `Cache-Control: no-store`。
4. 工单查询码由浏览器随机产生，仅在请求正文传递。服务端保存摘要。持码人能查看、追问和删除，请提示用户单独保存。自创建起 30 天后工单不可查，服务启动、访问及每小时清理到期内容。主动删除后保留防重复提交的摘要 24 小时。账号注销和工单删除互相独立。邮件不自动转入工单系统。

## 准备双语草案

将 [privacy-release.draft.json](./privacy-release.draft.json) 复制到仓库外的私有目录。草案有意保留 `{{...}}`，原样运行校验会失败。把带引号的 `"{{CURRENT_NOTICE_VERSION}}"` 整体换成目标环境 `/v1/policies/current` 中 `privacy_notice` 的实际整数版本。填写已验证的公开受理渠道和运营者对外名称，逐对核对 `_ZH` 与 `_EN` 的内容。不要把密钥、测试邮箱或未核实的承诺写入正文。

- 按实际开放的登录方式、资料类型、AI 授权和付费功能修改整段，删去不适用的能力及相应标记。核实各服务商、传输资料、处理与备份地区、跨境安排、客服核验和申诉方式。草案启用 `operationsAnalytics: true`，发布工具会补入可选使用统计和首页推荐说明，校对时要检查生成的完整正文。
- 核实正常保存、删除时限和例外，分别说明身份关联、登录与请求记录、审计日志、交易指纹、备份及服务商副本的用途、期限和清理办法。回执和下载授权的有效期不能代替记录保存期限。已开放收款时，按实际财务政策及 `GIFTS_FINANCIAL_RETENTION_DAYS` 说明从注销核对建档起算的期限、适用理由和清理条件。
- 在仓库根目录运行 `node backend/services/identity/scripts/privacy-notice.mjs check /private/xijie/privacy-release.json` 离线校对。核实用户能通过公开渠道发起申请、后台能完成处理后，再按下方步骤审核发布。复制或填写草案不会改变线上政策，也不会开放真实资料权限。

## 上线前验证

1. 按[发布隐私政策的步骤](./README.md#发布登录页的隐私政策)完成 Identity 迁移和双语发布。两种语言的 `retention` 都要写明哪些信息将被删除、哪些信息仍须保留、保留原因和实际期限，覆盖备份、交易和退款记录。页面直接显示该段原文。旧品牌公告、开发联调告知、无有效联系方式、双语渠道不符或无法识别的版式均不能作为上线依据。此时页面返回 HTTP 503，须经审核后发布正确的新版本。
2. `publicContact` 必须允许未登录用户实际发起删除申请。使用邮箱时核实收件和回信能力。使用 HTTPS 页面时确认页内有直接受理删除请求的方式，不能回链到同一说明页、要求安装应用或只指向一般帮助中心。用目标地区、未登录的浏览器打开两个页面，核对 HTTP 200、语言、版本、公开联系方式和保留说明。用经授权的测试邮箱或工单确认收件、回复、核验和处理流程确实可用。
3. 在未登录的浏览器打开注销页，检查自助登录入口、隐私工单和另一种语言。打开网页或提交工单不会自动删除账号。运营者须核实账号归属，按照既有经验证的注销流程处理并反馈进度。不得依据匿名工单或邮件直接删除，不要求用户提交密码、短信验证码或私人内容。若无法处理无法登录者的请求，暂缓正式发布并完善客服核验流程。
4. 独立验证应用内「我 → 账号管理 → 注销账号」及其身份重验、回执、后台任务、清除和保留范围。公开网页不会替用户授权、提交删除任务或修改账号。政策更新后重新核验以上链接，勿在网关缓存旧版。

纯用户名账号由身份服务本地清理，无需调用 Logto。如存在 Logto 关联身份，注销任务需要能从受信网络向 Logto 申请管理令牌，并对同一 `/api/users/:id` 调用 DELETE 和 GET。不要向公网开放管理接口。删除返回 204 表示成功。若目标已不存在，只有删除和随后复查同时返回 Logto 的 JSON 404 和 `entity.not_found` 才能确认。代理返回的普通 404、用户仍存在或无法复查时，保留失败状态以便重试。

本地回归在 `backend/services/identity` 目录执行 `pnpm build` 后运行 `node --test test/public-policy-page.test.mjs test/rights-provider.test.mjs`。这些测试仅使用隔离的双语样例、本机 HTTP 服务和模拟的管理接口，不向外部客服发送请求。
