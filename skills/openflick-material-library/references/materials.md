# 项目物料

| 方法与路径 | 参数和结果 |
| --- | --- |
| GET /dramas/D/materials | 分页列表，支持下方筛选条件 |
| GET /dramas/D/materials/M | 详情，含 name、fileName、kind、technical、processingStatus、描述、标签和来源 |
| GET /dramas/D/materials/M/download | 指定 downloadPath 下载原件，链接类请查 sourceUrl |
| POST /materials/search | 库内检索，返回 mode、items、total，各项附 score 和 matchedBy |
| PATCH /dramas/D/materials/M | body 仅传要修改的字段，返回 updated。影响检索内容时自动安排向量更新 |
| PATCH /dramas/D/materials/batch | body 为 ids 与 changes，返回 updatedCount。仅支持 referenceUse、applicableEpisodes、status、remark |
| POST /dramas/D/materials/M/process | body 为 `{"operation":"retry"}` 重新处理，或 `{"operation":"rebuildVector"}` 重建向量。返回 202 和 jobId |
| POST /dramas/D/materials/batch-delete | body 为 ids 数组，必要时附 confirmDetach。单条也走这个接口 |
| POST /dramas/D/import | 创建物料见[入库任务](jobs.md) |

## 列表与详情

query 可选 page、pageSize、keyword、tag、remark、episode（正整数）、status（0 启用、1 停用、all 全部，默认 0）、kind（image/video/document/link）、referenceUse、processingStatus（pending/vector/completed/failed/deleting）。列表可看到处理中的记录，尚未完成下载检查时查入库任务。technical.width 和 technical.height 是像素，视频时长为 technical.durationSec。来源信息包括 sourceType、sourceUrl、sourcePageUrl、searchKeyword。工具省略私有 OSS 地址与对象键，keyframes 表示帧数。下载参见[资产](assets.md)。

## 库内检索

只检索指定项目下启用且完成处理的物料。body 必填 dramaId、query（1–2000 字），可填 mode、topK（1–50，默认 5）、tag、remark、episode、referenceUse、kind。keyword 只查文字，vector 使用向量，hybrid 默认混合。后两种可能产生向量费用。

```json
{"method":"POST","path":"/materials/search","body":{"dramaId":"125942981793550336","query":"南京路电车","mode":"hybrid","kind":"image","topK":5}}
```

## 编辑和删除

仅已完成的物料可编辑。可选字段有 name、summary（非空，最多 6000 字）、expressiveMeaning（最多 3000 字）、tags、subjects、locations、qualityIssues、referenceUse、applicableEpisodes、usableRanges、status、remark。字符串数组最多 100 项，每项 1–255 字。referenceUse 用单个整数 1 角色、2 场景、3 道具、4 生成视频参考，或 null。applicableEpisodes 用 "-1" 表示全集，"1,3" 指定集数，null 表示未指定。remark 可为 null。usableRanges 最多 200 个，仅视频可非空，单位秒，结束时间大于开始时间且不能超过时长。

```json
{"method":"PATCH","path":"/dramas/125942981793550336/materials/125942981793550337","body":{"usableRanges":[{"startSec":0,"endSec":2.5,"description":"电车经过","quality":"good"}]}}
```

quality 可省略，可选 good、usable、poor。所有批处理的 ids 每批 1–100 个字符串 ID。删除默认不传 confirmDetach。409 且 detail.references 非空时，展示受影响资产，用户同意解除后才能再次提交 `confirmDetach:true`。返回 deletedCount、failedIds、可选 warning，部分失败时不要重删成功项。
