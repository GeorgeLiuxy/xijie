# 西界独立账号上线清单

## 用户体验与开放范围

内测仅开放西界账号和访客体验时，更新身份服务后再发布新版网页。新版注册表单只收密码与协议同意，服务端在注册成功的回执中返回登录账号 `assignedIdentifier` 和恢复码 `recoveryCode`。客户端提示分别保存这两项。已有账号沿用原登录名，旧客户端显式提交登录名的注册仍受原注册策略控制。重置或修改密码后，旧会话和旧恢复码失效。用户可在账号安全查看设备会话，并在重新验证身份后退出其他会话。

访客草稿默认留在本机。登录后由用户决定是否导入当前账号。先确认账号，提交后收到对应保存回执才清理本机的对应版本。切换账号、请求超时、服务器拒绝或草稿已更新时，保留未确认的内容。

支持免密的身份服务在邮箱渠道开放且投递网关就绪时返回 `meta.loginPolicy.passwordlessEmail: true`。新版用户验证邮箱后，已绑定的地址直接登录。未绑定的地址让用户选择创建账号或验证原西界账号并绑定。只有创建动作会新增账号，沿用注册开放范围和条款。用户可在账号安全里通过邮件验证补设密码。旧版客户端继续使用原邮箱密码入口。

## 市场与客户端

市场采用海外（`global`）和中国大陆（`mainland`），Android、iOS、Web 分别投放。在运营端选用按市场排序后，海外 Android 优先 Google、iOS 优先 Apple、Web 优先邮箱。中国大陆优先短信和微信，iOS 接入微信登录时同时准备等效的隐私登录选项，西界选用 Apple。实际显示仍取决于对应平台的开放渠道及服务就绪状态。已发布的人工排序可以继续使用。

海外为默认构建。大陆 Android 发布脚本传 `-Market mainland`，iOS 构建设置 `XIJIE_MARKET=mainland`，独立 Web 部署设置 `VITE_XIJIE_MARKET=mainland`。同域托管时，安装包向网页传递发行市场；切换界面语言不会切换发行市场。市场标签只参与首页展示。运营端的开放权限仍按渠道和平台管理。

微信登录是 App 的授权方式。仓库内的微信小程序提供本机手记；配置合规业务域名后还可进入 Web 账号空间。小程序上线和账号空间验收见[小程序说明](../../mobile/miniapp/README.md)。同一西界账号绑定邮箱后沿用原内部账号 ID 和业务数据。首次使用 Google、Apple 或微信等外部身份的账号关联需分别验收。

## 开通海外验证码发信

用户在 App 里输入邮箱即可收码。运营方需要一次性授权发信服务代表西界发信。身份服务支持 Resend 直连，也支持现有的 HTTPS 邮件网关，选择其中一种即可。

