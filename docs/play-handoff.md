# 换电脑继续 Google Play 验证

最新进度以[同一安装的验收清单](play-readiness.md)为准。下文单独保留历史签名和升级记录。

## 当前交接 · 1.0.4（20261223）

**已在 Mac 签名，等待 Play 启用上传密钥。** 2026 年 12 月 25 日，现有 Elynear 应用已受理重置。Google 回执给出的生效时间是 **12 月 27 日 03:55 UTC（北京时间 11:55）**。生效前 Google 暂停接收新的 AAB 和 APK。生效后原 Windows 上传密钥不能再发新版。此次仅更换[上传密钥](https://support.google.com/googleplay/android-developer/answer/9842756?hl=en)，Play 应用分发证书、OAuth 和 App Links 均保持原样。

只使用原有的 Elynear Pixel 8 单人内部测试名单。客户端源码为 [2e25702](https://github.com/GeorgeLiuxy/xijie/commit/2e25702c634dbcb937f9acbf4bdb891b2a9bb155)，截至 12 月 25 日新增的验收工具、记录及服务端修复没有修改客户端。已选定 `app.elysium.xijie` 的全球计费版本，连接主站。该构建号只对应以下内容。

| 核对对象 | SHA-256 |
| --- | --- |
| 原始未签名 AAB | `0ab41a8176fb238e9dba3e6e8d1edb7c81b44609012a1992f9f5d090e4afa459` |
| 同次构建的未签名 APK，仅用于比对 | `9b3da76feca1ca3879a412a3a30a9dcf8dd21bf9002c27010261f03c4c7dc313` |
| 交接文件 `Elynear-Play-1.0.4-20261223-0ab41a81.zip` | `89bb8e117d7e6c17c8cdb7739d7f36688cef493ed4cbdda278c9dff76af6ca92` |
| Mac 已签名 AAB，23,624,892 字节 | `37dba98191cad6a045088061bdfccd41fe083fe8b32bf9a502089d12b951e2b4` |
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

### 生效后只交付到原单人内测

1. 回到原应用的 **App signing → Upload key**，确认处理结束。在空目录下载最新上传证书 DER。不要复用上次下载的旧证书或应用分发证书。将 `PLAY_UPLOAD_DER` 设为刚下载的文件，运行 `./mobile/mac-play verify --signed "$SIGNED_AAB" --play-upload-der "$PLAY_UPLOAD_DER"`。需返回 `CERTIFICATE_FILE_MATCHES`。这只说明所给文件匹配。控制台仍有待处理提示或证书不符时停止。
2. 复核全部构建号、草稿、轨道和受众。12 月 25 日的最高构建号为 20261221。若 20261223 已出现，先核实已有记录，勿重复上传。仅向现有单人内部测试上传上表的 Mac 签名 AAB。未授权其他轨道、扩大名单、公开发布、付款或服务端部署。
3. 等 20261223 在该轨道可用，从 Google Play 安装，保留独立包数据。用 `./mobile/mac-play run adb devices -l` 取得 Pixel 8 本次的 `TRANSPORT_ID`。从 Play 下载对应版本的已签名通用 APK，将 `PLAY_UNIVERSAL_APK` 指向它。在仓库根目录执行以下只读检查。

```sh
./mobile/mac-play verify --signed "$SIGNED_AAB" --transport-id "$TRANSPORT_ID"
./mobile/mac-play run python3 -EB mobile/verify_installed_service.py --transport-id "$TRANSPORT_ID" --kind play \
  --play-baseline "$KIT/mobile/artifacts/xijie-20261223-play-unsigned.aab" \
  --candidate "$SIGNED_AAB" --play-universal "$PLAY_UNIVERSAL_APK" \
  --web-root "$KIT/mobile/.tmp/release-web"
```

`verify` 退出码 1 表示候选或证书检查失败，2 表示设备检查未通过。手机断开仍保留本地验包结果。`METADATA_MATCH_ONLY` 仅说明安装信息匹配。第二条命令成功后检查以下三项。

- `buildScope=CURRENT_PLAY`。核对原始 AAB、签名 AAB 和 Play 分发来源。基包的 DEX、网页、Capacitor 配置与 `native-bridge.js` 应匹配同版本的 Play 通用 APK。
- `playSplits`。逐一检查手机已安装的语言、密度和架构分包的分发签名、包名、构建号、分包标识、无 DEX 声明及压缩包对齐。再核对本机架构的原生库与 AAB 内容、ELF 对齐。记录各分包摘要。检查中途安装路径集合变化时，等 Play 更新结束再重试。语言和图片仍需在屏幕上查看。
- `androidReturnResolution=RESOLVED_TO_PLAY_APP`。工具查询系统默认处理程序，不指定目标应用，也不启动登录。若系统仍交给浏览器，检查设备关联状态及用户设置。本人选账号、授权、进入应用、收信和支付须分别验证。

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
