# 受管文字服务的回信与独立生活

两项能力默认关闭。仅在运营明确批准对应用途、账号范围、每日预算及数据处理范围后启用。私聊、回信和独立生活共同占用同一份每账号与全站的每日模型请求次数。任务失败或重试也可能产生费用。回信仅使用获准的原信、人物及虚拟世界资料。独立生活另需完整 AI 文字、世界行为及独立生活授权，可能使用获准的珍藏和虚拟经历。仅授权私聊不能启用独立生活。

## 上线顺序

1. 先确认已部署现行 Identity、Conversations 数据库迁移及受管文字服务。此改动没有新增迁移。保持通用会话 worker 关闭，避免两个消费者同时领取同一队列。更新共享的 `backend/runtime/`、Identity API、Conversations API、文字 worker 与网页，并安装更新的 `elynear-text-worker.service`。将服务的工作目录改为实际发布路径。保留项目已有的推送和文字服务配置。
2. 保持 `/etc/elynear/text/companions.env` 缺省。核验未启用时要求立即或预约回信会保留可编辑草稿，只保存原信仍可用。独立生活无法新开，已开计划仍可关闭。缺少生产模型授权也不接受新的生成请求。
3. 在[运营中心](../operations/README.md)核对当前生效的名单与上限，建议先用一个已获同意的合成账号。由有权读取心跳的运维人员在服务器运行下面的命令，只取本次发布 UUID，不输出账号列表、密钥或工单信息。

   ```sh
   node -p "JSON.parse(require('node:fs').readFileSync('/run/elynear-text/policy/live.json','utf8')).revision"
   ```

4. 在仅 root 可读写的 `/etc/elynear/text/companions.env` 中仅填写已获批准的行，将占位内容替换成上一步的 UUID。不要添加模型密钥或通用模型开关。更新 systemd 单元后执行 `systemctl daemon-reload` 和 `systemctl restart elynear-text-worker.service`。只需重启一次。

   ```ini
   ELYNEAR_LETTER_REPLY_REVISION=<已批准回信的当前发布UUID>
   ELYNEAR_OFFLINE_LIFE_REVISION=<已批准独立生活的当前发布UUID>
   ```

5. 核验心跳中的 `letterReplyRevision` 或 `offlineLifeRevision` 与 `revision` 一致。经授权的合成账号须实际收到一次即时回信与一次指定时区早上 08:00 的回信。独立生活到点后检查单次运行记录，模型允许本次无新事件。检查未授权账号未发起请求，同一个请求重放不会生成第二封信，且模型用量记入原有限额。真实测试会产生模型费用，需另行获准。

## 暂停与回退

移除相应行并重启文字 worker 即可单独停用。紧急时在运营中心暂停整个文字对话。重新发布会生成新 UUID，旧批准自动失效。超过 20 秒的心跳或不一致的发布 UUID 不可授权调用。已交给模型的请求仍可能产生费用。停用期间先前已接受的预约可能仍显示等待。恢复同一次发布可以继续处理，切换到新发布后不会把旧任务补发给模型。原信和已完成的生活记录保留。回退代码前先撤掉两项配置，确认无正在执行的任务，再回退成套服务。

## 回信举报与可见性

启用前须在已配置审核服务的站点使用合成回信验收「举报回信」。举报目标为 `message`，审核源类型为 `letter_reply`。应只看到回信证据，核对限制后用户仍可读原信，回信不再出现在信匣、未读提醒或导出内容中。

可见性决定保存在 `conversation_commands` 的 `letter.reply.restrict` 记录中，按账号及回信 ID 隔离并随账号擦除。原始生成记录保留，用于核对审核结果和已读序列。恢复备份时一并恢复这些记录。已有限制决定的站点应保留支持该过滤逻辑的 Conversations API 和导出服务，避免回退旧版后重新展示被隐藏的回信。
