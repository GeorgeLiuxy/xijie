# 换电脑继续 Google Play 验证

最新进度以[同一安装的验收清单](play-readiness.md)为准。下文单独保留历史签名和升级记录。

## 本地候选 · 1.0.7（20261231）

本轮使用 [iOS 与 Android 本地验收记录](ios-android-parity.md#12-月-30-日本地候选) 中的全球 Play 未签名包。归档目录为 `Elynear-Play-1.0.7-20261231-9571eae4`，AAB 的 SHA-256 为 `9571eae41e6746d5542b35a86834f12afcee73901ae853f64e04a3418276ba30`。尚未签发、上传 Google Play 或更新 Pixel 8。

[48 项体验复核](elynear-1.0.7.md)中尾号为 `315bf383` 的目录保留首轮历史包。两次本地构建使用同一版本号和构建号，复核当前候选时请按完整摘要区分。下方 `mobile/mac-play verify` 沿用已分发的 1.0.6 配置，1.0.7 的复核命令见上方双端验收记录。

## 已分发内测 · 1.0.6（20261230）

[本次构建和复测记录](elynear-1.0.6.md)沿用原 Elynear 内部测试和原包名。Google Play 于 12 月 29 日 15:57 将 1.0.6 分发给内部测试者，15:59 在 Pixel 8 上通过商店原位更新。不要重复上传或把 1.0.5 加回同一批次。1.0.5 发现的问题见[上版真机记录](elynear-1.0.5.md)。以下命令以当前版本的文件摘要为准。

### 核对本地归档

```sh
PLAY_HOME="$HOME/Library/Application Support/Elynear/Android/Play"
KIT="$PLAY_HOME/Candidates/20261230/Elynear-Play-1.0.6-20261230-ea3631cc"
SIGNED_AAB="$PLAY_HOME/Signed/20261230/xijie-20261230-play-signed.aab"
./mobile/mac-play verify --signed "$SIGNED_AAB"
```

预期同时得到 `unsignedKit=VERIFIED`、`uploadSignature=VERIFIED`、`signedEntries=689` 及 `stagedAssetCount=121`。本次用于比对的 APK 未签名，仅 AAB 已签发。工具中的 `CHECK_PLAY_CONSOLE` 提醒核对真实轨道，系统时间不能证明 Google 已收件。

### 分开核对设备和独立分发包

先在 Play 原单人轨道确认实际发布版本。用商店原位更新，保留用户数据。用 `./mobile/mac-play run adb devices -l` 核对当前 Pixel 8 的 `transport_id`，仅在本地将其赋给 `TRANSPORT_ID`。重连后号码可能变化。

```sh
./mobile/mac-play verify --signed "$SIGNED_AAB" --transport-id "${TRANSPORT_ID:?Select the connected Pixel 8}"
./mobile/mac-play run python3 -EB mobile/verify_installed_service.py \
  --transport-id "$TRANSPORT_ID" --kind play --candidate "$SIGNED_AAB" \
  --play-baseline "$KIT/mobile/artifacts/xijie-20261230-play-unsigned.aab" \
  --web-root "$KIT/mobile/.tmp/release-web" --play-device-only
```

第一条只检查商店来源、版本与回跳等元数据。第二条核对原签名包、设备分发证书、来源签章、基包和分包、网页、原生库和回跳。成功收集部分证据时也退出 3，输出 `PARTIAL`、`DEVICE_ONLY` 和 `playDevice.independentDexComparison=PENDING`。不得将这个退出状态当作独立分发核验通过。设备不匹配或签名异常须单独处理。

Google Play 的保护机制使设备主 DEX 和上传包不同。完整核验还要单独取得 Google Play 该构建的通用 APK 并核实签名和来源签章。未记录可信摘要前，`mac-play verify --play-universal` 会拒绝本地文件。完成独立核验后才能以同构建的 `--play-universal "$PLAY_UNIVERSAL_APK"` 替换 `--play-device-only`。旧版通用 APK 或从这台手机提取的同一份基包不能充当该参照。安装核对不覆盖重新登录、授权选择、推送送达或交易。

## 历史交接 · 1.0.4（20261223）

以下旧命令记录当时的验收方法，仅适用于对应版本的工具和归档。当前验包工具已切换到 1.0.6。

**已发布到原单人内测。** 北京时间 2026 年 12 月 29 日 09:20，Google Play 显示 1.0.4（20261223）可供内部测试者下载。轨道只有这一个构建号，1.0.3 已停用。不要重复上传或把旧包重新加入本次发布。未公开发布、扩大名单、启用收款或部署主站。

Google 在 12 月 25 日受理[上传密钥重置](https://support.google.com/googleplay/android-developer/answer/9842756?hl=en)，通知生效时间为 12 月 27 日 03:55 UTC。12 月 29 日确认处理提示消失，Play 接收了用 Mac 上传密钥签名的 AAB。以后从 Mac 使用同一把上传密钥，原 Windows 上传密钥不再适用。应用分发证书、OAuth 和 App Links 均未更改。

只使用原有的 Elynear Pixel 8 单人内部测试名单。客户端源码为 [2e25702](https://github.com/GeorgeLiuxy/xijie/commit/2e25702c634dbcb937f9acbf4bdb891b2a9bb155)，截至 12 月 25 日新增的验收工具、记录及服务端修复没有修改客户端。已选定 `app.elysium.xijie` 的全球计费版本，连接主站。该构建号只对应以下内容。

| 核对对象 | SHA-256 |
| --- | --- |
| 原始未签名 AAB | `0ab41a8176fb238e9dba3e6e8d1edb7c81b44609012a1992f9f5d090e4afa459` |
| 同次构建的未签名 APK，仅用于比对 | `9b3da76feca1ca3879a412a3a30a9dcf8dd21bf9002c27010261f03c4c7dc313` |
| 交接文件 `Elynear-Play-1.0.4-20261223-0ab41a81.zip` | `89bb8e117d7e6c17c8cdb7739d7f36688cef493ed4cbdda278c9dff76af6ca92` |
| Mac 已签名 AAB，23,624,892 字节 | `37dba98191cad6a045088061bdfccd41fe083fe8b32bf9a502089d12b951e2b4` |
| 从 Play 下载的签名通用 APK，24,099,595 字节 | `5bad7ef7de91aaf05b2d2a2e47c2121a266ae83f779fb3f11d2a3362f73fa63e` |
| Mac 上传证书，按 DER 计算 | `538f098fcd894daecfc26398fb63404902445ce76e0b4f614a9d81b182577d67` |
| 原 Windows 上传证书，仅供历史比对 | `dee72d029a030c852883e683d14c6f2665b2cca692375fc5000532a4493645f0` |

### 中断后从 Mac 继续

已核对 688 个原始条目的内容与完整签名，仅新增三个签名文件。同次构建的 APK 只供本地验包。Mac 端保留原交接目录及隐藏目录中的网页。目录损坏时先核对上表的压缩包摘要，在空目录解压。原交接包的 `01-Sign.cmd` 和 `Verify-Return.py` 绑定历史密钥，当前版本使用下列[终端操作](../mobile/README.md#在-mac-上继续-play-内测)。不要为同一构建号重新编译、重签或替换网页。

```sh
PLAY_HOME="$HOME/Library/Application Support/Elynear/Android/Play"
KIT="$PLAY_HOME/Candidates/20261223/Elynear-Play-1.0.4-20261223-0ab41a81"
SIGNED_AAB="$PLAY_HOME/Signed/20261223/xijie-20261223-play-signed.aab"
./mobile/mac-play verify --signed "$SIGNED_AAB"
```

不提供 `--signed` 只查原始候选。`uploadSignature=VERIFIED` 表示本地签名通过。`WAIT_FOR_ACTIVATION` 表示尚未到 Google 通知的时间。到时只提示 `CHECK_PLAY_CONSOLE`，本地时钟无法证明申请最终生效。

### 已发布版本及真机复核

发布前，内测仅选中原来 1 人的名单，没有其他草稿或待发布变更。应用包库中原有 20261221 和 20261216。发布后，原轨道和发布详情均显示 `Available to internal testers`，未保留旧包。仅使用虚构测试资料。本次未开放真实资料、收费或其他测试轨道。

- **上传签名**　Mac 已签名 AAB 与原包的 688 个条目相同。新上传密钥已通过实际上传验证。本次未另行取得 Play 最新上传证书 DER，不要把历史下载的旧证书当作新证书。若需离线比对，使用 `./mobile/mac-play verify --signed "$SIGNED_AAB" --play-upload-der "$PLAY_UPLOAD_DER"`，匹配时输出 `CERTIFICATE_FILE_MATCHES`。
- **Play 检查**　最低 API 24，目标 API 36。与 1.0.3 的上传包相比，9 项权限声明、显式对外开放的组件名单、四个架构的原生库和桥接文件相同。支持的手机和平板型号没有减少。首次安装与更新下载量预估分别为 23.1 MB 和 1.62 MB。
- **两项警告**　发行构建未启用代码混淆，没有对应的混淆映射表。原生库缺少调试符号，可能影响原生崩溃定位。以后如有匹配的符号文件，按构建号与原生库核对后再处理。

从原内部测试的 Google Play 商店页面安装或更新，保留设备上其他包的数据。用 `./mobile/mac-play run adb devices -l` 取得本次 Pixel 8 的 `TRANSPORT_ID`。在 20261223 的应用包详情中下载 `Signed, universal APK`，把 `PLAY_UNIVERSAL_APK` 指向该文件。通用 APK 只用于比对，不用它覆盖设备。回到仓库根目录做以下只读检查。

```sh
./mobile/mac-play verify --signed "$SIGNED_AAB" --play-universal "$PLAY_UNIVERSAL_APK" --transport-id "$TRANSPORT_ID"
./mobile/mac-play run python3 -EB mobile/verify_installed_service.py --transport-id "$TRANSPORT_ID" --kind play \
  --play-baseline "$KIT/mobile/artifacts/xijie-20261223-play-unsigned.aab" \
  --candidate "$SIGNED_AAB" --play-universal "$PLAY_UNIVERSAL_APK" \
  --web-root "$KIT/mobile/.tmp/release-web"
```

`verify` 退出码 1 表示候选或证书检查失败，2 表示设备检查未通过。手机断开仍保留本地验包结果。`METADATA_MATCH_ONLY` 仅说明安装信息匹配。第二条命令成功后检查以下三项。

- `buildScope=CURRENT_PLAY`。核对原始 AAB、签名 AAB 和 Play 分发来源。基包的 DEX、网页、Capacitor 配置与 `native-bridge.js` 应匹配同版本的 Play 通用 APK。
- `playSplits`。逐一检查手机已安装的语言、密度和架构分包的分发签名、包名、构建号、分包标识、无 DEX 声明及压缩包对齐。再核对本机架构的原生库与 AAB 内容、ELF 对齐。记录各分包摘要。检查中途安装路径集合变化时，等 Play 更新结束再重试。语言和图片仍需在屏幕上查看。
- `androidReturnResolution=RESOLVED_TO_PLAY_APP`。两个工具都按 [Android 对隐式启动的匹配规则](https://developer.android.com/reference/android/content/pm/PackageManager#resolveActivity(android.content.Intent,%20int)) 查询默认处理程序，使用 `--query-flags 65536`（`MATCH_DEFAULT_ONLY`），不指定目标应用，也不启动登录。浏览器、选择器或其他应用均不通过。本人选账号、授权、进入应用、收信和支付须分别验证。

### 12 月 29 日实际交付 · 1.0.4

从 Play 重新下载的原始 AAB 和 Mac 已签名文件逐字节相同。`--play-universal` 可独立于设备检查通用 APK 的文件摘要、分发证书及来源签章。`VERIFIED_REFERENCE_ONLY` 只代表下载文件通过。`--transport-id` 另查设备元数据和默认回跳。两者都不能代替上述完整的基包和分包核验。

Pixel 8 经商店的 Update from Play 原位更新，首次安装时间未变，安装来源为 `com.android.vending`。Android 16 实机核验 `CURRENT_PLAY` 通过。基包 SHA-256 为 `42ed10ea3bb3556059d1d8bc4dccb74c3bf129076de37e266badf65cf3e9a371`，另有 arm64-v8a、en、zh、xxhdpi 四个分包。网页 120 项、原生桥、分发签名和签章均已核对。127 项受检内容中仅主 DEX 经 Play 保护处理，与 Play 通用 APK 的处理结果一致。默认回跳解析到正式包，未改动系统设置。详细测试边界见[验收记录](play-readiness.md)。

## 12 月 23 日实际交付 · 1.0.3 历史记录

内部测试已交付 1.0.3（20261221），对应 [ca933ed](https://github.com/GeorgeLiuxy/xijie/commit/ca933eda83a308b5c54bde053d81971d4d84008d)。原 Windows 上传证书核验通过，签名 AAB 的 SHA-256 为 `4b4479e4b694c67df1c62d0eed992f2d19af9fd8b350282c69049f9d1d128355`。与未签名候选的 691 个原始条目一致。只用了既有单人内部测试轨道。

Pixel 8 上的 `app.elysium.xijie` 经 Google Play 从 1.0.0 升至 1.0.3。首次安装时间未变，安装来源为 `com.android.vending`，原分发证书一致。点击 Google 登录实际到达设备上的账号选择确认页。账号选择及个人授权由本人完成，未下单。

Play 的安装来源保护会改写主 DEX。严格的默认验包继续要求原始内容一致。对这次已核实的改写，可从 Play 对应版本下载已签名的通用 APK，用它作独立分发参考。需要签名上传 AAB、同一版本的构建网页目录和设备安装包。不能把未知 APK 当作参考，也不能混用版本。

```sh
python3 mobile/verify_installed_service.py --transport-id "$TRANSPORT_ID" --kind play \
  --candidate "$SIGNED_AAB" --play-universal "$PLAY_UNIVERSAL_APK" --web-root "$STAGED_WEB"
```

该路径复核上传证书、分发证书、Play 来源签章和安装检查组件。1.0.3 安装基包的 125 项 DEX 与网页文件全部匹配 Play 参考，124 项匹配原上传 AAB。仅 `classes.dex` 经平台保护处理。此项不验证其他配置分包、在线页面、登录成功或支付。

## 以下为 1.0.2 免费候选的历史记录

当时的目标是用 **Google Play 内部测试** 把同一台 Pixel 8 从 1.0.0 升级到 1.0.2。保留原应用、原测试名单和本机数据。只做控制台核查时，无需手机、Android SDK、服务器权限或签名私钥。

## 1. 取得并核对候选包

| 核对项 | 预期值 |
| --- | --- |
| 应用与主站 | Elynear · `app.elysium.xijie` · [主站](https://app.reunion.chat) |
| 目标版本 | `1.0.2` · `versionCode 20261218` · target SDK 36 · 海外免费包 |
| 构建源码 | [c22f035](https://github.com/GeorgeLiuxy/xijie/commit/c22f035b8b6d75792093aaf63cac13a11287a2a6) · 后续归档和交接文档不改变此安装包 |
| 附件 | `xijie-20261218-signed.aab` · 23,706,102 字节 |
| 文件 SHA-256 | `5bf1c8bd086bdaf7e550fe9b9a527d3ce71454be011f9968caf771afe48b7a68` |
| 上传证书 SHA-256 | `dee72d029a030c852883e683d14c6f2665b2cca692375fc5000532a4493645f0` |

在新电脑上克隆主分支。已有仓库时在干净的 `main` 上运行 `git pull --ff-only origin main` 即可。遇到本地改动或分叉先核对，保留已有工作。

```sh
git clone --branch main --single-branch https://github.com/GeorgeLiuxy/xijie.git
cd xijie
git rev-parse HEAD
```

用有仓库写权限的账号登录 GitHub CLI。以下命令只读取 GitHub，在本地校验附件。需要 Python 3 和 JDK 17 或更新版。无需安装前端依赖。

```sh
gh auth status --hostname github.com
python -B mobile/verify_play_handoff.py --download --signature
```

没有 GitHub CLI 时，登录 [仓库 Releases](https://github.com/GeorgeLiuxy/xijie/releases)，打开标题含 **Elynear 1.0.2 (20261218)** 的 **Draft**，下载唯一的 AAB。保持草稿，勿点 Publish release。将以下命令中的路径改为下载文件的实际路径。

```sh
python -B mobile/verify_play_handoff.py "path/to/xijie-20261218-signed.aab" --signature
```

自动下载保存到被 Git 忽略的 `mobile/artifacts/`，已有文件不会被覆盖。复核已有文件请去掉 `--download`。没有 JDK 时可先去掉 `--signature` 核对完整文件摘要和包内配置。完整校验应显示 `Verified signed bundle entries: 680` 及正确版本。任何不匹配都应停止。已签名的 AAB 可直接用于 Play，不需要重新签名、复制密钥或重新下载 Firebase 配置。

## 2. 回读控制台，避免重复提交

2026 年 12 月 18 日 10:27（北京时间）最后一次回读为 **Internal testing 1.0.0（20261216）**，范围为原单人名单。当时未上传 20261218。后续以当前页面为准。

1. 打开 [Play Console](https://play.google.com/console/)，选已有 Elynear，逐字核对包名。进入 **Test and release → Testing → Internal testing**。不要使用旧 USB 包、Google 试验包或 Internal app sharing。
2. 先核对活动版本、草稿、待处理变更、App bundle explorer 中的版本号和测试范围。若 20261218 已生效，直接验收。若已有该包，从现有版本或库继续。若已有更高版本、不同草稿、测试范围变化或警告，记录差异后暂停，勿覆盖、降级或重复上传。
3. 仅在本次操作已获授权且构建号未占用时，上传通过校验的 AAB。核对 Play 解析的版本、权限和警告。使用页面已支持的语言栏。保存草稿和向测试者推出是两个不同动作，按当次授权执行。不要新增测试者、切换轨道、送审其他内容、启用购买或公开发布。
4. 记录控制台回读的轨道、版本、状态和时间。Google 登录沿用三组 Play 分发证书和原 Firebase 登记。上表的上传证书只用于 AAB 验签，不能拿它替换 Google 登录或网站关联所用的 Play 证书。

版本说明建议稿如下，上传前按页面实际语言核对。

```text
<en-US>
Open chats faster and keep typing while earlier messages load. Pick up interrupted conversations more easily, and retry when your connection drops. We also improved letter drafts and layouts on smaller screens.
</en-US>
<zh-CN>
打开聊天更快，等历史消息加载时也能先打字。对话被打断后更容易接着聊，遇到网络问题可以重试。还改进了书信草稿和小屏幕上的阅读体验。
</zh-CN>
```

## 3. 核对主站和真机

主站已于 12 月 18 日更新身份、人物、会话服务、后台任务和网页。People 013 已应用，Identity 052 和 Conversations 028 已存在，无需重复迁移。已发布的[第 9 版声明](../deploy/production/play-v1/privacy-synthetic.md)补充 Google 登录和 Firebase 通知。四项用途仍限合成资料，照片保留人工审核。旧用户需自行重新确认并逐项选择。真实支付与纪念日、书签的手动云端传递仍关闭。

通过 Node.js 22.15+ 或 24 在仓库根目录复查公开端点。此命令只发匿名 GET 请求。参数选择免费测试策略，不会开启封闭测试。

```sh
node --use-system-ca deploy/production/play-v1/check.mjs --closed-test
```

12 月 18 日复查为 8/8。仍需用商店实际分发的 1.0.2 完成以下验证。

- **无损升级**　在原 Pixel 8 的 Google Play 中更新，保留聊天和设置。不要卸载、清数据或用 USB 覆盖。确认安装来源、版本和域名关联。
- **登录与体验**　检查原生 Google 账号选择器、隐私选择、冷启动和热启动、断网读历史、重连、打字时加载历史及通知点击定位。账号、条款和系统权限由本人操作。勿代用户重置授权或向其他设备发测试推送。
- **结果记录**　分别记录通过、失败及未测，避免在公开仓库留下账号、设备标识、聊天、令牌、授权截图或审核凭据。旧版真机结果和新版模拟器结果不能替代本次商店升级。

后续独立事项见[体验与发布核对单](play-v1-review.md)及[双语商店素材](play-listing/README.md)。仍要回读商店文案和第 4 张图、审核访问、内容分级与数据安全等状态。封测招募、申请生产权限、商家和真实支付测试另行推进。
