# 西界小程序

在微信开发者工具导入本目录即可查看本机手记。默认是游客项目，填写、明确保存、返回续写、检索、阅读、删除和存储失败提示均在小程序页面内完成。正文不需要网络、手机号、相册或麦克风权限。用户主动保存的本机手记与账号记录分别标识。

正式主体使用自己的微信 AppID。以下命令在 `mobile/.tmp/` 下生成新的导入目录，不会上传、提交审核或改动源工程。

```sh
node mobile/miniapp/prepare.mjs <微信AppID>
node mobile/miniapp/prepare.mjs <微信AppID> <已核准的西界HTTPS业务域名>
```

只传 AppID 会生成仅本机手记的版本。第二种构建会增加「进入西界账号空间」。该域须部署同版本的服务模式前端和真实 `/v1` 服务，支持直接打开 `/mini/records`，已用小程序主体在后台配置为业务域名，并在计划发布的宿主完成核验。微信个人类型暂不能使用 web-view。[微信 web-view](https://developers.weixin.qq.com/miniprogram/dev/component/web-view.html)

在账号空间使用西界本人的短信或密码登录，保存后从同一西界账号的私人空间找回。本机已有的手记不会被自动复制给后来登录的账号。拟人化 AI、付款、下载引导不在本版本的菜单中。

QQ 路线使用已上线的同一微信小程序。取得上线包后，在 Android 和 iPhone QQ 各自从实际入口打开，检查宿主支持的网页容器、登录、拒绝与取消、跨机找回以及切号隔离。微信或浏览器的通过记录不替代 QQ 测试。[QQ 开放平台](https://q.qq.com/#/)

运行本机逻辑回归用 `node --test mobile/miniapp/test/journal.test.cjs`。运行后还要在两种手机微信和两种手机 QQ 上从界面走一遍，保留 AppID、构建版本、客户端版本、实际入口和测试账号的脱敏记录。
