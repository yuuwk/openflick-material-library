# 个人用量

| 方法与路径 | 参数与结果 |
| --- | --- |
| GET /usage | query 支持 page、pageSize。仅统计当前登录账号成功完成的调用，管理员也按自己的账号统计 |

```json
{"method":"GET","path":"/usage","query":{"page":1,"pageSize":20}}
```

返回 items、page、total、totalPages 和 summary。summary 中 inputTokens、outputTokens、costCNY 为全量合计。明细含 id、dramaId、model、billingName、inputTokens、outputTokens、costCNY、createdAt。项目 ID 可为空，金额按人民币计，可能为十进制字符串。展示时区分估算用量与实际账单，任务取消不会撤回此前已发生的调用。
