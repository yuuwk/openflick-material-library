# 角色、场景和道具资产

| 方法与路径 | 参数和结果 |
| --- | --- |
| GET /dramas/D/entities | 分页。query 可选 page、pageSize、keyword、type、kind、tag、remark、episode、status |
| GET /dramas/D/entities/E | 详情，materialIds 为关联 ID 串，materials 是按关联顺序返回的物料详情数组 |
| GET /dramas/D/entities/E/download | 工具顶层提供 downloadPath，返回工作区相对路径 path 与字节数 size |
| PATCH /dramas/D/entities/E | 修改下述任意字段，返回 updated |
| POST /dramas/D/entities/batch-delete | body 传 ids 数组（1–100 个字符串 ID），返回 deletedCount、failedIds 和可选 warning |
| POST /dramas/D/import | 创建资产见[入库任务](jobs.md) |

类型 type 是 character、scene 或 prop。kind 为 image 或 video。status 默认为 0，传 1 查停用项，all 查全部。episode 为正整数。keyword 匹配名称、文件名、备注和标签。technical.width、technical.height 是分辨率。使用真实项目 ID 和资产 ID。

```json
{"method":"GET","path":"/dramas/125942981793550336/entities","query":{"keyword":"蒋介石","type":"character"}}
```

可编辑 name、type、materialIds、tags、applicableEpisodes、status、remark。materialIds 只引用同项目真实物料，用英文逗号分隔，空字符串清空。先读现有值，再合并或移除指定 ID，避免丢失其他关联。集数用 "-1" 或 "1,3"。数组字段提交完整新值。

```json
{"method":"PATCH","path":"/dramas/125942981793550336/entities/125942981793550338","body":{"materialIds":"125942981793550337,125942981793550339"}}
```

## 下载到工作区

按详情的 fileName 匹配原件扩展名。物料用 materials，资产用 entities。工具自行跟随一次签名下载，成功时 status 为 302，data 中有保存路径和大小。工具不会向模型返回 OSS 签名链接。已有文件请换名。

```json
{"method":"GET","path":"/dramas/125942981793550336/entities/125942981793550338/download","downloadPath":"shared/01-search/角色参考/人物-01.png"}
```
