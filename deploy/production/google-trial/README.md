# Google 登录受邀安卓试验站归档

**本目录已归档。** Google Play 内部测试沿用 [Elynear 主包](../../../docs/play-handoff.md) `app.elysium.xijie` 和主域 `https://app.reunion.chat`。主站通过自己的身份服务和登录策略配置 Google，构建和部署无需访问试验域。[早期 USB 内测包](../android-internal/README.md)只用于追溯旧版本。

本目录留作历史核查。旧试验包 `app.elysium.xijie.googletrial`、两个试验域、账号、数据库、会话和签名均独立。保留原试验资料、数据卷和备份，主站升级不迁移这些记录、不清除旧应用数据，也不需要重新开放试验站。

<details>
<summary>历史部署记录，仅供核查旧环境</summary>

APP 使用 `trial.reunion.chat`，身份提供方使用 `auth-trial.reunion.chat`。两个域名的 A 记录指向试验入口。现有 Google Web OAuth 客户端需要增加一行重定向 URI `https://auth-trial.reunion.chat/callback/elynear-google`，保留原回调。Google Cloud 中的测试用户设置须允许实际验收账号。

两个 PostgreSQL 容器、数据卷、Logto tenant、OIDC 应用与密钥、西界账号盲索引密钥、会话和 APK 包名均独立。Google 原 Web 客户端凭据经标准输入送入试验 Logto。安装脚本需要 Linux、Python 3、Podman、已安装的脱敏 Logto 1.46.0 及 PostgreSQL 17 镜像。Identity 需要 Node 22.12+ 和对应 lockfile 的 Linux 生产依赖。外层 Caddy 终结公信 HTTPS。

## Android 系统账号选择

在原 Web 客户端的 Google Cloud 项目中另建 Android OAuth 客户端。登记包名 `app.elysium.xijie.googletrial` 和内测 APK 签名的 SHA-1。用 `apksigner verify --print-certs` 对照签名。正式包及 Play App Signing 证书应分开登记，不复用内测包的签名。

试验站 Identity 环境中同时配置公开 ID `OIDC_GOOGLE_WEB_CLIENT_ID` 和 `OIDC_GOOGLE_ANDROID_CLIENT_ID`。前者必须与内测包内的 Web ID 一致。两项均为空时保留浏览器路径。启用前先运行迁移 050，更新内测站 POST 路由和前端。使用 `python3 verify.py --require-android` 检查原生请求、无效凭据拒绝和浏览器备用路径。此检查不会登录真实 Google 账号。

原生普通登录及切换账号使用 Credential Manager，绑定及敏感操作的重新验证继续经过 Logto。验收时先用受邀账号经浏览器登录，记下西界账号，再退出并用系统面板选择同一账号。确认西界账号不变、冷启动仍已登录、关闭面板不弹浏览器、未受邀账号不能登录。另用全新受邀账号按相反顺序验证。仅当两端都有相应配置时才启用原生入口。其他 Android 构建可用 `-PxijieGoogleWebClientId` 提供公开 Web ID，客户端不接收密钥。

## 构建与安装

1. 在 `backend/services/identity` 构建当前源码，以 Android 包使用的 service-mode 前端目录生成归档。归档包含编译后的 Identity、迁移、依赖锁、运营脚本及前端。文件生成后记录 SHA-256。

   ```sh
   python deploy/production/google-trial/package.py --web PATH_TO_MATCHING_WEB_BUILD --output /path/to/google-trial.tar.gz
   ```

2. 核对归档摘要，解压到全新版本目录。在解压出的 `backend/services/identity` 执行 `pnpm install --prod --frozen-lockfile`，核对 Linux 依赖。使 `/srv/elynear-google-trial/current` 指向版本目录，`/srv/elynear-google-trial/web` 指向 `current/web`。静态目录须允许 Caddy 读取，发布代码须允许 systemd DynamicUser 读取。

3. 以运维账号执行下列命令。Google 原始 Web JSON 由操作者安全输入。服务器上可以把只读文件或受保护的标准输入管道作为来源，脚本只录入 `client_id` 和 `client_secret`。首次建立试验专用密钥，重复准备时保留原密钥。输入的 Google 邮箱须为已同意参与的账号。

   ```sh
   cd /srv/elynear-google-trial/current/deploy
   python3 provision.py prepare --email INVITED_GOOGLE_EMAIL
   python3 provision.py provision --logto-image localhost/elynear-logto:1.46.0-75ee927 --db-image docker.io/library/postgres:17-alpine < "$PRIVATE_GOOGLE_WEB_CLIENT_JSON"
   ```

4. 把 `Caddyfile.trial` 的两个专用站点导入实际公网入口，校验完整 Caddy 配置后 reload。需要公网 443，自动证书验证按既有入口配置。PostgreSQL 以及中间服务端口只监听回环或容器网络。先从服务器访问 `https://auth-trial.reunion.chat/oidc/.well-known/openid-configuration`，确认 issuer 和 endpoint 都是试验域的 HTTPS 地址，再启动 Identity。

   ```sh
   install -m 0644 elynear-google-trial-identity.service /etc/systemd/system/
   systemctl daemon-reload
   systemctl enable --now elynear-google-trial-identity.service
   python3 verify.py
   ```

   `verify.py` 建立一条无账号的临时 native attempt，由试验 Logto 生成真实格式的 Google 授权 URL，随后通过 Logto 的取消流程返回手机回调。它验证 Google 是 Android 唯一可登录渠道、匿名注册和账号接口封闭、取消无会话及签名关联文件，仅访问两个试验域。失败会返回非零。公网实际选中 Google 账号、同意、回到指定 APK、创建或复用同一账号，以及未入名单的拒绝，仍需单独在真实账号上核对。

## 历史数据

旧名单限制仅在试验环境内签发西界账号、绑定和会话之前生效。试验站没有启用依赖六个业务服务的数据权利 worker。测试者的单独删除请求走公开受理渠道，由运营方在隔离库处理并回执。

</details>
