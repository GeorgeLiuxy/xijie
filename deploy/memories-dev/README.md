# K04 珍藏与重读本机联调

## 保存后立即追问

私聊发送成功后，Conversations 已提交用户原话和受理事件。People 保存当前人物的文字资料和版本。用户确认导入的 TXT 或 JSON 则在 Memories 的同一事务内写入该人物的珍藏并生成导入回执。下一轮对话按当前账号、人物、授权和来源版本读取这些数据。近期原话和人物档案可直接作为回复上下文。已导入的长文可按问题取出包含命中内容的原文片段，每条最多 1,200 个字符。用户更正资料后按新版本读取，删除后相应来源失效。

自动长期记忆是异步生成、有出处的条目。是否提炼取决于用途授权、开放范围、预算和内容；聊天受理或材料导入回执仅证明对应原文已保存。将 `XIJIE_TEST_DATABASE_URL` 指向隔离 PostgreSQL，构建 People、Conversations 和 Memories 后，可从仓库根目录执行 `node --test deploy/memories-dev/realtime-knowledge.test.mjs deploy/conversations-dev/profile-continuity.test.mjs`，覆盖保存、修改、删除、立即追问和模型输入边界。

## 公网内测的自动长期记忆

主管理员打开运营后台 **AI 对话 → 自动长期记忆**，配置提炼专用密钥、模型、开放范围、每人每日次数和每日总次数。「指定账号试用」支持填写 1 至 50 个西界账号 UUID。「向所有已授权用户开放」按当前授权自动纳入符合条件的账号。切回指定账号时可核对和修改上次的名单。保存配置会暂停提炼，点击「开启提炼」并确认后生效。旧配置沿用指定账号模式。

两种模式都要求账号状态正常，且用户已授权故事存储、文字与自动记忆处理及实际模型执行。只处理本轮启用后的新来源。用户可从人物资料的记忆页查看来源、纠正、停用或遗忘。每日预算按调用次数计，北京时间每天 08:00 重置，切换范围沿用当天已用次数。实际费用取决于模型和 token 用量。密钥保存在提炼进程的加密存储中。

**试用验收**。试用者可以选一件愿意记录、之后还会谈起的事，例如正在等摄影比赛结果。第二天换一种说法再聊，一周后告知结果，观察 TA 能否接续这件事并接受变化。再纠正或遗忘一条记忆，检查后续回答是否引用旧信息。涉及个人体验的反馈由参与者自愿提供。

**记忆回访**每小时汇总本次启用后成功进行扩展授权对话的人数，以及间隔满 24 小时和 7 天再次对话的人数。指定模式统计名单内账号，全量模式按 Identity 返回的当前有效授权账号分页汇总。在相应回访中，成功回复的输入包含达到同样年龄的自动聊天记忆时，该账号计入引用人数。每项按账号去重。统计只包含人数和更新时间。修改配置并再次开启后开始新一轮统计。体验质量需结合参与者反馈判断。

**部署依赖**。Identity 运行 047 迁移并使用 `ELYNEAR_MEMORY_POLICY_FILE` 读取工作进程定期刷新的已启用名单。托管 Worker 由 `elynear-memory-worker.service` 启动，运营后台通过 `ELYNEAR_MEMORY_SOCKET` 与其通信。Memories API 使用 `AUTOMATIC_MEMORY_ENABLED=true` 读取有权使用的现有记录。Conversations 的只读观测进程由 `elynear-memory-observation.timer` 调度，运营端通过 `ELYNEAR_MEMORY_OBSERVATION_FILE` 读取同一配置版本的汇总。三个 systemd 样例位于 `deploy/production/`。部署时将 WorkingDirectory 指到各自的已验证发行目录。密钥加密所需的操作系统主密钥和服务端加密配置须按现有保密备份流程配对保管。

## 本机语义检索

语义检索默认关闭。它只对有相应授权的记忆来源补充检索能力，不授予 AI 权限，不启动自动提炼进程。只允许文字私聊的账号继续使用当前授权窗口里的聊天原话。Memories 进程不读取运营后台的文字私聊密钥。

