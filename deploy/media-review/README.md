# 私有图片人工审核

当前图片审核不连接第三方、不调用生成模型。四种真实图片用途（人物照片、私人动态、聊天单图、礼物留影）在 Media 内统一隔离：解码、规范化后进入人工审核，只有精确字节通过审核才能绑定来源、正常读取或提供给聊天看图任务。视频尚无正式上传与审核链路，`video/*` 继续拒绝；人物原声属于独立音频流程，不在本片审核范围。

## 配置与上线

先准备并核验新构建，在维护窗口停止旧 Media API／Worker，备份后应用 Media 新增迁移 `006_media_moderation.sql`，以及 Identity `036_media_safety_notice.sql`。再部署对应前端、Identity 与新 Media API／Worker，核验审核门禁后恢复入口。旧版本不理解审核状态，不能与新版本混跑；仅应用迁移不等于审核已生效。旧迁移不得重写。普通账号不会因为部署自动获得新的用途许可。

在 Media API 与 Worker 的私有配置中一致设置：

```dotenv
MEDIA_REVIEW_MODE=manual
MEDIA_REVIEW_POLICY_VERSION=manual-images-v1
MEDIA_REVIEW_OPERATOR_ID=media-reviewer
MEDIA_REVIEW_OPERATOR_TOKEN=
```

令牌由操作者生成独立的 32 字节随机秘密，以 64 位十六进制保存，不能复用任何服务令牌或读图密钥。生产未显式配置时默认要求人工审核；生产禁止 `disabled`，缺少审核凭据会拒绝启动。开发环境可显式选择 `disabled`，它只保留原有字节处理流程，不能作为内容审核验收。

现阶段只有 `manual`／开发 `disabled` 两种接入配置，没有假装运行的自动审核商。以后接入审核供应商必须补适配器、地区及数据处理告知、结果验证、超时转待审与真实验收。不能只更换一个地址后向外发送私人图片，也不能将普通聊天模型的判断当成审核服务已接通。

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

- 未审图片返回 `verifying`／`MEDIA_REVIEW_PENDING`。待审按提交时间从早到晚处理。拒绝返回 `CONTENT_REJECTED`，不自动重新上传。只有经过批准、转码、权限与来源复核的成品才可读取。
- 上线时先更新 Media，再运行 People 迁移（含 `012_person_photo_updates.sql`）并更新 People，最后更新客户端。旧客户端保留原绑定契约。新版人物照片可显式请求 `allowPending`，People 记录整组选图和授权版本，允许先预览并确认文字。即使应用关闭，People 也会继续核对，全部通过后按顺序生效。替换、取消、撤权、人物删除和账号注销阻止旧任务生效。仅 Media 执行裁决和文件清理。
- 私聊照片、赠礼留影和动态配图在客户端核对待审结果，保留来源和原请求编号。不得把照片已上传当作消息已发出。发送结果不明时先核对原操作，禁止盲目重放。
- 旧 `ready` 图片不默认通过。读取、绑定及 Worker 巡检会为其精确成品建立补审单；审核独立于内容版本，不破坏合法来源引用。旧读图凭据不能绕过当前策略。
- 审核证据保存在同一私有对象存储，绝不产生公开 S3 URL。拒绝、下架和删号使用已有持久清理任务；账号围栏优先于迟到审批。
- 资料导出包含全部媒体状态和审核结果。图片字节维持现有已完成成品范围；待审原始输入不作为已完成成品打包，审核完成后可重新导出。拒绝／已清理内容保留其真实状态，不伪造图片字节。
- 新审核表纳入注销擦除；恢复副本保留历史决定但隔离全部审核单，不自动放行、审批或向外发送内容。

人工审核会限制上传吞吐；应安排明确处理人、响应时限和用户申诉渠道。这个工具是受控运维入口，尚不是可公开访问的审核管理网页。
