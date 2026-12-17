# 项目与权限

| 方法与路径 | 参数和结果 |
| --- | --- |
| GET /access | 返回 username、isAdmin、bound、menuVisible。未获任何项目授权的普通账号只能查此项 |
| GET /dramas | query 可选 keyword、page、pageSize。只列可访问项目。每项有 id、name、remark、_count.materials、_count.entities |
| GET /dramas/D | 项目详情，含 id、name、remark 和时间。数量从列表获取 |
| POST /dramas | 管理员创建。body 必填 name，去空白后 1–255 字，可填 remark（最多 10000 字或 null）。201 返回项目 |
| PATCH /dramas/D | 管理员修改。与创建相同，修改备注时也要带当前 name。重名返回 409 |
| GET /dramas/D/users | 管理员查询用户目录 users（id、username）和已授权的 userIds |
| PUT /dramas/D/users | 管理员提交完整 userIds 字符串数组，最多 10000 个，返回更新后的 userIds |
| DELETE /dramas/D | 管理员删除。body 包含 confirmName、materials、entities，返回 deletedId |
| GET /dramas/D/tags | 返回物料与资产合并去重的标签字符串数组 |

管理员可访问全部项目。普通成员只能访问获授权项目，可在其中操作物料、资产和任务。入库另需绑定客户端。用户 ID 保留目录原文，不能用手机号或用户名替代。

## 修改成员

先取最新 userIds，按用户要求做并集或差集，再提交完整列表。空数组会撤销所有成员权限。管理员的全局权限不受此列表限制。

```json
{"method":"PUT","path":"/dramas/125942981793550336/users","body":{"userIds":["u1","u2"]}}
```

## 删除项目

用列表中的真实项目名、物料数和资产数让用户核实。说明权限、记录与关联文件将被清理。按下例传入最新值，等待客户端二次确认。无法交互时停止。项目名、数量不一致或有进行中的任务时返回 409，刷新后重新确认，不可自动取消任务或重发删除。

```json
{"method":"DELETE","path":"/dramas/125942981793550336","body":{"confirmName":"示例项目","materials":3,"entities":1}}
```
