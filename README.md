# OpenFlick 线上物料库

服务运行在主站同域的 `/material-library`。管理员分配项目权限，成员可以搜索、上传、整理物料和资产。主站负责校验网页会话、管理员身份和绑定状态，并为管理员提供用户目录。项目、权限、媒体任务、检索、AI 调用和费用统计均由本服务管理。

## 代码与运行方式

| 位置 | 职责 |
| --- | --- |
| `src/app/page.tsx`、`src/components/` | 项目工作区、权限、搜索、物料与资产、任务、用量 |
| `src/app/api/[...path]/route.ts` | 同域 API 入口 |
| `src/lib/auth.ts`、`src/lib/projects.ts` | 主站身份、项目授权 |
| `src/lib/material-library/`、`src/lib/search.ts` | 文件、入库、关联、检索、模型与搜索 |
| `src/worker/` | 任务认领、执行、心跳与恢复 |
| `prisma/` | 独立的 PostgreSQL 数据库和 pgvector 迁移 |
| `configs/` | 共享及分环境 YAML |
| `deploy/` | 同域反代和容器环境示例 |

Web 和 Worker 来自同一个 Next.js 16 工程，分别启动。使用 Node.js 24、PostgreSQL 16、pgvector、FFmpeg 和 FFprobe。Web 与 Worker 连接相同的新库，共用 OSS 前缀，分配不同的雪花节点号。无需 Redis。

## 本机运行

1. 安装 Node.js、PostgreSQL 及 pgvector，确保 FFmpeg 和 FFprobe 在 PATH 中。准备独立的空数据库。首次迁移需要能创建 vector 扩展，或由数据库管理员预先安装扩展。
2. 从 `.env.example` 复制生成本机 `.env`。生产 Compose 使用 [deploy/compose.env.example](deploy/compose.env.example)。不要把主站的数据库连接串或 JWT 密钥复制过来。
3. 主站接入和 Nginx 路径配置见[部署说明](deploy/README.md)。本地开发也需要可用的主站登录，或运行下方隔离测试。没有免登录的调试入口。
4. 在物料库工程目录执行以下命令。Web 和 Worker 分别使用两个终端。

```sh
npm ci
npm run db:generate
npm run db:deploy
npm run dev -- -p 3002
```

```sh
npm run worker
```

本地示例将主站和本服务分别监听在 3001、3002 端口，反代监听 3000。把部署片段的上游 `material-web:3000` 替换成 `127.0.0.1:3002`，其余请求转发到本地主站。生产启动使用 `npm run build` 和 `npm start`，默认监听 3000，端口由 Next.js 启动参数 `-p` 或进程环境变量 `PORT` 指定。所有长期进程均需配置相同的 `APP_PROFILE`。修改 YAML 后重新启动。访问主站域名下的 `/material-library`，勿直接把独立服务的根路径作为业务入口。

## 使用流程

1. 项目名称由后端在新建和改名时去除首尾空格并检查重名。已有同名项目保留原名时仍可编辑说明。管理员创建项目，在「数据权限」中按用户名或手机号筛选并勾选账号。切换筛选不会清空已选项。管理员始终有全部权限。普通用户只可操作授权项目。管理员可在项目名称旁的编辑窗口选择「删除项目」，核对数量、输入项目全名并再次确认。仍在排队或执行任务时不可删除。删除同时清除项目权限、物料、资产、向量与任务，保留用量记录。后台按清单清理对应的 OSS 文件，失败时自动重试。
2. 选择目标项目。可上传多份文件或进入「搜索中心」，选择图片、视频或网页，可直接搜索，或点击「AI 优化搜索词」，预览并编辑关键词后再点击「搜索」。优化只调用方舟，确认搜索才调用 Tavily。可用「改用原词」收起编辑框。历史结果按登录用户保存，再次查看无需重新请求 Tavily。
3. 勾选结果，选「加入物料库」或「加入资产库」。可批量填标签、集数及备注。入库与原物料库一样要求账号已绑定客户端，账号与绑定信息来自主站校验。授权浏览无需绑定客户端。
4. 物料支持图片、视频、ZIP、PDF、DOCX、UTF-8 TXT/Markdown 和搜索返回的网页链接。视频平台页面按链接查阅，直链取得文件后才用作视频。网页使用搜索标题、摘要盘点。文档按提取到的正文盘点，扫描件没有 OCR。原始本地文件及搜索媒体经服务端校验后写入私有 OSS。视频在必要时转封装或转码，抽取 15%、50%、85% 三个代表帧。
5. 物料保留用户指定的字段，并合并人工与 AI 标签。可编辑盘点结果、集数和视频片段。编号按字符串使用，全集为 `-1`，指定集数例如 `1,3,5`。关键词检索不调用模型。语义与混合检索针对已启用、处理完成的物料，会记录查询向量用量。
6. 物料库和资产库的图片、视频在卡片和详情中显示分辨率，取自入库文件的 `technical.width` 和 `technical.height`（像素）。资产为角色、场景、道具，每条对应一份图片或视频，无自动 AI 盘点。在「选择物料」中勾选同项目的多份资料。API 字段 `materialIds` 使用英文逗号分隔，空字符串表示无关联。删除被引用的物料必须二次确认。删除资产不会删除它所参考的物料。
7. 「入库任务」可查看当前项目或全部授权项目的逐项进度，取消或重试失败任务。ZIP 重试跳过已完成文件。网络结果不明的付费请求不会自动重发，核实供应商结果后才从物料详情显式重试。已经实际发生的用量不因任务取消而撤销。
8. 「我的用量」按登录用户展示成功调用、Token 和按配置估算的人民币费用。本服务不调用主站扣费接口。

