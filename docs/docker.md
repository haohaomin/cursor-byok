# Docker 独立服务

镜像包含 Rust 服务端和 Web 管理页面，使用非 root 用户运行。它不包含桌面窗口，也不会在宿主机安装 Cursor 证书或配置系统代理；本地 Cursor 接管继续使用桌面版。

## 构建

在仓库根目录运行，需要 Docker Engine 和联网下载构建依赖：

```bash
docker build --tag cursor-byok:local .
```

构建使用锁定的 Rust/npm 依赖，前端和服务端分别编译后复制到运行镜像。源码中的协议文件、Semble 工作区成员和应用图标都是构建输入。

## Linux 上配置和运行

管理接口只允许实际绑定回环地址。Linux Docker Engine 可以使用 host 网络，让浏览器通过宿主机的回环地址访问管理页面：

```bash
docker volume create cursor-byok-data
docker run --detach --name cursor-byok \
  --network host \
  --env CURSOR_LISTEN_ADDR=127.0.0.1:3000 \
  --mount type=volume,source=cursor-byok-data,target=/data \
  cursor-byok:local
```

打开 `http://127.0.0.1:3000/__byok-api__/` 配置模型及外部 API。远程服务器可通过 SSH 本地转发访问该端口。不要在同一端口启动多个实例；host 模式不需要 `-p`。如需改端口，例如设置 `CURSOR_LISTEN_ADDR=127.0.0.1:3100`，请通过 3100 访问。镜像的健康检查跟随容器内的监听地址及端口；请使用固定的非零端口。Docker host 网络的支持范围见[官方说明](https://docs.docker.com/engine/network/drivers/host/)。

管理页中的桌面集成功能不代表容器能访问宿主机的 Cursor 安装、系统证书或桌面交互。插件运行时按现有机制准备，本轮容器验收不包括真实账号或模型调用。

## 只开放外部 API

镜像默认监听容器内 `0.0.0.0:3000`。这种模式保留健康检查和模型 API，但管理页面及管理接口返回 403；即使映射到宿主机回环地址，也不会改变容器内的实际监听地址。

先通过上一节完成配置并启用外部 API、设置访问密钥，再停止并删除旧容器，使用同一个命名卷启动：

```bash
docker stop cursor-byok
docker rm cursor-byok
docker run --detach --name cursor-byok \
  --publish 127.0.0.1:3000:3000 \
  --mount type=volume,source=cursor-byok-data,target=/data \
  cursor-byok:local
```

外部客户端使用管理页中配置的访问密钥，调用 `/byok/v1/models`、`/byok/v1/chat/completions` 或 `/byok/v1/responses`。默认示例只向宿主机回环地址发布端口。

## 数据和验证

容器用户 UID 为 10001，主目录为 `/data`。数据库位于 `/data/cursor-server.db`，插件、缓存和其他托管文件位于 `/data/.cursor-byok-v3/`；更换容器时保留整个卷。已有目录作为 bind mount 时，需要允许该 UID 写入。Docker 命名卷的保留行为见[官方文档](https://docs.docker.com/engine/storage/volumes/)。

```bash
docker inspect --format '{{.State.Health.Status}}' cursor-byok
docker logs cursor-byok
python3 support/docker/smoke.py cursor-byok:local
```

验收脚本使用随机命名的一次性容器和数据卷，禁用容器外部网络；检查非 root 启动、管理接口边界、静态页面、配置与文件持久化、健康检查及正常退出，然后清理自身测试数据。它不会调用真实供应商，也不会操作已有容器或数据卷。