1. 使用 Resend 时，在 Domains 中添加自己的事务邮件子域名，例如 `mail.reunion.chat`。在当前 DNS 服务商处新增 Resend 显示的记录，保留已有账号、网站和收件记录。等待该子域名显示 Verified。[验证发信域名](https://resend.com/docs/dashboard/domains/introduction)
2. 创建一把权限为 Sending access 且限制到该域名的 API key。将密钥写入身份服务私有配置的 `XIJIE_ACCOUNT_RESEND_API_KEY`，将单个发件地址写入 `XIJIE_ACCOUNT_EMAIL_FROM`，例如 `accounts@mail.reunion.chat`。Resend 直连使用西界内置的中英文邮件模板，沿用原有 `XIJIE_ACCOUNT_SECRET`。[管理发信密钥](https://resend.com/docs/dashboard/api-keys/introduction)
3. 先在受控环境开启 `XIJIE_ACCOUNT_PASSWORDLESS_EMAIL_ENABLED=true`，并在该环境的运营台启用邮箱。用获准的测试邮箱从 App 发起登录，检查收件人看到的发件地址、当前界面语言、验证码和登录结果，再按当前运营策略发布。邮件服务已接收请求与用户收件箱实际收到邮件是两个独立验收点。核验时不要记录验证码或密钥。

## 升级顺序

1. 读取当前策略版本、维护状态、注册范围、可用渠道和员工草稿。备份身份库、运营员工库、网关、服务配置与版本指向，核验可恢复。升级时保留现有维护状态。旧版六项策略新增用户名和邮箱两项，默认均关闭。版本为零时会跟随服务能力，准备密钥前先确保公网入口受控。
2. 在身份服务目录用迁移角色运行现有的 `node dist/migrate.js`，按顺序补齐迁移。独立账号使用 041 和 042，免密邮箱需要 048。048 为既有凭据默认保留密码。按实际部署角色授予增量权限，独立运行的注销任务也要能删除对应凭据和回执。

```sql
GRANT SELECT, INSERT, UPDATE, DELETE ON account_credentials,
  account_email_challenges, account_rate_limits, account_auth_receipts TO xijie_identity_app;
GRANT SELECT, INSERT ON account_login_aliases TO xijie_identity_app;
```

3. 在身份服务私有环境文件配置独立的 `XIJIE_ACCOUNT_SECRET`，使用 32 个随机字节的小写十六进制值。通过密钥管理工具或在受保护的终端用 `openssl rand -hex 32` 生成并单独备份。不得复用运营端策略凭据，禁止下发给 APP、后台页面或写入日志。此密钥用于标识查找、加密与恢复校验，已有账号时不可直接替换或丢弃。
4. 尚未接入邮件服务时省略两种发信配置，保留现有账号入口。选择自有网关时，配置 `XIJIE_ACCOUNT_EMAIL_URL` 和 `XIJIE_ACCOUNT_EMAIL_TOKEN`，使用无账号、查询串和片段的 HTTPS 地址及独立 Bearer 凭据。该网关仍接收四个 JSON 字段 `to`、`purpose`、`code`（六位数字字符串）与 `expiresIn`（600 秒），接收成功返回 2xx。原网关用途为 `register`、`bind`、`recover`。启用免密前，为 `login`、`reauthenticate`、`set-password` 配置投递模板，并用实际收件箱验收。核验过期、重复提交、退信及限流。日志须隐去验证码。已有邮箱账号时保留投递和找回能力。
5. 构建身份服务后，在仓库根目录运行 `node deploy/production/launch.mjs check --config <私有配置路径>`。该静态检查不连接数据库或邮件商。独立发布目录须保留 `backend/runtime/model-execution.mjs` 与 `backend/services/identity` 的相对位置，并确认依赖锁一致。先在候选目录以运行用户导入 `dist/http.js` 与 `dist/account-auth.js`，再用仅监听 127.0.0.1 的备用端口试启动，核对现有策略和可用渠道后再切换。同步升级身份 API、已启用的注销任务、客户端网页与运营服务及静态资源，核对 systemd 的工作目录覆盖项。运营服务沿用独立的 `XIJIE_LOGIN_POLICY_TOKEN`，启动时会创建员工草稿表。详见[运营接入说明](../operations/ROLLOUT.md)。
6. 对使用精确放行规则的网关，检查优先级高于代理的拦截规则。允许身份服务处理 `/v1/auth/account/` 下的 register、login、recover、change、reauthenticate，启用邮箱时再开放 email-code、bind-code、bind。免密流程还需 email-login、email-create、email-link、email-reauth-code、email-reauthenticate、email-set-code、email-set-password。保留 providers、password-policy、sessions、accounts 和条款入口。验证设备会话的 GET 和 DELETE、同源 Cookie、幂等键及身份请求头均能通过。保持内部策略接口和未启用渠道的回调隔离。
7. 先在受控环境用新版网页、Android 和 iOS 核对预览与实际入口。新版通过 `X-Xijie-Login-Version: 2` 声明能力，旧客户端不展示新增渠道。平台头只用于投放。已有老用户时保留兼容入口或先完成升级。后台先保存草稿，核对三端、默认方式、维护与注册范围，再单独发布。发布后重新读取生效版本。

## 验收与回退

- 确认未接入的渠道可编辑和保存，启用发布被拦截。只读员工不能操作。旧草稿不能覆盖新版本。
- 用一个浏览器注册并保存恢复码，另一独立会话登录，核对相同账号、不同会话与条款记录。验证限流、恢复码仅能使用一次、改密后旧设备失效，以及访客导入取消与重试。验收范围还应包含真实手机、网络中断与应用重启。
- 新增用户前可以恢复原有程序版本和配置，保留迁移数据。已有新账号后，优先暂停新注册并保留已验证的登录和找回路径。禁止直接切回不认识独立账号的旧服务或直接还原旧库。策略回退需通过现有账号保护检查，回退后复查用户可登录、版本与审计记录。
- 若要回退至仅认识手工排序的身份服务，先在新版运营后台切回原排序并验证生效。如果已有仅靠邮箱验证码登录的用户，保留免密服务、邮件模板和兼容的客户端入口；暂停拉新可使用注册开关。
- 正式开放前单独验收隐私政策、注销及恢复演练。升级文件和本地验收记录不代表公网已切换。