1. 在隔离的 PostgreSQL 16 实例上准备与版本匹配的 pgvector。以管理员身份只在 Memories 数据库中运行 `CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;`，确认 `SELECT extversion FROM pg_extension WHERE extname='vector';` 返回版本。不要把安装扩展的权限授予应用进程。可使用 `pgvector/pgvector:pg16` 创建新的测试实例，不能直接替换正在运行的数据库或数据卷。
2. 按[编码器说明](../../backend/embedding/README.md)准备固定版本的模型并验证，启动仅回环监听的本机服务。宿主机运行 Memories 和编码器需共享可信的网络命名空间。禁止将编码器加入公网反向代理。保留模型来源、哈希和许可信息。
3. 备份数据库并验证恢复环境也具备 pgvector。常规迁移和可选迁移都在 `backend/services/memories` 下执行。先运行 `node node_modules/typescript/bin/tsc -p tsconfig.json`，在迁移进程中设置专用 `DATABASE_URL` 和 `MEMORY_SEMANTIC_ENABLED=true`，再运行 `node dist/migrate.js`。应用到 011 后会额外登记 `semantic/001_person_index.sql`。重复执行检查摘要，不重建已存在的表。
4. 只为 Memories API 设置 `MEMORY_SEMANTIC_ENABLED=true` 后启动。首次检索按原有文字规则返回，后台按账号、人物、来源类型和授权版本补建索引，每批最多 16 条。重启后下次检索会继续补建。缓存只保存向量、来源引用及模型和授权版本，不复制正文。珍藏只编码标题和对话可见的前 1200 字，排除来自共享投稿的条目。整篇珍藏仍可以参加原有文字匹配。
5. 先用虚构账号验证同一人物跨语言检索、撤回、纠正、停用、删除和注销。启用向量测试请将 `XIJIE_TEST_DATABASE_URL` 指向独立测试库，设置 `XIJIE_TEST_PGVECTOR=1` 和 `XIJIE_TEST_ENCODER=1`，运行 `node --test test/semantic.test.mjs`。常规测试不下载模型、不要求生产凭据。自动提炼仍须独立的模型预算、账号范围和授权，参见下方小批启用步骤。

检索先限定当前账号和人物，再计算精确余弦距离。文字命中优先，语义排序使用相对差距，原文和版本仍由记忆服务复核。编码异常或超时降级到文字检索，授权失败不能借降级扩大读取范围。关闭语义检索时先将 API 开关设为 `false` 并重启，再停编码器。保留已应用的迁移，切勿恢复旧用户数据来回退程序。恢复备份时须先隔离副本、回放最新删除与撤权、丢弃旧派生索引并按有效权限重建，再恢复业务访问。

沿用 Identity、People、Conversations 三个服务与原前端，新增独立记忆数据库和 API：`127.0.0.1:5436`、`127.0.0.1:3104`。容器复用现有开发桥接网络，数据库账号和数据卷独立。

仓库根目录启动数据库：

```powershell
docker compose --project-name xijie-memories-dev --env-file .tmp/memories-dev/compose.env --file deploy/memories-dev/compose.yaml up -d --wait
```

在 `backend/services/memories` 构建并启动：

```powershell
pnpm install --frozen-lockfile
pnpm build
node --env-file=../../../.tmp/memories-dev/server.env dist/migrate.js
node --env-file=../../../.tmp/memories-dev/server.env dist/main.js
```

`compose.env` 配置独立 `XIJIE_MEMORIES_DB_PASSWORD`。API 配置见[服务示例](../../backend/services/memories/.env.example)，本机文件均被 Git 忽略。记忆服务使用自己的 `XIJIE_MEMORIES_SERVICE_TOKEN`，Identity、People、Conversations 的本机配置也需允许此凭据。原有 People/Conversations 服务凭据保持独立，记忆服务另配置 `XIJIE_CONVERSATIONS_SERVICE_TOKEN` 验证聊天上下文读取。修改环境后重启对应进程。

