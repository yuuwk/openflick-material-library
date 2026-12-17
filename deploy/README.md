# 同域部署与配置

## 主站联动

桌面端接入时先发布主站内部认证路由与中间件，再发布物料库，最后更新客户端。保留公网对内部认证路径的阻断，反向代理向物料库透传 Authorization。物料库在内网携带服务凭证和桌面 Bearer 或网页 Cookie 二者之一。显式提供 Authorization 时只校验桌面会话，失败不回退到 Cookie。网页写入仍检查 Origin。两种入口共用项目权限和业务处理函数。

主站的 `src/app/api/internal/material-center/authenticate/route.ts` 使用现有网页 Cookie 验证用户，检查数据库中的最新账号状态和管理员身份。主站的 `app` 容器从 `.env.production` 读取运行参数。在主站增加一个服务端配置 `MATERIAL_CENTER_SERVICE_SECRET`，与新服务的 `OPENFLICK_SERVICE_SECRET` 使用同一份至少 32 字符的随机密钥。密钥从运行环境注入，不能加 `NEXT_PUBLIC_` 前缀。不要共享主站 JWT、数据库或 Redis。服务独立保存供应商凭据，经授权可在服务器内一次性复用现有平台凭据。

物料服务在同域请求中提取主站的 `auth-token` Cookie，并仅向可信内网主站的 `GET /api/internal/material-center/authenticate` 发送该会话和服务凭证。该请求返回 `userId`、`username`、`isAdmin` 和可空的 `boundClientId`。只有管理员操作「数据权限」时才能通过同一接口的 `?directory=1` 获取 ID、用户名。认证失败或主站不可用时不会降级成匿名访问。服务不相信浏览器提交的身份、主站客户端 ID 或角色。

主站菜单沿用 `/api/material-library/access` 判断可见性，点击后整页进入物料库。未登录用户完成主站登录后允许跳回精确路径 `/material-library`。需要一起发布主站的内部认证路由、登录回跳与菜单导航改动。没有对客户端接口或旧主站数据库做改动。

## 参数

`configs/application.yaml`、`application-{dev|prod|test}.yaml`、`application-{环境}.local.yaml` 依次加载，后者覆盖同组同名字段。`.local.yaml` 与 `.env` 均不提交。YAML 中形如 `${NAME}` 的完整字段值从环境读取，直接填写非敏感值时可以放到环境对应的 YAML。生产机请为本服务使用单独的配置文件。

