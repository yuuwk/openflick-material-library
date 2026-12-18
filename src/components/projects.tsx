'use client'
import { useState } from 'react'
import { Search, Check, Trash2, ChevronDown, Pencil } from 'lucide-react'
import { Popover } from 'radix-ui'
import { EpisodeGrid } from './episode-input'
import { Button } from './ui/button'
import { Modal, ErrorLine, Submit, useData, useLibrary, useTask, api, route, type Project } from './library'

export function ProjectEpisodeRow({
  project,
  episode,
  count,
  active,
  editable,
  select,
  onSaved,
}: {
  project: Project
  episode: number
  count: number
  active: boolean
  editable: boolean
  select: () => void
  onSaved: (names: Project['episodeNames']) => void
}) {
  const name = project.episodeNames?.[episode] ?? ''
  const label = '第 ' + episode + ' 集'
  const [draft, setDraft] = useState<string>()
  const { busy, error, clear, run } = useTask()
  return (
    <div className="episode-row">
      {editable && draft !== undefined ? (
        <form
          className="episode-edit-form"
          onSubmit={(event) => {
            event.preventDefault()
            if (draft.trim() === name) return setDraft(undefined)
            void run(async () => {
              const saved = await api<Project>(route(project.id) + '/episode-name', 'PATCH', {
                episode,
                name: draft,
              })
              onSaved(saved.episodeNames)
              setDraft(undefined)
            })
          }}
        >
          <button
            type="submit"
            className="episode-edit-action"
            disabled={busy}
            aria-label={'保存' + label + '名称'}
            title="保存"
          >
            <Check />
          </button>
          <span>{label} ·</span>
          <input
            autoFocus
            aria-label={label + '名称'}
            maxLength={80}
            placeholder="输入名称"
            readOnly={busy}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !busy) {
                setDraft(undefined)
                clear()
              }
            }}
          />
          <small>{count}</small>
        </form>
      ) : (
        <>
          <button type="button" className="episode-select" aria-pressed={active} onClick={select}>
            <span className="episode-label">{label}</span>
            {name && (
              <span className="episode-name" title={name}>
                · {name}
              </span>
            )}
            <small>{count}</small>
          </button>
          {editable && (
            <button
              type="button"
              className="episode-edit-action episode-edit-toggle"
              aria-label={`编辑第${episode}集名称`}
              title="编辑集名"
              onClick={() => setDraft(name)}
            >
              <Pencil />
            </button>
          )}
        </>
      )}
      {editable && draft !== undefined && <ErrorLine error={error} />}
    </div>
  )
}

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
  const [episodeCount, setEpisodeCount] = useState(project?.episodeCount ?? null)
  const [episodeDraft, setEpisodeDraft] = useState(String(episodeCount ?? ''))
  const [episode, setEpisode] = useState(1)
  const [namingOpen, setNamingOpen] = useState(false)
  const [episodeNames, setEpisodeNames] = useState(project?.episodeNames ?? {})
  const canName = episodeCount !== null && episodeDraft === String(episodeCount)
  function confirmEpisodeCount() {
    const next = /^\d{1,3}$/.test(episodeDraft) ? Number(episodeDraft) : 0
    if (next >= 1 && next <= 500) {
      setEpisodeCount(next)
      setEpisodeDraft(String(next))
      setEpisode((current) => Math.min(current, next))
    } else setEpisodeDraft(String(episodeCount ?? ''))
  }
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
              {
                ...data,
                episodeCount,
                episodeNames: Object.fromEntries(
                  Object.entries(episodeNames).filter(
                    ([number, name]) => Number(number) <= (episodeCount ?? 0) && name.trim(),
                  ),
                ),
              },
            )
            choose(saved.id)
            reload()
            notice(project ? '项目已更新' : '已创建项目「' + saved.name + '」')
            close()
          })
        }}
      >
        <div className="columns">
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
            项目集数
            <input
              inputMode="numeric"
              value={episodeDraft}
              onChange={(e) => setEpisodeDraft(e.target.value)}
              onBlur={confirmEpisodeCount}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.preventDefault()
              }}
              placeholder="输入数字为项目预设集数，如：“1”"
            />
          </label>
        </div>
        <fieldset className="columns episode-naming" disabled={!canName}>
          <div className="episode-naming-picker">
            <label htmlFor="project-episode-picker">集数命名</label>
            <Popover.Root open={namingOpen} onOpenChange={setNamingOpen}>
              <Popover.Trigger
                id="project-episode-picker"
                className="episode-name-trigger"
                aria-label="选择命名集数"
              >
                {canName ? '第 ' + episode + ' 集' : '选择集数'}
                <ChevronDown size={16} />
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content
                  className="episode-menu episode-name-menu"
                  sideOffset={5}
                  collisionPadding={10}
                  aria-label="选择命名集数"
                >
                  <EpisodeGrid
                    total={episodeCount}
                    selected={[episode]}
                    episodeNames={episodeNames}
                    choose={(value) => {
                      setEpisode(value)
                      setNamingOpen(false)
                    }}
                  />
                  <p className="episode-name-legend">
                    <span aria-hidden="true" />
                    绿色集数代表已命名
                  </p>
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
          </div>
          <input
            aria-label="分集名称"
            placeholder="输入分集名称（选填）"
            maxLength={80}
            value={canName ? (episodeNames[episode] ?? '') : ''}
            onChange={(e) => setEpisodeNames({ ...episodeNames, [episode]: e.target.value })}
          />
        </fieldset>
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
