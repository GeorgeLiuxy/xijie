# 西界 · Google Play 首发资料

打开 [双语离线预览](index.html) 即可比较两套素材。点击图像可以查看原文件，展开下方条目可读完整介绍与版本说明。此页不加载外部资源。

面向新加坡成年人，按免费首发、虚构人物和故事撰写。当前主站的文字与照片等用途仍限定测试资料。若变更可用范围，应先核对授权正文、应用内提示和服务能力，再调整两份完整介绍。商店资料不承诺真实人物重现、专业健康服务、通知送达或付费功能。

## 控制台填报

以下路径相对于本目录。英语使用 [en-US](en-US)，简体中文使用 [zh-CN](zh-CN)。Google Play 的[商店字段说明](https://support.google.com/googleplay/android-developer/answer/9859152?hl=en)与[素材要求](https://support.google.com/googleplay/android-developer/answer/9866151?hl=en)可供核对。

| 字段 | 文件 |
| --- | --- |
| 应用图标 | 共用 [icon.png](icon.png)，512 × 512，32 位 PNG |
| 名称、简短说明、完整介绍 | 各语言目录的 `title.txt`、`short.txt`、`full.txt` |
| 宣传图 | 各语言目录的 `feature.png`，1024 × 500，24 位 PNG |
| 手机截图 | 各语言目录依次选 `01-chat.png`、`02-memory.png`、`03-discover.png`、`04-world.png`，1080 × 1920，24 位 PNG |
| 无障碍替代文字 | 各语言目录的 `alt.json` 以文件名对应文字 |
| 版本说明 | 各语言目录的 `release.txt` |
| 审核访问说明 | 仅供审核的 [app-access-en.txt](app-access-en.txt)，不得用于公开介绍 |

## 发布前核实

1. 核对[登录审核要求](https://support.google.com/googleplay/android-developer/answer/15748846?hl=en)。用独立的合成测试账号验证英文登录入口、完整功能及不同地区的可用性。账号需要可重复登录，无需用户本人提供验证码。在「Chats」留一个虚构联系人，用于验证 AI 回复与举报。账号信息仅填入 Play Console 的专用字段。本目录没有任何登入凭据或线上测试账号。
2. 核对正式版「Me → Privacy & AI」和「Me → Manage account → Delete account」与[英文隐私政策](https://app.reunion.chat/v1/policies/privacy?locale=en)、[英文注销入口](https://app.reunion.chat/v1/policies/delete-account?locale=en)能否完成相应流程。不要误删审核账号。另用专门的测试账号验收完整注销。
3. 此处是本地正式服务模式前端的移动端界面截图。Chromium 使用独立资料、Android 布局、432 × 768 视口和 2.5 倍像素密度。截图从本地合成接口载入数据，禁用外部请求，不使用真实用户、手机会话或第三方模型。通过 Play 测试轨道安装正式包后，逐项核对字形、相机视角、页面、18 岁以上的确认流程及实际可用性。如有差异，用专用合成账号直接重录，避开通知、身份、调试界面与真实人物。截图不能用作 Play 签名包真机验收或模型效果证据。
4. 图标以项目的[玻璃蝶母版](../brand/encounter/app-glass-1024.png)导出。双语宣传图的[排版源稿](feature.html)引用应用自带的[潮汐回廊夜景](../../frontend/public/world-themes/builtin/tide-night.webp)，与第二张图里渡船的故事呼应。没有引用旧图库、私人照片或外部字体文件。截图内的人物、回忆与对话分别来自[记忆书签测试](../../frontend/test/visual/verify_memory_bookmarks.py)及[虚构合唱团评测](../../frontend/test/visual/verify_reply_rhythm.py)。英文对话为本次翻译，人物名按同一套虚构记录统一。
5. 项目内能确认资源来源，尚未见单独的对外营销授权凭证。发布人需确认对母版、内置场景、截图内素材的商店展示及推广使用权。文案和编排使用 AI 辅助，截图含 AI 回复示例。按 [AI 素材申报说明](https://support.google.com/googleplay/android-developer/answer/17262077?hl=en)及控制台当前提示逐项核对。

## 本地生成与校验

从仓库根目录运行，使用已安装的 Node 22.15+、Python 3、Playwright Chromium 和项目依赖。以下命令仅用于本地，建议在独立 PowerShell 会话运行。首次预览写入 `.tmp/play-listing/preview`，去掉 `--inspect` 后才刷新本目录内的图像。

```powershell
$env:VITE_XIJIE_AUTH_MODE='service'
$env:XIJIE_IDENTITY_URL='https://app.reunion.chat'
$env:VITE_XIJIE_MARKET='global'
$env:VITE_XIJIE_WEB_REVISION='play-assets-v1'
$dir=Join-Path $PWD '.tmp/play-listing/web'
node node_modules/vite/bin/vite.js build --mode production --outDir $dir
python -B -X utf8 docs/play-listing/capture.py --inspect
python -B -X utf8 docs/play-listing/capture.py
node docs/play-listing/check.mjs --write
node docs/play-listing/check.mjs
```

最后一条命令只读取文件，校验 PNG 尺寸、颜色通道、体积与分块完整性，核对文案长度、替代文字和预览同步情况。控制台提交、发布资格及最终审核均须另行确认。