Conversations 增加 `XIJIE_MEMORIES_URL=http://127.0.0.1:3104`；API 与 Worker 均加载更新后的服务配置。模型密钥继续只在现有 Worker 本机文件中，不转给记忆 API 或浏览器。若已启用记忆依赖但服务暂时不可用，回复任务失败并保留已保存消息，不绕过记忆检查。

从根目录启动原前端：

```powershell
$env:VITE_XIJIE_AUTH_MODE = 'service'
$env:XIJIE_IDENTITY_URL = 'http://127.0.0.1:3101'
$env:XIJIE_PEOPLE_URL = 'http://127.0.0.1:3102'
$env:XIJIE_CONVERSATIONS_URL = 'http://127.0.0.1:3103'
$env:XIJIE_MEMORIES_URL = 'http://127.0.0.1:3104'
pnpm dev --host 127.0.0.1 --port 5184
```

前端代理先匹配人物下的记忆路径和 `/v1/search`，其余人物路径仍归 People。内部接口不经前端代理。People 的内部世界目录是全局登记数据，只要求服务凭据；私人账号、人物、记忆和消息仍校验各自范围。

原页面验收路径：聊天气泡「珍藏」→ 原弹层编辑并确认 → 人物资料「记忆」或星图搜索打开同一原文。原文内的记忆操作复用原弹层完成修改和删除。另用独立会话登录同账号，验证正文、版本、删除结果一致；后续聊天读取当前已确认内容，并在写回前复核引用版本。原消息珍藏现后台生成可编辑候选，用户确认后才归档；手写不调用模型。动态回响、会话全文搜索、旧资料导入按后续批次接入。

本轮数据库结构、事务与时间规则对应[实际迁移](../../backend/services/memories/db/001_memories.sql)、[生命周期](../../docs/backend-data-lifecycle.md)和[接口契约](../../docs/backend-api/conversations-memories.md)。本机 Web 验证不替代移动安装版验收。

候选 Worker 在记忆服务目录运行：

```powershell
node --use-env-proxy --env-file=../../../.tmp/memories-dev/server.env --env-file=../../../.tmp/conversations-dev/model.env dist/worker.js
```

此本机命令复用现有已授权模型配置；API 不加载密钥。候选 GEN 请求携带 `?kind=memory_suggestion` 路由到记忆服务，旧聊天 GEN 路由保持。新迁移为 `002_memory_candidates.sql`，不修改已应用的 001。候选未确认前不进入原文、检索或聊天记忆；已采用候选失效时原输入保留，显式选择「按手写保存」才建立新的手写确认操作。


K05 新增 `003_ai_text_processing.sql`，保持 001/002 不变。Identity 先部署新的 `aiTextProcessing` 内部上下文，然后应用本库迁移并重启 API 与 Worker。新候选整理和实际失败重试须显式 AI 授权；已有 ready 候选读取与人工确认、原文重读和手写仍按原存储／人物权限工作。旧任务版本 0 不继承后续许可；本机 allowlist 不能代替同意。

## 自动长期文字记忆的升级与小批启用

此能力沿用原聊天、人物资料与授权浮层，不增加用户逐条确认步骤。人物画像及当前许可下的用户文字消息由 People／Conversations 保留原始事实，Memories 独立记录自动线索、来源与版本。它不增加珍藏数量、不触发珍藏邀请奖励；AI 前文只作语境，自动世界剧情仍未接入。

先保持 `AUTOMATIC_MEMORY_ENABLED=false`，停止自动 Worker，分别在四个服务目录构建，再从仓库根运行原迁移器。迁移器按顺序应用缺少的 SQL 并校验既有文件，不要手工覆盖旧迁移：

| 服务 | 本批增量 |
| --- | --- |
| Identity | `006_automatic_memory_permission.sql`：新用途能力标记、隐私告知 v3、AI 文字政策 v2 |
| People | `006_automatic_memory_sources.sql`：画像来源事件的独立逐条确认 |
| Conversations | `004_automatic_memory_sources.sql`：消息来源／版本核验、事件确认及实际记忆引用字段 |
| Memories | `005_automatic_memories.sql`：四张自动表、状态／来源约束及账号擦除围栏 |