## 本地验证

```sh
npm run typecheck
npm test
npm run build
```

集成测试和浏览器测试需要本机 PG 测试账号有建库权限，运行之前设置 `MATERIAL_TEST_DATABASE_URL` 指向本机维护库。测试会按随机名称创建、迁移并销毁**本次测试库**，不会使用业务库。测试需要 46688、46689 两个本地端口，依次执行。外部认证、存储、搜索结果、媒体下载和模型使用本地测试数据，不会调用付费服务。媒体处理、PostgreSQL、pgvector、生产 Web 和 Worker 使用真实进程。

```sh
npm run test:integration
npm run test:browser
```

浏览器优先使用本机 Chrome，也可设置 `CHROME_PATH` 或使用 Playwright Chromium。截图位于 `runtime/screens/`。设置 `MATERIAL_TEST_UTC=1` 可将临时数据库时区切到 UTC。反代测试仅在已启动隔离测试 Nginx 时设置 `MATERIAL_TEST_PROXY=1`，监听 127.0.0.1:46690，转发至 127.0.0.1:46689。

## 范围

独立服务不迁移旧站数据。桌面端通过 `openflick_material_request` 访问同一组 `/material-library/api/*` 接口，使用当前登录的 Bearer 凭证。主站校验会话和绑定，物料服务按网页端规则检查项目权限。工作区与线上项目没有自动绑定。

## Swagger UI 与 OpenAPI 3.1

登录主站后从物料库顶部打开「接口文档」，或访问 `/material-library/docs`。未登录时主站会在登录后返回物料库。Swagger UI 从本服务加载资源，直接使用浏览器登录状态。在线调试会请求当前环境的实际业务接口，写入、删除和计费操作前请核对项目。文档使用与业务接口相同的登录校验，查看接口定义不会获得项目权限。

| 路径 | 用途 |
| --- | --- |
| `GET /material-library/api/openapi` | 读取完整契约 |
| `GET /material-library/api/openapi?view=index` | 查询接口名称、方法、相对路径、分组和 operationId |
| `GET /material-library/api/openapi?operationId=importFile` | 查询一个接口的参数、调用示例、响应和所需的 Schema |

开发时在 [routes.ts](src/lib/api/routes.ts) 注册请求方法、路径、处理函数、业务说明和示例，使用实际校验输入的 Zod Schema，并在 [responses.ts](src/lib/api/responses.ts) 定义响应结构。字段用 `.describe()` 注明含义、单位或枚举。服务按注册表生成文档，完整文档在进程内缓存。运行 `npm test` 检查字段说明、调用示例、身份校验和组件引用。不要把凭据、签名链接或真实用户数据放入示例。

## Codex 与客户端共用的 Skill

登录 OpenFlick 视频客户端并打开目标工作区后，Codex 复用该项目的 MCP 连接调用 `openflick_material_request`。搜索、一致性和镜头 Agent 与外部 Codex 按[入口 Skill](skills/openflick-material-library/SKILL.md) 中的步骤查询在线文档。普通接口参数变更只需更新服务。若更改工具协议或文档入口，需同步更新客户端。首次切换应先发布服务，再启用新版 Skill。
