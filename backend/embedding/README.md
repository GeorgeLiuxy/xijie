# Elynear 本机记忆编码器

Memories 服务在本机调用这一进程，把已获授权的检索问题和记忆原文转换为 384 维向量。它自身不保存用户资料、不查询数据库、不联网推理，也没有聊天或自动记忆提炼权限。服务端仍需在检索前后检查账号、人物、授权、原文状态和版本。向量与文字一样按私人资料管理。

## 准备

使用 Python 3.12，命令从仓库根目录执行。以下仅安装依赖和准备公开模型文件，不需要 API 密钥。

```sh
python3.12 -m venv .tmp/embedding-qa/env
PY=.tmp/embedding-qa/env/bin/python
"$PY" -m pip install -r backend/embedding/requirements.txt
"$PY" -B backend/embedding/artifacts.py --model-dir .tmp/embedding-qa/model
ELYNEAR_TEST_ENCODER_DIR=.tmp/embedding-qa/model "$PY" -B backend/embedding/test_server.py -v
"$PY" -B backend/embedding/server.py --model-dir .tmp/embedding-qa/model
```

Windows PowerShell 可换用以下命令。

```powershell
py -3.12 -m venv .tmp/embedding-qa/env
$py = '.tmp/embedding-qa/env/Scripts/python.exe'
& $py -m pip install -r backend/embedding/requirements.txt
& $py -B backend/embedding/artifacts.py --model-dir .tmp/embedding-qa/model
$env:ELYNEAR_TEST_ENCODER_DIR = '.tmp/embedding-qa/model'
& $py -B backend/embedding/test_server.py -v
& $py -B backend/embedding/server.py --model-dir .tmp/embedding-qa/model
```

仅准备步骤需要下载。下载器和服务启动时都会检查固定大小及 SHA-256，若本地文件校验失败，保留原件并在新目录重新准备。测试未指定 `ELYNEAR_TEST_ENCODER_DIR` 时会跳过真实推理。仓库不包含权重、用户记录或 Python 环境。

## 运行和回退

- 默认仅监听 `127.0.0.1:53149`。在部署机上用专用低权限账号执行，模型和程序目录只读，不加入公网网关。只允许受信的本机进程访问该端口。进程没有自己的身份验证，不能与不受信任的租户共用网络命名空间。
- 生产运行时禁止公网出站。可按 [服务样例](./elynear-embedding.service.example) 配置同宿主机的 systemd，部署前替换环境和模型路径、核对系统账户和系统防火墙支持。不要把开发用的 Windows 虚拟环境直接复制到 Linux。
- `POST /embed` 只接收 `application/json`，使用字面量 IPv4 回环地址及实际端口作为 Host。拒绝跨源及转发请求。示例请求体为 `{"kind":"query","texts":["我收养的猫叫什么？"]}`。写入索引时用 `passage`。单批 1 至 16 条，每条 1 至 4096 个 Unicode 码点，总上限 272 KiB。服务只返回 `model` 和同顺序的 `vectors`，没有原文或调试字段。
- 当前进程限制每秒 32 次连接、最多 4 个在途请求，单次 CPU 推理使用 2 个线程。排队过载、超时、连接中止、非 200、模型代号不匹配、无效向量均应由调用方回退到原有文字检索，不得启动外发重试。停止使用前先在 Memories 禁用向量检索与索引任务，再停该进程。
- E5 在不同话题上也可能给出较高的余弦相似度。分数只用于候选排序，不能证明用户的经历，也不能单独触发敏感话题或向用户发消息。

## 模型来源与兼容性

[原始模型 intfloat/multilingual-e5-small](https://huggingface.co/intfloat/multilingual-e5-small/tree/614241f622f53c4eeff9890bdc4f31cfecc418b3) 的模型卡标注 MIT。[Xenova 的 ONNX 转换](https://huggingface.co/Xenova/multilingual-e5-small/tree/761b726dd34fb83930e26aab4e9ac3899aa1fa78) 指向该原始模型，转换仓库没有单独标注许可证。部署时保存来源和相关许可声明，重新分发前核实转换文件的许可。

固定代号为 `multilingual-e5-small-q8-761b726d-v1`。采用 E5 的 query / passage 前缀、512 词元窗口、无填充均值池化。超长输入按词元分窗，每窗重复前缀，按正文词元数汇总并做 L2 归一化。单条独立量化推理，避免同批内容改变另一条的量化范围。更换权重、分词器或池化逻辑时使用新代号并重新构建索引，禁止跨版本比较。
