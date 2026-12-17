# 受管语音通话

适用于 Identity 已设置 `ELYNEAR_TEXT_POLICY_FILE` 的部署。文字进程继续只处理文字任务。

## 开通前核对

1. 同步升级 Identity、Conversations 和网页，核对 Identity 027 的独立语音用途、033 的开通提醒、Conversations 015 的通话表以及当前日预算表。保留当前隐私声明和照片策略。用户需要当前隐私声明、文字资料保存、`person_voice_calls`、支持语音的 `production_model_execution` 授权。
2. 核实获准使用的 Realtime 模型、独立的服务端凭据、测试账号范围和预算。语音每次实际尝试占用一次**共享的账号日限额和站点日总额**，共用 `MODEL_MAX_CONCURRENT`，租约 150 秒。失败也可能计次。次数限制无法保证金额上限。不要提高现有限额。
3. 保留 Identity 使用的现行文字心跳路径。有读取权限的运维人员可执行以下只读命令，只输出本次发布 UUID。

   ```sh
   node -p "JSON.parse(require('node:fs').readFileSync('/run/elynear-text/policy/live.json','utf8')).revision"
   ```

## 独立批准后

以下设置仅用于已获明确批准的范围，默认都不启用。按服务分开保存为受限的私有配置，避免与文字进程共用密钥或语音开关。若已有用途清单，保留仍获授权的条目，仅追加 `voice_call`。首次试点建议只指定一个已获授权的测试账号 UUID。

| 服务 | 配置 |
| --- | --- |
| Identity API | 当前 `ELYNEAR_TEXT_POLICY_FILE`、`ELYNEAR_VOICE_CALL_REVISION=<本次批准的发布UUID>`、`VOICE_CALLS_ENABLED=true`、`MODEL_ALLOWED_PURPOSES=voice_call`、`MODEL_ALLOWED_ACCOUNT_IDS=<测试账号UUID>`、`MODEL_EXECUTION_ENABLED=true`、`MODEL_PRODUCTION_APPROVED=true`。此进程无需提供方密钥。 |
| Conversations API | `VOICE_CALLS_ENABLED=true`、`MODEL_ALLOWED_PURPOSES=voice_call`、`MODEL_ALLOWED_ACCOUNT_IDS=<相同测试账号UUID>`、`MODEL_EXECUTION_ENABLED=true`、`MODEL_PRODUCTION_APPROVED=true`。配置已批准的 `VOICE_MODEL`、`VOICE_CALL_MAX_SECONDS`（默认 60 秒，最多 120 秒）、仅服务用户可读的绝对路径 `MODEL_API_KEY_FILE`、生产 HTTPS `XIJIE_IDENTITY_URL` 及匹配的 `XIJIE_CONVERSATIONS_SERVICE_TOKEN`。 |

保留原有文字和记忆进程配置。重启 Identity 和 Conversations API 后，只有同时在当前受管发布、Identity 和 Conversations 允许范围内的账号可以继续。心跳超过 20 秒、发布 UUID 变化、撤销用途或审批都会阻止新的语音连接。重新发布后须另行批准新 UUID。禁止自动复制审批到新版本。

## 验收与停用

- 在已登录、已核准的测试账号内打开「通话」。同源 `GET /v1/call-sessions/capabilities` 携带 `X-Xijie-Expected-Session`，无参数。未开通显示提醒，缺少授权可查看说明。检查不会创建通话、申请麦克风或扣减额度。返回 `ready` 仅代表配置和授权符合要求，实际预算、网络和服务端握手在拨号时另行检查。
- 取得真实测试许可后，用正式域名和手机验证双向音频、静音、打断、取消、挂断、转后台、断网、撤权和超时。核对服务端最终通话时长、未接通时无虚假时长，以及停止后麦克风已释放。保留同源 WebSocket 升级，禁止记录 Cookie、子协议、令牌和音频。实时视频没有对应流或授权，动态照片预览不使用摄像头。
- 停用时关闭两端的 `VOICE_CALLS_ENABLED`，移除 Identity 的语音审批 UUID，恢复测试前的用途清单和账号范围。保留原有 `ELYNEAR_TEXT_POLICY_FILE`。重启相应服务，核实已有通话停止、新请求返回 `unavailable`，并确认文字服务仍在原有范围内工作。