```powershell
node --env-file=.tmp/identity-dev/server.env backend/services/identity/dist/migrate.js
if ($LASTEXITCODE -ne 0) { throw 'Identity migration failed.' }
node --env-file=.tmp/people-dev/server.env backend/services/people/dist/migrate.js
if ($LASTEXITCODE -ne 0) { throw 'People migration failed.' }
node --env-file=.tmp/conversations-dev/server.env backend/services/conversations/dist/migrate.js
if ($LASTEXITCODE -ne 0) { throw 'Conversations migration failed.' }
node --env-file=.tmp/memories-dev/server.env backend/services/memories/dist/migrate.js
if ($LASTEXITCODE -ne 0) { throw 'Memories migration failed.' }
```

迁移后重启四个 API 及原有聊天／候选／数据权利 Worker。由用户在原「隐私与 AI 说明」浮层确认当前告知并明确重新允许 AI；只有当前授权返回 `aiTextProcessing.automaticMemoryAllowed:true` 才具备自动记忆用途。旧版 `allowed:true`、缺失／false 的能力标记和本机 allowlist 均不能代替新授权。旧聊天受理时的 AI 版本不匹配当前版本时不自动回扫，撤权或更换政策不会自动恢复旧任务。

开启前审查指定合成账号的来源待处理量和已有自动任务量。以下只读 SQL 分别在 People／Conversations 的本域数据库执行，替换为明确选定的合成账号 UUID；只统计数量，不读取原文：

```sql
SELECT e.type, count(*) AS pending
FROM outbox_events e
WHERE e.account_id = '<指定合成账号UUID>'::uuid
  AND e.type IN ('PersonConfirmed.v1','PersonUpdated.v1','PersonAccessRevoked.v1',
                 'MessageAccepted.v1','MessageRemoved.v1')
  AND NOT EXISTS (SELECT 1 FROM automatic_memory_event_acks a WHERE a.event_id=e.event_id)
GROUP BY e.type;
```

在 Memories 数据库另查 `SELECT state,count(*) FROM automatic_memory_jobs WHERE account_id='<指定合成账号UUID>'::uuid GROUP BY state;`。从一位新建合成账号、少量新画像／新聊天开始，确认范围后才将本机 Memories `server.env` 的 `AUTOMATIC_MEMORY_ENABLED` 改为 `true` 并重启记忆 API。模型配置中的 `MODEL_ALLOWED_ACCOUNT_IDS` 只列这批明确指定的合成账号；不要把全部账号或积累的历史批量送给供应方。该名单限制来源拉取范围，业务授权仍由 Identity 逐次决定。

在 `backend/services/memories` 另起自动 Worker，沿用独立服务配置与现有模型配置；原候选 `worker.js` 继续独立运行：

```powershell
node --use-env-proxy --env-file=../../../.tmp/memories-dev/server.env --env-file=../../../.tmp/conversations-dev/model.env dist/automatic-worker.js
```

API 不加载模型文件，浏览器不接触模型或服务密钥。自动 Worker 通过源服务的受控接口按当前 allowlist 拉元数据、持久入库后逐条确认，再由 `memory.extract.v1` 调用模型；不是在轮询时把所有历史原文一次交给供应方。部署开关为 false 时不运行自动整理，不能凭开关为 true 推导用户同意。

验证在专用测试数据库内使用随机 schema 与合成资料：

```powershell
# 在本服务目录，先 pnpm build；连接串由操作者在进程环境中提供，不提交到仓库
$env:XIJIE_TEST_DATABASE_URL = '<专用测试数据库连接串>'
node --test test/automatic.test.mjs test/automatic-queue.test.mjs test/automatic-provider.test.mjs test/automatic-audit.test.mjs
```

反例覆盖重复／乱序、超安全整数的消息序号、同毫秒更正、源与上下文移除、旧派发、用途标记缺失、撤权、跨账号／人物、导出失效和在途注销。导出与擦除已包含新增自动表和物理派发；[恢复工具](../recovery/README.md)已扩展自动任务隔离，但生产恢复放行及最新删除回放仍单独验收。上述模块测试不表示原页面与真实提供方联调或移动安装包已经验收。