| 配置                                         | 含义                                                                                                                                                           |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `APP_PROFILE`                                | 本地 dev，部署 prod，隔离测试 test。Web、迁移和 Worker 使用相同环境                                                                                            |
| `OPENFLICK_BASE_URL`                         | 用户浏览器实际访问的主站 origin，包含协议及非默认端口。写请求按此校验来源                                                                                      |
| `openflick.additionalOrigins`                | 可在生产服务器的 `configs/application-prod.local.yaml` 中列出同一主站的额外 origin，例如 `["https://www.example.com"]`。默认空列表，写请求只接受明确配置的来源 |
| `OPENFLICK_INTERNAL_URL`                     | 主站内网地址，例如同网络的 http://app:3000，避免经公网入口绕回                                                                                                 |
| `OPENFLICK_SERVICE_SECRET`                   | 与主站新配置相同的服务凭证                                                                                                                                     |
| `DATABASE_URL`                               | 本服务专用的 PostgreSQL 连接，优先于 YAML 的 host、port、username、password、database。schema 为 public。连接时区 UTC                                          |
| `DB_PASSWORD`                                | Compose 创建本服务 PG 账号的原始密码。URL 中的同一密码需按 URL 组件编码                                                                                        |
| `OPENFLICK_NETWORK`                          | 主站 Nginx 与 app 共同所在的 Docker 网络，按实际名称设置                                                                                                       |
| `WEB_NODE_ID`、`WORKER_NODE_ID`              | Compose 分别传给 Web 和 Worker 的 SNOWFLAKE_WORKER_ID，默认 1 和 2。每一进程须独占节点号，范围 0–31。运行后不要修改 epoch                                      |
| `OSS_REGION`、`OSS_ENDPOINT`、`OSS_BUCKET`   | 复用原私有 Bucket。Endpoint 使用 HTTPS 域名，签名 URL 必须能被浏览器访问                                                                                       |
| `OSS_ACCESS_KEY_ID`、`OSS_ACCESS_KEY_SECRET` | 仅授予本服务 OSS 前缀下上传、分片上传、读取、删除所需权限。默认前缀 material-center/                                                                           |
| `TAVILY_API_KEY`                             | 服务端 Tavily 网页、图片与视频搜索                                                                                                                             |
| `ARK_API_KEY`                                | 火山方舟 Responses API，物料盘点和搜索词优化                                                                                                                   |
| `GEMINI_API_KEY`                             | Gemini 文本向量，入库及语义查询                                                                                                                                |
| `vision.baseUrl`、`embedding.baseUrl`        | YAML 中的模型服务地址，分别截至 /api/v3 和 /v1beta，末尾不带斜线                                                                                               |
| `pricing.*`                                  | 延续主站已有估算口径，Tavily 按次，视觉及向量按百万 Token，人民币。需与业务费率核对                                                                            |
| `media.*`、`upload.*`                        | 可执行文件、临时目录、单文件上限。默认图片及文档各 50 MiB、视频 2048 MiB、ZIP 4096 MiB                                                                         |
| `platformResolver.*`、`YT_DLP_PATH`          | 公开 HTTPS 视频页的元数据探测和单视频下载，B站支持 DASH 合并。容器内置固定版本 yt-dlp；默认 10 分钟超时、单视频最长 1 小时，不读取 Cookie 或本机配置           |
| `worker.*`                                   | 并发、轮询、心跳、过期时间、最大恢复次数。生产默认 1 并发，15 秒心跳，90 秒超时                                                                                |
| `oss.signedUrlExpireSeconds`                 | 已签发的文件地址有效期，默认 3600 秒。授权撤销会阻止再次申请下载，已签发的临时链接在过期前仍可能可用                                                           |

不要用主站业务数据库执行迁移。迁移只创建初始表和 vector 扩展，未定义从旧系统迁入资料的任务。默认向量为 768 维，每份物料一条；更换模型应重建向量，切换维度需要先修改数据库类型并迁移。

## 部署顺序

1. 准备一个独立部署目录。将 `deploy/compose.env.example` 复制为仓库根目录下的 `.env`，填写专属数据库及服务凭据。确认 Docker 网络名和主站内部地址。主站先部署新增认证路由及其密钥。
2. 在服务根目录构建，启动空库并单独执行迁移。

```sh
docker compose config --quiet
docker compose build material-web
docker compose up -d postgres
docker compose run --rm material-web npm run db:deploy
docker compose up -d material-web material-worker
docker compose ps
```

3. 在主站 Compose 的 `nginx.volumes` 下添加只读挂载，例如 `- /srv/openflick-material-library/deploy/material-library.conf:/etc/nginx/includes/material-library.conf:ro`。把示例左侧替换为新服务的实际部署路径。在主站 `nginx.conf` 对应的 `server { ... }` 内加入下行。不要直接把这个片段放到自动加载的 `conf.d` 顶层。

```nginx
include /etc/nginx/includes/material-library.conf;
```

4. 在主站工程下用 `docker compose run --rm --no-deps nginx nginx -t` 验证配置。首次增加挂载需用 `docker compose up -d --no-deps nginx` 使之生效。后续只修改已挂载的配置时，可验证后用 `docker compose exec nginx nginx -s reload` 重新加载。代理保留 `/material-library` 前缀，包括 Next 静态文件及 API。主站旧菜单查询经过重写，内部认证地址禁止公网访问。入口上游若还有 SLB 或 CDN，请同步检查大文件上传限制和超时。
5. 管理员登录后建项目、授权测试账号。用该用户确认菜单可见、选人入口不可见。绑定账号可上传图片，任务完成后查看缩略图和检索。在线模型会产生真实用量，在得到授权的环境中执行这一项。无权限用户应看不到项目，手动访问接口返回 403。
6. 如需回切，撤去主站 Nginx 的 include 并重新加载，使路径返回旧服务。停止新 Web 和 Worker，保留 PG 卷和 OSS 文件。不要删除共享 Bucket 或执行清卷命令。

