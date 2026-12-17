# 在线搜索

搜索结果和历史属于当前用户。库内查找资料用 [物料检索](materials.md)，不会通过 Tavily 查项目数据。

| 方法与路径 | 参数与结果 |
| --- | --- |
| POST /search/optimize | body 为 query、kind。调用方舟，返回 keyword，尚未进行搜索或写历史 |
| POST /search | body 为 query、kind，可选 keyword。调用 Tavily 并写历史，返回 id、query、keyword、kind、results、createdAt |
| GET /search | 按 page、pageSize 查本人历史摘要，不含 results |
| GET /search/H | 读取本人的历史记录及结果。可复用同一批结果，无需再次联网 |

kind 选 image、video 或 web。query 为原始需求，keyword 为确认后的实际搜索词，各 1–300 字。要求先看优化词时，先展示 keyword，允许修改或改回原词，再执行搜索。直接搜原词时省略 keyword。不传旧版 optimize 标志。优化和搜索是不同的计费调用。

```json
{"method":"POST","path":"/search/optimize","body":{"query":"三十年代上海街景","kind":"image"}}
```

```json
{"method":"POST","path":"/search","body":{"query":"三十年代上海街景","kind":"image","keyword":"1930年代 上海 南京路 老照片"}}
```

每项有 title、description、url、kind，可能含 sourcePageUrl。image 搜索返回图片候选。video 会补充视频关键词，直链标为 video，平台播放页标为 link。web 返回 link。结果可能失效，标题不能代替图像判断。将历史 id 和原始 results 中从 0 起的下标交给[入库接口](jobs.md)，排序或过滤后不要重新编号。
