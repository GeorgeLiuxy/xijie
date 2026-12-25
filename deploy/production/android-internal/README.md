# 西界 Android 主站登录与回跳

日常内测使用 [主包构建脚本](../../../mobile/build-internal.py) 生成 `app.elysium.figma.dev`，连接 `https://app.reunion.chat`。版本号和全球版的 Google Web 客户端 ID 来自 `mobile/android/internal-version.json`。主站使用自己的身份服务和登录策略。旧试验站已归档，保留原有数据，日常构建无需试验包、试验域或受邀名单。

## 登录渠道

浏览器登录通过主站 `/v1/auth/callback` 回到身份服务。正式包使用 `/native-auth/complete`，内测包使用 `/native-auth/complete-internal`。两个入口只允许返回各自固定的包名，发给 Android 的 intent 路径都为 `/native-auth/complete`。发起时的 Android WebView 版本标记仅用来选择入口和展示登录方式。凭证、原登录请求和有效期仍由服务端与原应用核验。页面本身不会建立会话。

按 [社交登录配置示例](../social-login.env.example) 配置身份服务。开放 Google 浏览器登录需同时开启 `OIDC_GOOGLE_ENABLED` 和 `OIDC_NATIVE_HANDOFF_ENABLED`，并在主站登录策略中提供该渠道。主站不设置 `XIJIE_GOOGLE_TRIAL_ALLOWED_EMAILS`，也不要将它设为空字符串。

全球版如需 Android 系统账号选择器，先完成以下核对。

1. Google Play 正式包使用 `app.elysium.xijie`。每张 Play 分发证书的 SHA-1 都要在原项目中对应一个 Android OAuth 客户端。核对三张证书的 SHA-256 与[域名关联文件](../play-v1/assetlinks.json)一致。不要把本机上传签名、内测包或旧试验包加入正式清单。
2. `OIDC_GOOGLE_WEB_CLIENT_ID` 与主包的 `googleWebClientId` 一致。将已核实的正式 Android 客户端 ID 以逗号分隔填入 `OIDC_GOOGLE_ANDROID_CLIENT_IDS`，不同时设置旧单值 `OIDC_GOOGLE_ANDROID_CLIENT_ID`。单客户端内测环境可沿用单值配置。关闭原生登录时三项均留空。多客户端模式仅向带 `ElynearRelease/free-v1` 或 `ElynearRelease/play-v1` 标记的全球版 Android 客户端展示系统入口。标记只用于入口和回跳选择，登录仍须验证 Google 凭证。
3. 系统账号选择器用于普通登录与切换账号。绑定和敏感操作重新验证仍需浏览器回跳。验证同一账号通过两种方式登录后仍能看到同一份资料。内地版不内置 Google Web ID。

## 部署浏览器回跳页

先备份并核对[身份库迁移 052](../../../backend/services/identity/db/052_internal_android_return.sql)。确认切换前没有仍在等待授权的浏览器登录请求。身份服务、回跳 HTML 与 Caddy 规则需配套切换。回退时也一起还原，保留兼容旧版服务的新增字段。

1. 将本目录的 `native-return.html` 放在本次发布的 `/srv/elynear/web/<release>/native-return.html`，与 `index.html` 同目录。保留原始 HTML，关闭页面改写和脚本注入。更新内联样式或脚本时同步更新模板中的 CSP 哈希。
2. 在主站公开 `route` 的 SPA 改写之前，按 [Caddyfile.example](../Caddyfile.example) 的注释位置引入 `import android-internal/Caddyfile.return <release>`。导入路径相对当前配置文件。将 `<release>` 换成这次网页发布的目录名，不含路径。发布和回滚都要同时切换首页目录与此参数。入口保留原始主机名，所有上游代理应关闭该回调路径的查询串日志和缓存。
3. `elynear-edge.service` 设置了 `InaccessiblePaths=/srv/elynear/releases`。服务无法直接读取后端发布目录，指向该目录的软链接也不适用。保留服务隔离设置，用服务的挂载命名空间和运行账号检查文件可读性。

## 验收

仓库根目录的本地测试覆盖主站回跳与正式包签名关联。

```sh
node --test deploy/production/android-internal/native-return.test.mjs deploy/production/android-links.test.mjs
```

部署时使用支持 `log_skip` 的 Caddy。以下 Bash 检查需要先将 `RELEASE_DIR` 设为本次版本目录名，将 `CANDIDATE` 设为完整候选配置的绝对路径。检查通过后再按发布流程切换站点。

```bash
set -euo pipefail
web="/srv/elynear/web/${RELEASE_DIR:?}"
pid=$(systemctl show elynear-edge.service -p MainPID --value)
for name in index.html native-return.html; do
  nsenter -t "$pid" -m -- runuser -u ely-edge -- test -r "$web/$name"
done
runuser -u ely-edge -- /usr/bin/caddy validate --adapter caddyfile --config "${CANDIDATE:?}"
```

切换后对照两份文件，回跳请求不带真实票据。两项都应逐字节匹配，以发现回跳路径被首页兜底、静态文件不可读或页面内容被改写等问题。

```bash
curl -fsS --max-time 10 https://app.reunion.chat/ | cmp - "$web/index.html"
curl -fsS --max-time 10 https://app.reunion.chat/native-auth/complete | cmp - "$web/native-return.html"
curl -fsS --max-time 10 https://app.reunion.chat/native-auth/complete-internal | cmp - "$web/native-return.html"
```

## 上线后复核

在本目录运行以下命令，传入主站 Logto 的公开应用 ID。脚本使用全新的匿名会话，检查 V1 安卓策略、主站回调页面、Google 授权地址和取消后的未登录状态。它会在主站创建短期登录请求，在跳转到 Google 前取消，不读本机浏览器的 Cookie。仅在允许访问主站时执行。

```bash
python3 -B verify.py --client "$MAIN_LOGTO_APP_ID"
python3 -B verify.py --client "$MAIN_LOGTO_APP_ID" --internal
```

启用系统账号选择器之后，给第一条命令加上 `--require-android`，额外检查原生挑战和无效凭证被拒绝。默认检查 `free-v1`，检查含 Billing 的包时再加 `--release play-v1`。该步骤仍不能证明 Google 已为具体包名和证书授权。登录策略、条款或页面变化后，先核对预期和页面摘要再运行。

从仓库根目录运行 `node --use-system-ca deploy/production/play-v1/check.mjs` 时，登录项默认只检查免费版。加上 `--include-billing` 可同时检查两个 Play 版本的原生登录入口和内部包的浏览器入口。针对当前虚构素材测试再加 `--closed-test`。计费版允许 Google 或西界账号优先，但策略须让用户直接找到这两项。此项检查不创建订单，也不验证购买能力。最新结果见[验收清单](../../../docs/play-readiness.md)。

实际账号验收另需覆盖从应用发起、取消、确认、回到同一次登录和票据过期。避免保存含回调参数的截图和日志。

发布后执行 `node deploy/production/android-links.mjs verify https://app.reunion.chat --play-v1`。正式 App Links 仅关联 Play 分发证书。保留上述回跳页以支持系统链接未接管的浏览器和仍在使用的内测版。