## 测试与运维

集成回归中的 Nginx 可将配置片段中的 `material-web:3000` 临时替换为 `127.0.0.1:46689`，放在仅监听 `127.0.0.1:46690` 的测试 server 内。测试脚本默认直接请求 46689。测试凭据仅存在于子进程，应用没有调试登录。

部署后按实际上传量预留 Worker 临时磁盘。ZIP 内部限制为 500 份、总解压大小 2 GiB、单份 500 MiB。原始上传暂存在 `material-center/uploads/`，任务成功后清理。失败或取消后保留源文件供重试。数据库和 OSS 分别备份，数据库只保存稳定的对象 Key。

## 2026-12-14 首次发布记录

主站版本为 [v1.6.149](https://github.com/xiudao999-art/openflick/actions/runs/49258985148)，物料库镜像为 `openflick-material-library:1.0.0-289c60310e`。入口为 [物料库](https://openflick.net/material-library)，同时允许带 www 的主站域名。部署时在 ECS 内一次性写入已授权的平台凭据，后续轮换须同步更新独立配置。

物料库根目录为 `/opt/openflick-material-library`，`current` 指向 `releases/1.0.0-289c60310e`。从 `current` 执行 `docker compose ps` 和 `docker compose config --quiet` 可检查运行状态和配置。生产环境文件在服务根目录，仅管理员可读。数据库持久卷为 `openflick-material_pgdata`。首次构建用源码包 SHA-256 为 `289c60310e02d1e2fc1465c199980f9edc9eef426f5a08e54cc760dd429c63ad`。

本次沿用现有主站 Nginx 的单文件挂载，将代理片段写在挂载的 `nginx.conf` 内，未增加挂载和公网端口。后续发布应保留这些规则，避免重复 include。主站发布前配置备份在 `/root/openflick/.release-backups/material-20261214-v1.6.149`。回切时先核对配置差异，在保留其他变更及内部认证接口公网限制的前提下移除两个物料库转发规则，原位更新已挂载的文件，在主站工程下执行 `docker compose exec -T nginx nginx -t` 通过后再执行 `docker compose exec -T nginx nginx -s reload`。保留新库、OSS 对象和旧站数据。

## 2026-12-14 项目管理与分辨率更新

物料库当前镜像为 `openflick-material-library:1.0.0-3526733da2`，`current` 指向 `releases/1.0.0-3526733da2`。主站和反代配置未改动。数据库备份为服务目录下的 `rollback/prior-1.0.0-3526733da2.dump`。迁移 `20261214000100_project_delete_resolution` 增加资产技术信息字段和待清理文件表，不修改历史项目名。

如需回切应用，在前一版本的发布目录执行 `docker compose up -d --no-build --no-deps material-worker material-web`，检查服务后将 current 指回该目录。保留新增字段与表。若待清理文件表有记录，旧 Worker 无法处理，须待新版本恢复后继续清理。不要将回切应用视为恢复被删除的项目。

## 2026-12-14 搜索词预览更新

物料库已发布 `openflick-material-library:1.0.0-4f6aa0ab20`，`current` 指向 `releases/1.0.0-4f6aa0ab20`。本次仅更新物料库 Web 和 Worker，未变更主站、反代或数据库结构。两个域名的页面和前端脚本已核对，新优化接口对未登录请求返回 401。如需回切，使用上一节的应用回切步骤，目标版本为 `1.0.0-3526733da2`。

## 2026-12-14 媒体下载更新

物料库已发布 `openflick-material-library:1.0.0-2c8d38040a`，`current` 指向 `releases/1.0.0-2c8d38040a`。下载请求带有服务标识，来源站未返回文件时任务明细会显示 HTTP 状态码。此次未变更主站、数据库结构或生产配置。若需回切，按前述步骤恢复 `1.0.0-4f6aa0ab20`。
