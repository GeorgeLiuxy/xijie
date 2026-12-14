# 本机语音转写

本服务在西界后端机器上用 CPU 运行 SenseVoiceSmall，供该机器上的西界接口调用。私聊原声留存和主动转写分别启用，默认均关闭。启动时核对本地权重和词表摘要，不向模型托管网站发出请求。

## 准备和启动

1. 安装 Python 3.12。下方依赖安装中的 PyAV 提供音频解码库。
2. 从 [Sherpa 模型的固定版本](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/tree/2365baeacb507f821a0c8120fcee3d484dba7a07) 下载 `model.int8.onnx` 和 `tokens.txt`，放入同一目录。不要把权重提交到 Git。下载后核对模型的 SHA-256 为 `c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51`，词表为 `f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc`。
3. 下载 Silero VAD `v5.1.2` 的 `silero_vad.onnx`，放在同一模型目录，核对 SHA-256 为 `2623a2953f6ff3d2c1e61740c6cdb7168133479b267dfef114a4a3cc5bdd788f`。此模型先判断有没有人声。 [Silero 固定版本模型](https://raw.githubusercontent.com/snakers4/silero-vad/v5.1.2/src/silero_vad/data/silero_vad.onnx)
4. 在仓库根目录运行以下 PowerShell 命令，模型目录按实际位置填写。

```powershell
py -3.12 -m venv .tmp/voice-transcription/venv
.tmp/voice-transcription/venv/Scripts/python.exe -m pip install -r deploy/voice-transcription/requirements.txt
.tmp/voice-transcription/venv/Scripts/python.exe deploy/voice-transcription/worker.py --model-dir .tmp/voice-transcription/sensevoice --port 8796
```

服务固定监听 `127.0.0.1`。没有音频文件落盘、结果缓存或请求内容日志。账户校验、使用限额和前端提示由调用它的西界接口负责。该试验版本一次运行一个转写任务。

### Android USB 联调

在另一个终端从仓库根目录启动本机预览。使用隔离的预览账号，不配置生产服务代理。下例仅适合指向本机 `5184` 的调试包或浏览器。

```powershell
$env:VITE_XIJIE_AUTH_MODE = 'preview'
$env:VITE_XIJIE_CHAT_VOICE_MESSAGES_ENABLED = 'true'
$env:VITE_XIJIE_VOICE_TRANSCRIPTION_ENABLED = 'true'
$env:XIJIE_VOICE_TRANSCRIPTION_PREVIEW_ORIGIN = 'http://127.0.0.1:8796'
pnpm dev --host 127.0.0.1 --port 5184
```

另行执行 `adb reverse tcp:5184 tcp:5184`，打开西界的 USB 调试包。在测试联系人私聊点麦克风，确认说明后按住说话。松手会出现可回听的语音消息，上滑松手取消。调试界面的录音保存在当前设备和本地测试账号；主动转文字时走真实模型。

服务模式的私聊语音在 **Conversations** 运行 `026_chat_voice_messages.sql` 迁移后，以 `XIJIE_CHAT_VOICE_MESSAGES_ENABLED=true` 启用。共享前端用 `VITE_XIJIE_CHAT_VOICE_MESSAGES_ENABLED=true` 构建。原声发送独立于模型。如果也要启用「转文字」，在 **Conversations** 进程设置 `XIJIE_VOICE_TRANSCRIPTION_ORIGIN=http://127.0.0.1:8796`，前端构建时设置 `VITE_XIJIE_VOICE_TRANSCRIPTION_ENABLED=true`。生产入口沿用 `/v1/conversations/*` 的现有鉴权和反向代理。只把 worker 作为同机私有进程部署。

服务模式沿用通话和回复朗读的模型执行开关、账号白名单及生产审批。保持已审批范围，单独启用文字回复不会开放语音识别。识别前后均校验当前会话和账号资格。未部署识别进程或没有权限时返回 `503`，不会回退到云服务。预览插件仅在开发或测试预览、显式打开转写并配置同机地址时挂载，限制为 `127.0.0.1` 的同端口请求。

## 接口

- `GET /healthz` 在模型加载成功后返回 `200`。
- `POST /transcribe` 接收音频字节和相应的 `Content-Type`，例如 `audio/webm`、`audio/ogg`、`audio/mp4` 或 `audio/wav`。成功返回 `{"text":"…"}`。
- 请求上限为 3 MiB 和 22 秒。未检测到说话声或未识别出文字时返回 `422`，文件损坏返回 `400`。过长或过大返回 `413`，不支持的格式返回 `415`，忙碌时返回 `429`。

## 本机试验范围

2026-12-03，在 Windows Intel Core Ultra X7 358H 上以四线程运行 SenseVoice。使用 Sherpa 的 5.592 秒公开普通话样本，加入人声检测后，八次 WebM 请求从本机发出到取得文字的中位耗时为 342 毫秒。WAV、Ogg、分片 MP4、索引位于文件末尾的 M4A 与 AAC 均可处理。该样本经 AAC 编码后，模型将「开放」识别成了「开饭」。 [Sherpa 公开样本](https://k2-fsa.github.io/sherpa/onnx/sense-voice/pretrained.html)

单独检查了 12 个无人声样本，包括静音、模拟风扇、白噪音、键盘声和音乐，均返回未识别到说话。8 个有人声用例均返回转写结果，包括调低音量、混入模拟风扇声和带长尾静音的用例。手机网络、不同口音以及真实嘈杂环境中的识别质量需另测。

当前权重供本机试验使用。上线前按投产所用权重版本核查模型授权。代码许可证与权重再分发须独立确认。 [权重说明](https://github.com/QwenAudio/SenseVoice#license) · [此量化件的公开许可讨论](https://github.com/modelscope/FunASR/issues/3715)
