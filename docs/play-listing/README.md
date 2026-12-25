# 西界 · Google Play 首发资料

打开[双语离线预览](index.html)切换语言。横向浏览手机截图，点击后可滑动或按左右方向键翻页。页面不请求外部资源。此页用于核对文案和素材，具体排版由 Google Play 决定。

首发以一首没唱完的歌串起七个真实界面。阿澄听过这首歌，最后一句却被渡船的汽笛盖住了。人物、往事、照片配文和书信使用同一套双语虚构样例。对话为手写示例，不用作模型效果证据。

面向新加坡成年人，按免费首发、虚构人物和故事撰写。当前主站的文字与照片等用途仍限定测试资料。若变更可用范围，应先核对授权正文、应用内提示和服务能力，再调整两份完整介绍。商店资料不承诺真实人物重现、专业健康服务、通知送达或付费功能。

## 1.0.4 提交前还需核对五处

2026 年 12 月 25 日只读检查 Play 草稿。两种语言各有七张手机图。核对了文件名、顺序和尺寸，并打开两种语言的第 4 张核对内容。草稿仍展示明早回信和已开启的 AI 选项。尚未保存任何线上变更。

| 待改位置 | 依据与材料 |
| --- | --- |
| 英文完整介绍、中文简短说明及完整介绍 | 改为[英文](en-US/full.txt)、[中文简述](zh-CN/short.txt)及[中文](zh-CN/full.txt)版本，保留人物、渡船和信件故事。避免承诺回信时间，写清虚构素材和人工审核范围。 |
| 英文和中文第 4 张图 | [英文](en-US/04-letter.png)和[中文](zh-CN/04-letter.png)构图参考展示只保存原信。1.0.4 [写信页](../../frontend/src/person.tsx)新增了原信和已读状态的用途提示，这两张本地参考图尚未包含。提交前用同一次 Play 安装和虚构资料重拍，确保开关关闭，提示及保存按钮清晰可见。 |

本地校验已覆盖 14 张截图、两张宣传图、图标、双语字段和离线预览。其余截图仍需在设备上逐项复查。未完成的商店设置及测试资格见[上线核对表](../play-readiness.md)。

## 控制台填报

以下路径相对于本目录。英语使用 [en-US](en-US)，简体中文使用 [zh-CN](zh-CN)。Google Play 的[商店字段说明](https://support.google.com/googleplay/android-developer/answer/9859152?hl=en)与[素材要求](https://support.google.com/googleplay/android-developer/answer/9866151?hl=en)可供核对。

| 字段 | 文件 |
| --- | --- |
| 应用图标 | 共用 [icon.png](icon.png)，512 × 512，32 位 PNG |
| 名称、简短说明、完整介绍 | 各语言目录的 `title.txt`、`short.txt`、`full.txt` |
| 宣传图 | 各语言目录的 `feature.png`，1024 × 500，24 位 PNG |
| 手机截图 | 各语言目录按 01 至 07 顺序选聊天、渡口、记忆、信件、空间、重要日子、星图，1080 × 1920，24 位 PNG |
| 无障碍替代文字 | 各语言目录的 `alt.json` 以文件名对应文字 |
| 版本说明 | 各语言目录的 `release.txt` |
| 审核访问说明 | 仅供审核的 [app-access-en.txt](app-access-en.txt)，不得用于公开介绍 |

## 发布前核实

1. 核对[登录审核要求](https://support.google.com/googleplay/android-developer/answer/15748846?hl=en)。用独立的合成测试账号验证英文登录入口、完整功能及不同地区的可用性。账号需要可重复登录，无需用户本人提供验证码。在「Chats」留一个虚构联系人，用于验证 AI 回复与举报。账号信息仅填入 Play Console 的专用字段。本目录没有任何登入凭据或线上测试账号。
2. 核对正式版「Me → Privacy & AI」和「Me → Manage account → Delete account」与[英文隐私政策](https://app.reunion.chat/v1/policies/privacy?locale=en)、[英文注销入口](https://app.reunion.chat/v1/policies/delete-account?locale=en)能否完成相应流程。不要误删审核账号。另用专门的测试账号验收完整注销。
3. 使用本地正式服务模式构建的网页，以 Chromium 的 Android 布局拍摄。聊天和记忆使用 360 × 640 视口、3 倍像素密度，其他界面使用 432 × 768 视口、2.5 倍像素密度。脚本仅提供虚构数据并通过界面操作，禁用外部请求，不接触真实用户、个人设备会话或第三方模型。完整原始界面等比排入截图，顶部为商店标题。上线前请对照 Play 版实机复查，另行测试登录、授权和实际可用性。
4. 商店图标沿用[玻璃蝶](../../frontend/src/brand/glass.png)和[双手剪影](../../frontend/src/auth/auth-launch-mask.svg)，配深蓝背景。只更新商店素材，现有包内桌面图标不变。双语横幅在[排版文件](feature.html)中使用[渡船插画](crossing.png)。首发授权范围仅含图标、各语言的宣传图、手机截图和标题与介绍。插画源图、版本说明及审核访问指引均不属于这批上传内容。
5. 渡船插画使用内置 imagegen 生成，[生成说明](art-direction.md)记录完整提示。界面和场景来自项目，文案与示例使用 AI 辅助创作。按 [AI 素材申报说明](https://support.google.com/googleplay/android-developer/answer/17262077?hl=en)及控制台提示核对。正式推广前应确认应用场景和素材对外展示的权利。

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

如只改了标题或合成样式，已有 `.tmp/play-listing/screens` 原始截图时可用 `--compose` 快速复排。最后一条命令只读取文件，校验 PNG 尺寸、颜色通道、体积与分块完整性，核对文案长度、替代文字和预览同步情况。控制台提交、发布资格及最终审核均须另行确认。
