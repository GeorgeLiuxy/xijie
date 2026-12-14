# 西界 Android 主站内测版登录

日常内测使用 [主包构建脚本](../../../mobile/build-internal.py) 生成 `app.elysium.figma.dev`，连接 `https://app.reunion.chat`。版本号和全球版的 Google Web 客户端 ID 来自 `mobile/android/internal-version.json`。主站使用自己的身份服务和登录策略。旧试验站已归档，保留原有数据，日常构建无需试验包、试验域或受邀名单。

## 登录渠道

浏览器登录通过主站 `/v1/auth/callback` 回到身份服务，再转到 `/native-auth/complete`。用户点「返回西界」后，内测包和身份服务核验发起登录的记录、凭证和有效期。页面本身不会建立会话。

按 [社交登录配置示例](../social-login.env.example) 配置身份服务。开放 Google 浏览器登录需同时开启 `OIDC_GOOGLE_ENABLED` 和 `OIDC_NATIVE_HANDOFF_ENABLED`，并在主站登录策略中提供该渠道。主站不设置 `XIJIE_GOOGLE_TRIAL_ALLOWED_EMAILS`，也不要将它设为空字符串。

全球版如需 Android 系统账号选择器，先完成以下核对。

1. 用 `apksigner verify --print-certs` 检查实际内测 APK。Google Cloud 的 Android OAuth 客户端须与包名 `app.elysium.figma.dev` 和实际签名证书的 SHA-1 一致。
2. Web 和 Android OAuth 客户端应是同一 Google Cloud 项目下的两个不同客户端，Web ID 应与主包的 `googleWebClientId` 一致。核对后再同时配置 `OIDC_GOOGLE_WEB_CLIENT_ID` 和 `OIDC_GOOGLE_ANDROID_CLIENT_ID`。任一未确认时两项都留作注释，继续使用浏览器流程。
3. 系统账号选择器用于普通登录与切换账号。绑定和敏感操作重新验证仍需浏览器回跳。验证同一账号通过两种方式登录后仍能看到同一份资料。内地版不内置 Google Web ID。

## 部署浏览器回跳页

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
```

## 上线后复核

在本目录运行以下命令，传入主站 Logto 的公开应用 ID。脚本使用全新的匿名会话，检查 V1 安卓策略、主站回调页面、Google 授权地址和取消后的未登录状态。它会在主站创建短期登录请求，在跳转到 Google 前取消，不读本机浏览器的 Cookie。仅在允许访问主站时执行。

```bash
python3 -B verify.py --client "$MAIN_LOGTO_APP_ID"
```

启用系统账号选择器之后，加上 `--require-android`，额外检查原生挑战和无效凭证被拒绝。该步骤仍不能证明 Google 已为具体包名和证书授权。登录策略、条款或页面变化后，先核对预期和页面摘要再运行。

实际账号验收另需覆盖从应用发起、取消、确认、回到同一次登录和票据过期。避免保存含回调参数的截图和日志。

切换到正式包时移除内测导入，新版本网页目录不再发布内测回跳页。该回调没有渠道字段，同一站点不能用这页判断应返回哪个包。正式包继续按 `android-links.mjs` 校验自身证书，正式 App Links 关联中不得添加内测或调试证书。
