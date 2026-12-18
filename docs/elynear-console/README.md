# Elynear Console · 西界运营中心

[多端运营变更决策表](./operations-matrix.md) · [连接本机服务的首页推荐编辑器](../../deploy/operations/README.md)

下方离线原型用于演示整体界面。首页推荐的实际联调使用独立管理页，原型中的活动不会自动进入服务。

直接用浏览器打开 [index.html](./index.html)。11 个页面和 12 张彼岸全景图均可离线体验。所有人物、收入、成本、审核及审批记录均为示例。操作只改变当前浏览器的原型状态，未连接线上数据库、支付或登录服务。系统设置中可恢复初始示例。

[多客户端设计与接入边界](./client-operations.md) · [客户端与版本](./index.html#versions) · [活动投放](./index.html#campaigns)

## 导航与快捷入口

侧栏保留 6 个入口，原有 11 个页面的链接仍然可用。

- 运营概览可在今日概览与数据分析之间切换。
- 用户管理、彼岸世界、AI 管理和交易管理从侧栏直接进入。原来的「AI 服务」和「订单与退款」仍可按原名搜索。
- 系统管理的顶部标签可切换系统设置、内容审核、运营配置、客户端与版本及系统监控。
- 首页待办和右上角通知均可直达审核、订单复核、活动发布和版本确认。侧栏底部的服务状态可直接打开系统监控。

## 推荐体验

- 在客户端与版本中查看 iOS，定向新建活动，追加 Android 或 Web 后保存，再在预览中切换当前版和缺少展示位的旧版。

- 从首页切换近 7 / 14 / 30 天，选择趋势指标并导出 CSV。
- 在彼岸世界拖动全景、切换昼夜、定位热点，编辑草稿后发布，再回退到先前版本。
- 从待办进入内容审核，查看证据并选择原因。订单复核中切换到模拟财务角色，批准只会进入待执行状态。
- 按 Ctrl K 或 ⌘ K 搜索「退款」「审核」「预算」等关键词，使用浏览器前进和后退切换页面。

## 设计与交付

[Elynear-Console.fig](./Elynear-Console.fig) 为本地 OpenPencil 导出文件，包含 11 个主页面和 7 个操作抽屉。文本按区域分组，复杂外观、底图与图表使用锁定图像，浏览器交互未转换成 Figma 原型连线。可在 Figma 导入副本。文件已经通过导出工具回读，未在 Figma 客户端验证字体替换和像素一致性。

## 命令行复现

在项目依赖已安装的环境中，从本目录运行。检查和画板导出还需要 Python Playwright 及 Chromium。设计导出依赖放在项目忽略的临时目录中。

```powershell
node build.mjs
node build.mjs --check
$work = '../../.tmp/console-preview'
New-Item -ItemType Directory -Force -Path $work | Out-Null
if (!(Test-Path "$work/package.json")) { '{"private":true}' | Set-Content "$work/package.json" -Encoding ascii }
npm install --prefix $work --ignore-scripts --no-audit --no-fund @open-pencil/core@0.18.0 @open-pencil/scene-graph@0.18.0
node build.mjs --check --fig
```

`build.mjs` 将原有品牌与场景素材、Phosphor 图标和样式打包为一个 HTML 文件。图标许可已随页面内嵌。验收脚本使用独立的临时浏览器环境。
