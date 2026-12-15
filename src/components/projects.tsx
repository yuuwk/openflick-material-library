'use client'
import { useState } from 'react'
import { Search, Check, Trash2 } from 'lucide-react'
import { Button } from './ui/button'
import { Modal, ErrorLine, Submit, useData, useLibrary, useTask, api, route, type Project } from './library'

export function ProjectEditor({
  project,
  close,
  onDeleted,
}: {
  project?: Project
  close: () => void
  onDeleted?: (id: string) => void
}) {
  const { run, busy, error, clear } = useTask()
  const [deleting, setDeleting] = useState<Project>()
  const [confirmation, setConfirmation] = useState('')
  const { choose, reload, notice } = useLibrary()
  if (deleting) {
    const cancel = () => {
      if (!busy) {
        setDeleting(undefined)
        setConfirmation('')
        clear()
      }
    }
    const { id, name, _count } = deleting
    return (
      <Modal title="确认删除项目" close={cancel}>
        <p className="error">
          将永久删除「{name}」及其 {_count.materials} 份物料、{_count.entities}{' '}
          份资产、入库任务和项目权限。此操作无法撤销。
        </p>
        <small>项目编号 {id}</small>
        <label>
          输入项目名称以确认删除
          <input
            autoComplete="off"
            placeholder={name}
            value={confirmation}
            disabled={busy}
            onChange={(e) => setConfirmation(e.target.value)}
          />
        </label>
        <ErrorLine error={error} />
        <footer>
          <Button variant="outline" disabled={busy} onClick={cancel}>
            取消
          </Button>
          <Button
            variant="destructive"
            disabled={busy || confirmation !== name}
            onClick={() =>
              void run(async () => {
                await api(route(id), 'DELETE', {
                  confirmName: confirmation,
                  materials: _count.materials,
                  entities: _count.entities,
                })
                onDeleted?.(id)
                close()
                reload()
                notice('已删除项目「' + name + '」')
              })
            }
          >
            {busy ? '正在删除…' : '确认删除项目'}
          </Button>
        </footer>
      </Modal>
    )
  }
  return (
    <Modal title={project ? '编辑项目' : '新建项目'} close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const data = Object.fromEntries(new FormData(e.currentTarget))
          void run(async () => {
            const saved = await api<Project>(
              project ? route(project.id) : '/dramas',
              project ? 'PATCH' : 'POST',
              data,
            )
            choose(saved.id)
            reload()
            notice(project ? '项目已更新' : '已创建项目「' + saved.name + '」')
            close()
          })
        }}
      >
        <label>
          项目名称
          <input
            name="name"
            placeholder="例如 民国系列"
            maxLength={255}
            required
            defaultValue={project?.name}
          />
        </label>
        <label>
          项目说明
          <textarea name="remark" defaultValue={project?.remark || ''} rows={3} placeholder="选填" />
        </label>
        <ErrorLine error={error} />
        <footer>
          {project && onDeleted && (
            <Button
              type="button"
              variant="ghost"
              className="danger mr-auto"
              disabled={busy}
              onClick={() => {
                clear()
                setDeleting(project)
              }}
            >
              <Trash2 />
              删除项目
            </Button>
          )}
          <Button type="button" variant="outline" onClick={close}>
            取消
          </Button>
          <Submit busy={busy} label={project ? '保存' : '创建项目'} />
        </footer>
      </form>
    </Modal>
  )
}
type Grants = { users: { id: string; username: string }[]; userIds: string[] }
export function Permissions({ project, close }: { project: Project; close: () => void }) {
  const path = route(project.id) + '/users'
  const { data, error: loadError } = useData<Grants>(path)
  const { run, busy, error } = useTask()
  const [query, setQuery] = useState(''),
    [changed, setChanged] = useState<string[]>()
  const visible =
    data?.users.filter((u) => u.username.toLowerCase().includes(query.trim().toLowerCase())) ?? []
  const selected = changed ?? data?.userIds ?? []
  return (
    <Modal title="项目数据权限" close={close}>
      <p className="muted">管理员拥有全部权限。勾选用户可访问「{project.name}」。</p>
      <div className="searchbox">
        <Search />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="输入用户名或手机号筛选"
        />
      </div>
      <small>
        显示 {visible.length} / {data?.users.length ?? 0} 位用户 · 已选 {selected.length} 位
      </small>
      <div className="grantlist">
        {visible.map((u) => (
          <label key={u.id} className="check">
            <input
              type="checkbox"
              checked={selected.includes(u.id)}
              onChange={(e) =>
                setChanged(e.target.checked ? [...selected, u.id] : selected.filter((id) => id !== u.id))
              }
            />
            {u.username}
          </label>
        ))}
        {data && !visible.length && <p className="muted">没有匹配的用户</p>}
      </div>
      <ErrorLine error={error || loadError} />
      <footer>
        <Button
          disabled={!data || busy}
          onClick={() =>
            void run(async () => {
              await api(path, 'PUT', { userIds: selected })
              useLibrary.getState().notice('项目权限已更新')
              close()
            })
          }
        >
          <Check />
          保存权限
        </Button>
      </footer>
    </Modal>
  )
}
