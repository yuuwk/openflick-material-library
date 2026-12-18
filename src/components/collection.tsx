'use client'
import { useEffect, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  Download,
  ExternalLink,
  Filter,
  Film,
  FolderOpen,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react'
import { Button } from './ui/button'
import {
  api,
  creator,
  download,
  Empty,
  episodes,
  resolution,
  ErrorLine,
  Failure,
  kinds,
  Media,
  Modal,
  Pager,
  route,
  states,
  types,
  uses,
  useData,
  useLibrary,
  useTask,
  type Access,
  type Item,
  type Page,
  type Project,
  type Tab,
} from './library'
import { ImportDialog } from './forms'
import { runBatchDownload } from './batch-download'
import { EpisodeInput } from './episode-input'
import { Detail } from './detail'
const pageSize = 20
const filters = {
  kind: '',
  type: '',
  referenceUse: '',
  episode: '',
  tag: '',
  remark: '',
  keyword: '',
  processingStatus: '',
  status: '0',
  mode: 'keyword',
}

function Collection({
  project,
  access,
  tab,
  upload,
  episode,
  onClearEpisode,
}: {
  project: Project
  access: Access
  tab: Tab
  upload: () => void
  episode?: number
  onClearEpisode?: () => void
}) {
  const entity = tab === 'entities',
    id = project.id,
    base = route(id) + '/' + tab
  const initialFilters = { ...filters, episode: episode ? String(episode) : '' }
  const { notice, reload, revision } = useLibrary()
  const { data: tags } = useData<string[]>(route(id) + '/tags', revision)
  const [form, set] = useState(initialFilters),
    [query, apply] = useState(initialFilters)
  const [page, go] = useState(1),
    [advanced, show] = useState(!!episode),
    [selected, select] = useState<string[]>([])
  const [detail, view] = useState<Item>(),
    [confirm, ask] = useState<string[]>(),
    [batch, edit] = useState(false),
    [batchDownloading, setBatchDownloading] = useState(false),
    [showDownloadHelp, setShowDownloadHelp] = useState(false),
    [batchProgress, setBatchProgress] = useState('')
  const downloadController = useRef<AbortController | null>(null)
  const [result, setResult] = useState<Page<Item>>()
  const { error, busy, run, clear } = useTask()
  const semantic = query.mode !== 'keyword' && !!query.keyword
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) })
  for (const [key, val] of Object.entries(query)) if (val && key !== 'mode') params.set(key, val)
  const {
    data,
    error: loadError,
    loading,
  } = useData<Page<Item>>(semantic ? '' : base + '?' + params, revision)
  const list = semantic
    ? result && {
        ...result,
        items: result.items.slice((page - 1) * pageSize, page * pageSize),
        page,
        totalPages: Math.ceil(result.total / pageSize),
      }
    : data?.page === page
      ? data
      : undefined
  useEffect(() => {
    if (list && page > Math.max(1, list.totalPages)) {
      go(Math.max(1, list.totalPages))
      select([])
    }
  }, [page, list?.totalPages])
  useEffect(() => {
    if (!data?.items.some((i) => i.processingStatus === 'pending' || i.processingStatus === 'vector')) return
    const timer = setTimeout(reload, 4000)
    return () => clearTimeout(timer)
  }, [data, reload])
  useEffect(() => () => downloadController.current?.abort(), [])
  function reset() {
    onClearEpisode?.()
    set(filters)
    apply(filters)
    go(1)
    select([])
    setResult(undefined)
    clear()
  }
  function refresh() {
    if (semantic) reset()
    select([])
    reload()
  }
  function change(key: keyof typeof filters, value: string) {
    const next = { ...form, [key]: value }
    if ((next.processingStatus && next.processingStatus !== 'completed') || next.status !== '0')
      next.mode = 'keyword'
    set(next)
    if (next.mode === 'keyword' && key !== 'keyword' && key !== 'episode' && key !== 'remark') {
      apply(next)
      go(1)
      select([])
    }
  }
  async function search() {
    const next = { ...form, keyword: form.keyword.trim() }
    if (next.mode !== 'keyword' && next.keyword) {
      const res = await api<Page<Item>>('/materials/search', 'POST', {
        dramaId: id,
        query: next.keyword,
        mode: next.mode,
        referenceUse: Number(next.referenceUse) || undefined,
        episode: Number(next.episode) || undefined,
        kind: next.kind || undefined,
        remark: next.remark || undefined,
        tag: next.tag || undefined,
        topK: 30,
      })
      setResult(res)
    }
    apply(next)
    go(1)
    select([])
  }
  async function remove(detach: boolean) {
    try {
      const res = await api<{ warning?: string }>(base + '/batch-delete', 'POST', {
        ids: selected,
        confirmDetach: detach,
      })
      notice(res.warning || '已删除 ' + selected.length + ' 项')
      ask(undefined)
      refresh()
      go(1)
    } catch (e) {
      if (e instanceof Failure && e.detail?.references) {
        ask(e.detail.references.map((v) => v.name))
        return
      }
      throw e
    }
  }
  async function downloadSelected() {
    if (downloadController.current) return
    const items = selected
      .map((selectedId) => list?.items.find((item) => item.id === selectedId))
      .filter((item): item is Item => !!item)
    if (!items.length) return
    const controller = new AbortController()
    downloadController.current = controller
    setBatchDownloading(true)
    setBatchProgress('')
    setShowDownloadHelp(false)
    try {
      const result = await runBatchDownload(
        items,
        download,
        (url, fileName) => {
          const anchor = document.createElement('a')
          anchor.href = url
          anchor.download = fileName
          anchor.tabIndex = -1
          anchor.setAttribute('aria-hidden', 'true')
          anchor.style.position = 'fixed'
          anchor.style.left = '-9999px'
          anchor.style.width = '1px'
          anchor.style.height = '1px'
          document.body.appendChild(anchor)
          anchor.click()
          setTimeout(() => anchor.remove(), 1000)
        },
        {
          intervalMs: 250,
          signal: controller.signal,
          onProgress: (completed, total) => setBatchProgress(`${completed}/${total}`),
        },
      )
      if (controller.signal.aborted) return
      const messages = [result.started ? `已发起 ${result.started} 个下载` : '没有可下载的文件']
      if (result.skipped) messages.push(`跳过 ${result.skipped} 个无文件素材`)
      if (result.failed) messages.push(`${result.failed} 个未能发起`)
      if (result.started > 1) messages.push('如浏览器拦截，请允许本站多个下载')
      setShowDownloadHelp(result.started > 1)
      notice(messages.join('；'))
    } finally {
      if (downloadController.current === controller) downloadController.current = null
      setBatchDownloading(false)
      setBatchProgress('')
    }
  }
  const all = !!list?.items.length && list.items.every((v) => selected.includes(v.id))
  const bulk = (checked: boolean) => select(checked ? (list?.items.map((v) => v.id) ?? []) : [])
  return (
    <>
      <form
        className="filters"
        onSubmit={(e) => {
          e.preventDefault()
          void run(search)
        }}
      >
        <div className="row wrap">
          <div className="searchbox">
            <Search />
            <input
              value={form.keyword}
              onChange={(e) => change('keyword', e.target.value)}
              placeholder={entity ? '搜索名称、标签或备注' : '搜索名称、主体、画面内容或备注'}
              type="search"
            />
            {!entity && (
              <select
                aria-label="搜索方式"
                value={form.mode}
                onChange={(e) => change('mode', e.target.value)}
              >
                <option value="keyword">关键词</option>
                <option
                  value="hybrid"
                  disabled={
                    !access.bound ||
                    form.status !== '0' ||
                    (!!form.processingStatus && form.processingStatus !== 'completed')
                  }
                >
                  混合检索
                </option>
                <option
                  value="vector"
                  disabled={
                    !access.bound ||
                    form.status !== '0' ||
                    (!!form.processingStatus && form.processingStatus !== 'completed')
                  }
                >
                  语义检索
                </option>
              </select>
            )}
          </div>
          <Button disabled={busy} type="submit">
            搜索
          </Button>
          <Button type="button" variant="outline" aria-expanded={advanced} onClick={() => show(!advanced)}>
            <Filter />
            筛选
            <ChevronDown size={14} />
          </Button>
          <Button type="button" variant="ghost" size="icon" aria-label="刷新列表" onClick={refresh}>
            <RefreshCw />
          </Button>
        </div>
        <div className="segments">
          {[['', '全部类型'], ...Object.entries(kinds).slice(0, entity ? 2 : 4)].map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={form.kind === value}
              onClick={() => change('kind', value)}
            >
              {label}
            </button>
          ))}
          <span className="rule" />
          {entity ? (
            <select
              aria-label="筛选资产类型"
              value={form.type}
              onChange={(e) => change('type', e.target.value)}
            >
              <option value="">全部资产</option>
              {Object.entries(types).map(([k, v]) => (
                <option value={k} key={k}>
                  {v}
                </option>
              ))}
            </select>
          ) : (
            <select
              aria-label="筛选参考用途"
              value={form.referenceUse}
              onChange={(e) => change('referenceUse', e.target.value)}
            >
              <option value="">所有用途</option>
              {Object.entries(uses).map(([k, v]) => (
                <option value={k} key={k}>
                  {v}
                </option>
              ))}
            </select>
          )}
          <select aria-label="筛选标签" value={form.tag} onChange={(e) => change('tag', e.target.value)}>
            <option value="">全部标签</option>
            {tags?.map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
          {JSON.stringify(form) !== JSON.stringify(filters) && (
            <button type="button" onClick={reset}>
              <X size={14} />
              清空
            </button>
          )}
        </div>
        {advanced && (
          <div className="row wrap advanced">
            <input
              type="number"
              min="1"
              placeholder="适用集数"
              value={form.episode}
              onChange={(e) => change('episode', e.target.value)}
            />
            <input
              placeholder="备注包含"
              value={form.remark}
              onChange={(e) => change('remark', e.target.value)}
            />
            <select
              aria-label="使用状态"
              value={form.status}
              onChange={(e) => change('status', e.target.value)}
            >
              <option value="0">使用中</option>
              <option value="1">已停用</option>
              <option value="all">全部状态</option>
            </select>
            {!entity && (
              <select
                aria-label="处理状态"
                value={form.processingStatus}
                onChange={(e) => change('processingStatus', e.target.value)}
              >
                <option value="">全部处理状态</option>
                {['pending', 'vector', 'completed', 'failed'].map((v) => (
                  <option key={v} value={v}>
                    {states[v]}
                  </option>
                ))}
              </select>
            )}
            <Button type="submit" variant="outline" size="sm">
              应用筛选
            </Button>
          </div>
        )}
        {form.mode !== 'keyword' && (
          <small>仅检索已启用且处理完成的物料。点击搜索将生成查询向量并记录用量。</small>
        )}
      </form>
      <ErrorLine error={loadError || (!batch && !confirm ? error : '')} />
      <div className="bar">
        <label className="check">
          <input
            type="checkbox"
            checked={all}
            disabled={!list?.items.length}
            onChange={(e) => bulk(e.target.checked)}
          />
          全选本页
        </label>
        {selected.length ? (
          <>
            <span>已选 {selected.length} 项</span>
            {!entity && (
              <button onClick={() => edit(true)}>
                <Pencil />
                批量修改
              </button>
            )}
            <button type="button" disabled={batchDownloading} onClick={downloadSelected}>
              <Download />
              {batchDownloading ? `正在发起 ${batchProgress || '…'}` : '批量下载'}
            </button>
            <button className="danger" onClick={() => ask([])}>
              <Trash2 />
              删除
            </button>
          </>
        ) : null}
        <small className="push">
          {loading
            ? '正在加载…'
            : semantic
              ? '匹配 ' + list?.total + ' 项'
              : '共 ' + (list?.total ?? 0) + ' 项'}
        </small>
      </div>
      {showDownloadHelp && (
        <p className="hint" role="status">
          如果只下载了第一个文件，请点击浏览器地址栏的下载图标，允许本站自动下载多个文件后重试。
        </p>
      )}
      <div className="gallery">
        {list?.items.map((item) => (
          <article key={item.id} className={'tile' + (selected.includes(item.id) ? ' selected' : '')}>
            <button className="card-open" onClick={() => view(item)} aria-label={'查看 ' + item.name}>
              <div className="thumb">
                <Media item={item} />
                {item.kind === 'video' && (
                  <span className="film">
                    <Film size={12} />
                    {item.technical?.durationSec ? item.technical.durationSec.toFixed(1) + 's' : '视频'}
                  </span>
                )}
              </div>
              <section>
                <div className="row spread">
                  <small>
                    {entity ? types[item.type!] : uses[String(item.referenceUse)] || kinds[item.kind]}
                  </small>
                  {item.status === 1 ? (
                    <small>已停用</small>
                  ) : item.processingStatus && item.processingStatus !== 'completed' ? (
                    <small className={item.processingStatus === 'failed' ? 'danger' : 'accent'}>
                      {states[item.processingStatus]}
                    </small>
                  ) : (
                    <small title={episodes(item.applicableEpisodes)}>
                      {episodes(item.applicableEpisodes, 3)}
                    </small>
                  )}
                </div>
                <small title={'由' + creator(item.createdBy) + '创建'}>由{creator(item.createdBy)}创建</small>
                <strong title={item.name}>{item.name}</strong>
                {resolution(item) && <small title="分辨率">{resolution(item)} 像素</small>}
                <div className="labels">
                  {item.tags.slice(0, 3).map((tag) => (
                    <span key={tag}>{tag}</span>
                  ))}
                  {!item.tags.length && <small>{item.fileName}</small>}
                </div>
                {entity && !!item.materialIds && (
                  <small className="accent">已关联 {item.materialIds.split(',').length} 份物料</small>
                )}
              </section>
            </button>
            <input
              type="checkbox"
              aria-label={'选择 ' + item.name}
              checked={selected.includes(item.id)}
              onChange={(e) =>
                select(e.target.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id))
              }
            />
            {item.fileUrl ? (
              <a className="tile-action" aria-label="下载原文件" title="下载原文件" href={download(item)}>
                <Download />
              </a>
            ) : (
              <a
                className="tile-action"
                aria-label="来源链接"
                href={item.sourceUrl}
                target="_blank"
                rel="noreferrer"
              >
                <ExternalLink />
              </a>
            )}
          </article>
        ))}
      </div>
      {list && !loading && !list.items.length && !loadError && (
        <Empty
          title={
            list.total || JSON.stringify(query) !== JSON.stringify(filters)
              ? '没有匹配的内容'
              : entity
                ? '还没有资产'
                : '还没有物料'
          }
          hint={
            entity
              ? '添加项目中的角色、场景和道具，关联对应的参考资料。'
              : '从本地上传文件，或到搜索中心挑选参考资料。'
          }
        >
          <Button variant="outline" disabled={!access.bound} onClick={upload}>
            <Upload />
            {entity ? '上传资产' : '上传物料'}
          </Button>
        </Empty>
      )}
      {list && list.total > 0 && (
        <Pager
          {...list}
          pageSize={pageSize}
          go={(p) => {
            go(p)
            select([])
            window.scrollTo({ top: 0 })
          }}
        />
      )}
      {detail && <Detail item={detail} close={() => view(undefined)} refresh={refresh} />}
      {confirm && (
        <Modal title="确认删除" close={() => ask(undefined)}>
          <p>
            将永久删除所选的 {selected.length} 份{entity ? '资产' : '物料'}。
          </p>
          {!!confirm.length && <div className="error">以下资产会同时解除关联：{confirm.join('、')}</div>}
          <ErrorLine error={error} />
          <footer>
            <Button variant="outline" onClick={() => ask(undefined)}>
              取消
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => void run(() => remove(!!confirm.length))}
            >
              {confirm.length ? '解除关联并删除' : '确认删除'}
            </Button>
          </footer>
        </Modal>
      )}
      {batch && (
        <Modal title="批量修改物料" close={() => edit(false)}>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const values = new FormData(e.currentTarget),
                changes: Record<string, number | string> = {}
              values.forEach((value, key) => {
                if (value)
                  changes[key] = ['status', 'referenceUse'].includes(key) ? Number(value) : String(value)
              })
              void run(async () => {
                await api(base + '/batch', 'PATCH', { ids: selected, changes })
                edit(false)
                refresh()
                notice('已批量修改')
              })
            }}
          >
            <p>已选 {selected.length} 项，留空的字段保持原值。</p>
            <label>
              参考用途
              <select name="referenceUse">
                <option value="">不修改</option>
                {Object.entries(uses).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <EpisodeInput />
            <label>
              使用状态
              <select name="status">
                <option value="">不修改</option>
                <option value="0">使用中</option>
                <option value="1">停用</option>
              </select>
            </label>
            <label>
              备注
              <input name="remark" />
            </label>
            <ErrorLine error={error} />
            <footer>
              <Button disabled={busy} type="submit">
                <Check />
                保存修改
              </Button>
            </footer>
          </form>
        </Modal>
      )}
    </>
  )
}
export function Workspace({
  access,
  project,
  settings,
  episode,
  onClearEpisode,
}: {
  access: Access
  project: Project
  settings: (v: 'edit' | 'permissions') => void
  episode?: number
  onClearEpisode?: () => void
}) {
  const [tab, setTab] = useState<Tab>('materials'),
    [upload, show] = useState(false)
  const reload = useLibrary((s) => s.reload)
  return (
    <>
      <div className="heading">
        <div>
          <div className="eyebrow">
            <FolderOpen />
            当前项目
          </div>
          <div className="row">
            <h1>{project.name}</h1>
            {access.isAdmin && (
              <button className="subtle" aria-label="编辑项目" onClick={() => settings('edit')}>
                <Pencil size={16} />
              </button>
            )}
          </div>
          {project.remark && <p>{project.remark}</p>}
        </div>
        <div className="row wrap">
          {access.isAdmin && (
            <Button variant="outline" onClick={() => settings('permissions')}>
              <Users />
              数据权限
            </Button>
          )}
          <Button disabled={!access.bound} onClick={() => show(true)}>
            <Upload />
            {tab === 'materials' ? '上传物料' : '上传资产'}
          </Button>
        </div>
      </div>
      {!access.bound && <p className="hint">请先在主站绑定客户端，再上传或从搜索结果入库。</p>}
      <div className="tabs">
        {(['materials', 'entities'] as const).map((k) => (
          <button key={k} aria-pressed={tab === k} onClick={() => setTab(k)}>
            {k === 'materials' ? '物料库' : '资产库'} <span>{project._count[k]}</span>
          </button>
        ))}
      </div>
      <Collection
        key={`${tab}:${episode ?? 'all'}`}
        project={project}
        access={access}
        tab={tab}
        upload={() => show(true)}
        episode={episode}
        onClearEpisode={onClearEpisode}
      />
      {upload && (
        <ImportDialog
          dramaId={project.id}
          projectName={project.name}
          target={tab}
          close={() => show(false)}
          success={() => {
            show(false)
            reload()
          }}
        />
      )}
    </>
  )
}
