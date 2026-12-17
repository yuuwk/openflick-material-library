# 入库与任务管理

| 方法与路径 | 参数与结果 |
| --- | --- |
| POST /dramas/D/import | 本地上传或搜索结果入库，必须已有客户端绑定。202 返回 jobId |
| GET /jobs | 当前账号可访问项目的任务列表。query 可选 page、pageSize、status |
| GET /dramas/D/jobs | 单个项目的同类列表。传 `query.watch=1` 时仅返回项目排队与运行总数 remaining |
| POST /jobs/J/cancel | 无 body，成功返回 status 为 cancelled |
| POST /jobs/J/retry | 无 body，已释放的 cancelled、failed、partialFailed 任务可以重试。返回 202 和 count，仍查询原任务 ID |

## 两种入库方式

上传使用工具顶层 uploadPath 和 body。每次一个文件，工具自动生成 multipart 的 file 和 options。物料接收图片、视频、PDF、DOCX、TXT、Markdown、ZIP。资产只接收图片或视频。默认上限为图片和文档各 50 MiB、视频 2048 MiB、ZIP 4096 MiB。

```json
{"method":"POST","path":"/dramas/125942981793550336/import","uploadPath":"shared/01-search/街景.png","body":{"target":"entities","type":"scene","tags":["街景"],"materialIds":"125942981793550337"}}
```

搜索结果用 JSON 提交，外层 body 为 historyId、indexes 和 input，不传 uploadPath。indexes 是原始 results 的从 0 起的数字下标数组，单次 1–100 项。link 只可进物料库。

```json
{"method":"POST","path":"/dramas/125942981793550336/import","body":{"historyId":"125942981793550340","indexes":[0,2],"input":{"target":"materials","tags":["民国","南京路"],"referenceUse":2}}}
```

上传的 body 与搜索入库的 input 结构一致。target 必填 materials 或 entities。通用可选 name、tags、applicableEpisodes、remark。物料可传 referenceUse，不能指定资产类型或关联物料。资产必须填 type（character/scene/prop），可填 materialIds（同项目物料 ID 的英文逗号串）。字段说明见[物料](materials.md)与[资产](assets.md)。

## 判断是否成功

status 可选 all、queued、running、completed、partialFailed、failed、cancelled。按 jobId 在返回列表中匹配 id，必要时继续分页。remaining 不是单个任务的成功标志。查看每个 items 项的 originalPath、stage、status、error、materialId、entityId。检查失败先读 error，部分失败只报告实际成功项。已记录但 AI 盘点失败的物料可能仍能在列表看到。重试任务会跳过已创建、复用和跳过项。遇到来源失效、付费调用状态未知或仍有进程占用时先核实，避免循环重试。
