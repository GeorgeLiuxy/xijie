# 西界 v9 隐私披露（保留合成资料范围）

2026 年 12 月 18 日已按本稿发布第 9 版。四项资料用途仍为 `synthetic_only`，照片仍需人工审核。请用[交接说明](../../../docs/play-handoff.md)中的只读命令核对现网。下文记录从[第 8 版](../../operations/ROLLOUT.md)生成候选和切换的历史过程，请勿重复发布或套用同目录的另一套候选。

## 需要审阅的变化

| 项目 | 候选内容 |
| --- | --- |
| Google 登录 | 说明 Google 返回的账号标识、经验证的邮箱和登录关联用途。登录不会授予 AI 处理权限，也不会自动开启通知。 |
| Android 消息通知 | 说明主动开启、安装标识、推送令牌、免打扰偏好和投递状态。发给 FCM 的提醒包含绑定和投递编号，不含聊天正文、人物姓名或照片。补充在应用内关闭通知、解绑和清理记录的说明。 |
| 照片 | 原发布工具的 `manual` 段落补充本地预览说明，保留人工审核和 AI 看图单独授权。 |
| 其他用途 | 保留内测、虚构人物、合成资料和未开放真实支付的表述。保留原有联系渠道、统计选择、备份与注销说明。 |

[生成器](privacy-synthetic.mjs)顶部收录中英文新增段落。依据包括[登录验证](../../../backend/services/identity/src/google-android.ts)、[通知入口](../../../frontend/src/mobile/ChatPushPanel.tsx)、[发送字段](../../../backend/services/conversations/src/fcm.ts)、[解绑](../../../backend/services/conversations/src/chat-push.ts)、[到期清理](../../../backend/services/conversations/src/push-worker.ts)及[账号清理](../../../backend/services/conversations/src/data-rights.ts)。

在正式切换前，运营者仍需确认服务商协议、处理地点、实际留存和备份清理安排，以及 AI 服务与支付功能的实际开放状态。本候选保留第 8 版的内测条件，不能据此宣称已完成正式上线或付费版的隐私审查。

## 本地复核

将公开快照存放在 Git 以外或已忽略的当前用户专用目录。快照由下列四份匿名 GET 结果组成，正文从索引的 `privacy_notice` 项读取。使用主站 `https://app.reunion.chat`，无需 Cookie、登录或用户资料。

| 快照文件 | 相对地址 |
| --- | --- |
| `current.zh-CN.json`、`current.en.json` | `/v1/policies/current?locale=zh-CN` 和 `/v1/policies/current?locale=en` |
| `privacy_notice.zh.txt`、`privacy_notice.en.txt` | 上述两项各自的 `documentUrl`，核对同一主站、版本及语言 |

以下命令从仓库根目录执行。测试页面渲染需要已构建的 Identity。未提供快照且默认目录不存在时，涉及快照的测试会跳过。执行验收时明确指定目录，缺少文件会报错。

```powershell
$env:ELYNEAR_PRIVACY_SNAPSHOT = '.tmp/play-v1/privacy-disclosure/snapshot'
node deploy/production/play-v1/privacy-synthetic.mjs check-v8 $env:ELYNEAR_PRIVACY_SNAPSHOT
node --test deploy/production/play-v1/privacy-synthetic.test.mjs
node deploy/production/play-v1/privacy-synthetic.mjs draft $env:ELYNEAR_PRIVACY_SNAPSHOT
```

在 `draft` 命令末尾附加一个尚不存在的目录名，可生成两份全文和 `privacy-synthetic.candidate.json`。只在当前用户专用目录下生成，原文包含公开联系邮箱。使用 Identity 的 `privacy-notice.mjs check` 在本地审阅完整双语正文。候选双语 SHA-256 应为 `82e31f40d870deae85b0aded3c6d38b60d35f9ab1a3f414d98798ceeb0f517b9`。

## 影响与切换

1. 采用此版会使第 8 版确认失效。已有账号使用受影响的功能前需重新确认总声明。AI 文字、照片、包含私人动态的故事存储等授权与原确认编号绑定，用户还需分别重新选择。旧回执仍保留，确认新版总声明不会自动恢复这些授权。见[授权判断](../../../backend/services/identity/src/consent-store.ts)。
2. 取得发布决定后先重新核对第 8 版和四项 `synthetic_only` 版本。按[现有发布流程](../public-privacy.md)只向 Identity 的 `privacy-notice.mjs` 提交经过审阅的配置和摘要。不要执行 `material-policies.mjs publish`。现有 `privacy.candidate.json` 属于个人资料方案，同样以第 8 版为基线。两方案只能选一，另一份必须依据后续实际版本重新审阅。
3. 切换后重新获取四份公开快照，在新目录上运行 `node deploy/production/play-v1/privacy-synthetic.mjs check-v9 <目录>`。核对中英文公开隐私和注销页、授权更新流程及通知状态。此专用校验核对双语总声明正文、联系渠道和四项资料的索引范围及版本。它不会读取账号授权、检查后台实际执行或替代真机验收。
