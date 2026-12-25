---
name: local-memory
description: 本机 Hindsight 记忆模型的 Ollama 部署与连接：在 macOS 安装或启动 Ollama、拉取并核对模型、在 SoloLog 的「设置 → 个人记忆 → 记忆模型」测试并应用，以及排查 Ollama 不通。当用户说「记忆模型连不上」「Ollama 不通」「装 Ollama」「拉记忆模型」「换本机记忆模型」时使用。
---

# 本机 Hindsight 的 Ollama 记忆模型

SoloLog 的个人记忆（Hindsight）跑在 Docker，镜像里没有 LLM；提取、归纳要调用外部模型。macOS Apple Silicon 上不要把 Ollama 也放进 Docker：Docker Desktop 无法把 GPU 传进 Linux 容器，只能 CPU，Hindsight 的提取会慢到超时。**Ollama 装在本机，Hindsight 留在 Docker**。官方依据见 [Hindsight Installation](https://hindsight.ai/oss/developer/installation#docker)、[Models 的 Ollama 段](https://hindsight.ai/oss/developer/models#llm-ollama)和[官方 local-llm 示例](https://github.com/hindsightai/hindsight/blob/main/docker/docker-compose/local-llm/README.md)（该示例在 Apple Silicon 上也要求把推理留在本机）。

功能与实现依据：`docs/proposals/personal-memory/08-hindsight-native.md`；环境变量在 `packages/core/src/memory/domain/deploy.ts`。

## 连接关系

- Hindsight 容器（本机叫 `hindsight-local`）：API `127.0.0.1:8888`，管理台 `127.0.0.1:9999`，数据在命名卷 `hindsight-local-data`，挂载到 `/home/hindsight/.pg0`。
- Hindsight 环境变量：`HINDSIGHT_API_LLM_PROVIDER=ollama`、`HINDSIGHT_API_LLM_BASE_URL=http://host.docker.internal:11434/v1`、`HINDSIGHT_API_LLM_MODEL=gemma3:12b`。容器里的 `localhost` 不是宿主机。
- Ollama 只监听本机 `127.0.0.1:11434`，无需令牌。
- Hindsight 当前的官方 Ollama 默认模型是 `gemma3:12b`（下载约 8.2 GB）；SoloLog 引导部署界面里的默认仍是 `llama3`，要手动改成实际下载的模型。

## 1. 装并启动 Ollama

官方 macOS 推荐用 `Ollama.app`（macOS 14+，Apple 芯片有 GPU 支持，见 [Ollama macOS 文档](https://docs.ollama.com/macos)）：

```bash
brew install --cask ollama-app
```

```bash
open -a Ollama
```

如果 GitHub 的 app 包下载很慢，可以改用 Homebrew 命令行版（本机实际用的方式）。Homebrew bottle 的国内镜像：

```bash
HOMEBREW_BOTTLE_DOMAIN=https://mirrors.tuna.tsinghua.edu.cn/homebrew-bottles brew install ollama
```

```bash
brew services start ollama
```

app 和命令行版二选一，不要同时有两个进程监听 `11434`。确认服务已经监听：

```bash
curl -fsS http://127.0.0.1:11434/api/tags
```

```bash
lsof -nP -iTCP:11434 -sTCP:LISTEN
```

## 2. 拉取模型

```bash
ollama pull gemma3:12b
```

```bash
ollama list
```

模型 ID 要和 SoloLog 里填的完全一致。`gemma3:12b` 下载约 8.2 GB，磁盘至少留出 12 GB；32 GB 内存的 Apple Silicon 够用。如果改用别的模型，要满足 Hindsight 的结构化 JSON 输出要求，并在界面里把模型 ID 改成实际名字。

## 3. 在 SoloLog 里连接

1. 打开 SoloLog →「设置 → 个人记忆」，确认 `Hindsight 已连接`。
2. 进「记忆模型」，选已有的「本机 Ollama」配置。服务地址为 `http://host.docker.internal:11434/v1`，无需令牌；把提取模型从 `llama3` 改成 `gemma3:12b`。
3. 点「测试连接」。它会先向 Ollama 发一条结构化 JSON 请求，再在一个临时的空 Hindsight 容器里用虚构样例验证提取和召回；首次加载模型可能要等一会儿。
4. 通过后点「保存并应用」（或「保存并切换」）。SoloLog 会先备份、短暂重启 Hindsight、沿用原数据卷，再核对记忆库清单和样本。

验证记录中的模型环境变量：`docker inspect` 看 `HINDSIGHT_API_LLM_`。

```bash
docker inspect hindsight-local --format '{{range .Config.Env}}{{println .}}{{end}}' | grep HINDSIGHT_API_LLM_
```

```bash
curl -fsS http://127.0.0.1:8888/health/ready
```

```bash
docker logs --since 10m hindsight-local 2>&1 | grep -Ei 'LLM:|ollama|connection error'
```

日志里应出现 `LLM: ollama / gemma3:12b`，没有 `Connection error`。**`/health/ready` 返回 200 只说明 API 和数据库就绪**；模型连不上时 Hindsight 照样会启动，只是记忆提取会失败。必须看日志或点界面里的「测试连接」。

## 4. 排查

| 现象 | 检查什么 |
|---|---|
| Hindsight 日志里 `Connection error ... host.docker.internal:11434` | 本机 Ollama 没启动或没监听 `11434`。先在本机执行 `curl http://127.0.0.1:11434/api/tags`。 |
| 本机能访问，容器里连不上 | 在容器里试 `docker exec hindsight-local python3 -c "import socket; print(socket.connect_ex(('host.docker.internal',11434)))"`，成功应返回 0。Hindsight 的地址必须是 `http://host.docker.internal:11434/v1`，不是 `localhost`。 |
| 报模型不存在 | `ollama list` 里没有界面里填的那个 ID。拉对应模型，或把界面的模型 ID 改成列表里的准确名字。 |
| `/health/ready` 是 200，但提取失败 | 健康检查不测 LLM。看 Hindsight 启动日志里的 `LLM connection verification failed`，再跑「测试连接」。 |
| 测试连接失败 | 看 Docker 日志里 Ollama 返回的内容；模型要支持 JSON，别用带思考过程的超小模型。回到 `gemma3:12b` 再试。 |

Apple Silicon 上不要用 `ollama/ollama` 的 Docker 版：官方 Ollama 的 Docker 文档只有 CPU 和 NVIDIA GPU 的说明，Docker Desktop 在 macOS 不能给容器用 Metal。Linux + NVIDIA 才考虑官方的 llama.cpp sidecar 或模型容器。

## 5. 本机实测记录

2026-12-25，macOS 27.3.1、Apple M2 Pro、32 GB、arm64、可用磁盘约 89 GB。

- Ollama 用 Homebrew 命令行版：`/opt/homebrew/bin/ollama`，版本 0.40.25，`brew services` 的服务名 `ollama`（`sh.brew.ollama`）。旧的 `Ollama.app` cask 在 GitHub 下载太慢，改用清华 bottle 镜像。
- 拉取 `gemma3:12b`（8.2 GB）。切换前容器里是 `llama3`，本机没有 Ollama；Hindsight 的 8888/9999 和数据库正常，但日志里是 `Connection refused`。
- 用 core 的 `memory.testModel`（结构化输出、隔离实例里验证虚构样例的提取和召回）通过后，`memory.applyModel` 把 `HINDSIGHT_API_LLM_MODEL` 改成 `gemma3:12b` 并重建容器。日志出现 `Connection verified: ollama/gemma3:12b`，`/health/ready` 是 200，`ollama ps` 显示模型在 GPU 上（32768 上下文），没有连接错误。
- 数据卷仍是 `hindsight-local-data`；数据未丢。之后若换模型，仍然走「记忆模型 → 测试连接 → 保存并应用」，不要删卷或重新部署 Hindsight。
