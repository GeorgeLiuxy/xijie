# 私人照片直发与可选人工审核

新提交的人物照片、私人动态配图、与虚构人物的私聊单图、礼物留影默认在本账号内直发。本机预览不代表提交成功。服务端继续校验账号、用途授权、文件类型和大小、解码及摘要，移除元数据，规范化后再绑定原来源。其他账号没有读图权限。聊天看图仍要单独授权。未来开放跨账号分享时须引入独立用途和接收方校验，不能复用上述私人用途。视频尚无上传链路，人物原声走独立音频流程。

## 配置与上线

1. 先备份，停旧 Media API 和 Worker，在维护窗口按顺序运行 Media 迁移至 `008_private_delivery.sql`。Identity 至少需要 `036_media_safety_notice.sql` 和 `037_material_policies.sql`。不要修改历史迁移或混跑旧版 Worker。保持历史策略版本及密钥不变。
2. 若当前说明仍要求所有私人照片先审，切换前在受控环境将 `DATABASE_URL` 指向 Identity 数据库，从仓库根运行 `node backend/services/identity/scripts/private-photo-release.mjs check`。逐份核对拟发布的中英文隐私说明、四项照片用途和摘要。脚本只替换已知旧审核段落，保留运营者、联系渠道、资料范围及其他配置。自定义旧段落须另行核对。
3. 发布核对后的版本用 `node backend/services/identity/scripts/private-photo-release.mjs publish <已核对的SHA256>`。新版本会触发现有授权版本校验，用户需要重新确认相关声明和用途。旧决定保留，脚本不代用户授权。仅安装客户端、执行普通数据库迁移或切换同一版声明已覆盖的模式不会发布新声明。
4. 同步部署新 Media API、Worker 和客户端。核对四种新图的本人绑定与读取、跨账号拒绝、旧待审仍不可绑定、关闭看图授权不向模型送图。若需要重新开启人工审核，把 API 与 Worker 的配置同时改为 `manual` 并重启，保留已经分配的照片及其处理方式。

在 Media API 与 Worker 的私有配置中一致设置：

```dotenv
MEDIA_REVIEW_MODE=private
MEDIA_REVIEW_POLICY_VERSION=manual-images-v1
MEDIA_REVIEW_OPERATOR_ID=media-reviewer
MEDIA_REVIEW_OPERATOR_TOKEN=
```

生产默认 `private`。显式设置的 `manual` 继续有效。两种模式均保留旧审核队列及其独立 64 位十六进制令牌，不能复用服务令牌或读图密钥。仅本地开发可用 `disabled`，生产拒绝全局关闭校验。

服务端在首次分配上传对象时记录策略。重试、重启和换模式不会重新判定已有照片。直发图不会创建审核单或伪造批准记录。没有外部审核商，不向第三方送审。

## 审核工具

工具仅连接受控 Media 服务的 `/internal/v1/media-reviews`，这些路径必须继续被公网网关阻断。生产经可信私网 HTTPS 或受保护的本机运维入口访问；普通用户 Cookie 和其它服务令牌均无审核权限。不要把审核秘密放入前端、公开命令行或浏览器存储。

给 CLI 单独准备权限 0600 的私有配置，包含 `MEDIA_REVIEW_ORIGIN`（Media 私有源）和相同的 `MEDIA_REVIEW_OPERATOR_TOKEN`。例如在本机隔离测试时源可以是 `http://127.0.0.1:3106`；真实环境填写自己的私有地址。

```sh
node --env-file=/private/media-review.env deploy/media-review/review.mjs list
node --env-file=/private/media-review.env deploy/media-review/review.mjs evidence CASE_UUID /private/review-image.webp
node --env-file=/private/media-review.env deploy/media-review/review.mjs decide CASE_UUID 1 approve reviewed_safe COMMAND_UUID
node --env-file=/private/media-review.env deploy/media-review/review.mjs decide CASE_UUID 1 reject sexual_content COMMAND_UUID
node --env-file=/private/media-review.env deploy/media-review/review.mjs restrict CASE_UUID 2 confirmed_violation COMMAND_UUID
```

用实际 UUID 替换占位符。`list` 返回每页 20 个审核单和下一页游标；传 `list pending NEXT_CURSOR` 继续读取。在 macOS 或 Linux 的私有目录中下载证据。工具验证 WebP、长度与 SHA-256，只写入不存在的绝对路径，文件权限 0600。Windows 的 POSIX 权限模式无法限制文件访问，工具会在发起证据请求前提示改用 macOS 或 Linux。Windows 仍可查询、决定和下架。仅在必要范围查看，审核后清理本机工作副本；它不会随服务端删号远程删除。

决定携带审核单版本和稳定的 `COMMAND_UUID`。请求结果未知时重用原命令和原参数，不能改一个新命令重试。并发决定只有符合版本的命令能提交；批准不会直接伪造 `ready`，Worker 还要重新核权和检查同一份证据。若同意后发现违规，`restrict` 追加下架审计，保留原批准事实，立即失效正常读取并安排字节清理。

## 生命周期与用户反馈

- 需人工审核的图片在等待时返回 `verifying`／`MEDIA_REVIEW_PENDING`。拒绝返回 `CONTENT_REJECTED`，不自动重新上传。审批通过后仍须核对原始成品字节、权限与来源。
- 上线时先更新 Media，再运行 People 迁移（含 `012_person_photo_updates.sql`）并更新 People，最后更新客户端。旧客户端保留原绑定契约。新版人物照片可显式请求 `allowPending`，People 记录整组选图和授权版本，允许先预览并确认文字。即使应用关闭，People 也会继续核对，全部通过后按顺序生效。替换、取消、撤权、人物删除和账号注销阻止旧任务生效。仅 Media 执行裁决和文件清理。
- 私聊照片、赠礼留影和动态配图在客户端核对待审结果，保留来源和原请求编号。不得把照片已上传当作消息已发出。发送结果不明时先核对原操作，禁止盲目重放。
- 旧 `ready` 图片不默认通过。读取、绑定及 Worker 巡检会为其精确成品建立补审单；审核独立于内容版本，不破坏合法来源引用。旧读图凭据不能绕过当前策略。
- 审核证据保存在同一私有对象存储，绝不产生公开 S3 URL。拒绝、下架和删号使用已有持久清理任务；账号围栏优先于迟到审批。
- 资料导出包含全部媒体状态和审核结果。图片字节维持现有已完成成品范围；待审原始输入不作为已完成成品打包，审核完成后可重新导出。拒绝／已清理内容保留其真实状态，不伪造图片字节。
- 恢复副本隔离所有审核单和直发图，保留历史状态和原始来源。隔离中的直发图片不能读取、导出字节、重新发起上传或自动进入人工审核。

人工审核会限制上传吞吐；应安排明确处理人、响应时限和用户申诉渠道。这个工具是受控运维入口，尚不是可公开访问的审核管理网页。
