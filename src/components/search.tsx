'use client'
import { useState } from 'react'
import {
  ArrowUpRight,
  Clock3,
  Film,
  Globe,
  Image as ImageIcon,
  Layers,
  Library,
  LoaderCircle,
  Search,
  Sparkles,
} from 'lucide-react'
import { Button } from './ui/button'
import {
  api,
  date,
  Empty,
  ErrorLine,
  kinds,
  Modal,
  Pager,
  useData,
  useLibrary,
  useTask,
  type Access,
  type Candidate,
  type Page,
  type Project,
  type Tab,
} from './library'
import { ImportDialog } from './forms'
const modes = { image: '图片', video: '视频', web: '网页' }
type SearchRow = {
  id: string
  kind: keyof typeof modes
  createdAt: string
  query: string
  keyword: string
  results: Candidate[]
}
function History({ load, close }: { load: (id: string) => void; close: () => void }) {
  const [page, go] = useState(1)
  const { data, error } = useData<Page<SearchRow>>('/search?page=' + page)
  return (
    <Modal title="搜索历史" close={close}>
      <ErrorLine error={error} />
      <div className="history">
        {data?.items.map((row) => (
          <button key={row.id} onClick={() => load(row.id)}>
            <span>{modes[row.kind]}</span>
            <strong>{row.query}</strong>
            <small>{date(row.createdAt)}</small>
          </button>
        ))}
      </div>
      {data && (!data.total ? <p>还没有搜索记录</p> : <Pager {...data} go={go} />)}
    </Modal>
  )
}
export function SearchPanel({ project, access }: { project: Project; access: Access }) {
  const [kind, setKind] = useState<keyof typeof modes>('image'),
    [query, change] = useState(''),
    [keyword, setKeyword] = useState<string>(),
    [optimizing, setOptimizing] = useState(false)
  const [result, setResult] = useState<SearchRow>(),
    [history, open] = useState(false),
    [selected, select] = useState<number[]>([]),
    [target, saveTo] = useState<Tab>()
  const [preview, show] = useState<Candidate>()
  const { busy, run, error, clear } = useTask()
  const reload = useLibrary((s) => s.reload)
  function improve() {
    void run(async () => {
      setOptimizing(true)
      try {
        const draft = await api<{ keyword: string }>('/search/optimize', 'POST', { kind, query })
        setKeyword(draft.keyword)
        setResult(undefined)
        select([])
      } finally {
        setOptimizing(false)
      }
    })
  }
  function load(id?: string) {
    void run(async () => {
      const row = id
        ? await api<SearchRow>('/search/' + id)
        : await api<SearchRow>('/search', 'POST', { kind, query, keyword })
      const showDraft = id ? row.keyword !== row.query : keyword !== undefined
      setKeyword(showDraft ? row.keyword : undefined)
      setResult(row)
      change(row.query)
      setKind(row.kind)
      select([])
    })
  }
  const submit = (
    <Button type="submit" disabled={busy || !query.trim() || !(keyword ?? query).trim()}>
      {busy && !optimizing ? <LoaderCircle className="spin" /> : <Search />}搜索
    </Button>
  )
  const hasLink = selected.some((i) => result?.results[i].kind === 'link')
  return (
    <>
      <div className="heading">
        <div>
          <div className="eyebrow">
            <Globe />
            Tavily
          </div>
          <h1>搜索中心</h1>
        </div>
        <Button variant="outline" disabled={busy} onClick={() => open(true)}>
          <Clock3 />
          搜索历史
        </Button>
      </div>
      <div className="tabs">
        {(Object.keys(modes) as (keyof typeof modes)[]).map((k) => (
          <button
            key={k}
            disabled={busy}
            aria-pressed={kind === k}
            onClick={() => {
              if (k === kind) return
              setKind(k)
              setKeyword(undefined)
              setResult(undefined)
              select([])
              clear()
            }}
          >
            {modes[k]}搜索
          </button>
        ))}
      </div>
      <form
        className="filters"
        onSubmit={(e) => {
          e.preventDefault()
          if (!busy && (keyword ?? query).trim()) load()
        }}
      >
        <div className="row wrap">
          <div className="searchbox">
            <Search />
            <input
              required
              maxLength={300}
              value={query}
              disabled={busy}
              onChange={(e) => {
                change(e.target.value)
                setKeyword(undefined)
                clear()
              }}
              placeholder={'输入' + modes[kind] + '关键词，支持中英文'}
            />
          </div>
          <Button type="button" variant="outline" disabled={busy || !query.trim()} onClick={improve}>
            {optimizing ? <LoaderCircle className="spin" /> : <Sparkles />}
            {optimizing ? '正在优化…' : 'AI 优化搜索词'}
          </Button>
          {keyword === undefined && submit}
        </div>
        {keyword !== undefined && (
          <div className="keyword-draft">
            <div className="row spread">
              <label htmlFor="optimized-keyword" className="row">
                <Sparkles size={16} />
                优化后的搜索词
              </label>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setKeyword(undefined)
                  clear()
                }}
              >
                改用原词
              </Button>
            </div>
            <textarea
              id="optimized-keyword"
              autoFocus
              rows={2}
              required
              maxLength={300}
              value={keyword}
              disabled={busy}
              onChange={(e) => {
                setKeyword(e.target.value)
                clear()
              }}
            />
            <div className="row spread">
              <small>
                {keyword.trim() === query.trim() ? '与原词相同，可继续编辑。' : '可先编辑，再点击搜索。'}
              </small>
              {submit}
            </div>
          </div>
        )}
        <small>入库项目 · {project.name}</small>
      </form>
      <ErrorLine error={error} />
      {result && (
        <>
          <div className="bar wrap">
            <label className="check">
              <input
                type="checkbox"
                checked={!!selected.length && selected.length === result.results.length}
                onChange={(e) => select(e.target.checked ? result.results.map((_, i) => i) : [])}
              />
              全选
            </label>
            <small>
              {result.results.length} 项 · 已选 {selected.length} 项
            </small>
            <div className="row push wrap">
              <Button
                size="sm"
                variant="outline"
                disabled={!access.bound || !selected.length || busy}
                onClick={() => saveTo('materials')}
              >
                <Library />
                加入物料库
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!access.bound || !selected.length || hasLink || busy}
                onClick={() => saveTo('entities')}
              >
                <Layers />
                加入资产库
              </Button>
            </div>
          </div>
          {(keyword ?? query).trim() !== result.keyword && (
            <p className="hint">当前结果对应的搜索词 · {result.keyword}</p>
          )}
          {hasLink && <p className="hint">网页和视频平台链接可作为物料查阅。资产库只接收图片或视频文件。</p>}
          {!access.bound && <p className="hint">请先在主站绑定客户端再入库。</p>}
        </>
      )}
      {optimizing ? null : busy ? (
        <div className="empty">
          <LoaderCircle className="spin" />
          正在查询…
        </div>
      ) : result?.results.length ? (
        <div className="gallery">
          {result.results.map((row, index) => {
            const Icon = row.kind === 'video' ? Film : row.kind === 'image' ? ImageIcon : Globe
            return (
              <article key={row.url} className={'tile' + (selected.includes(index) ? ' selected' : '')}>
                <button className="card-open" onClick={() => show(row)}>
                  <div className="thumb">
                    {row.kind === 'image' ? (
                      <img src={row.url} loading="lazy" referrerPolicy="no-referrer" alt={row.title} />
                    ) : (
                      <div className="placeholder">
                        <Icon />
                        {kinds[row.kind]}
                      </div>
                    )}
                  </div>
                  <section>
                    <small>{new URL(row.sourcePageUrl || row.url).hostname}</small>
                    <strong>{row.title}</strong>
                  </section>
                </button>
                <input
                  aria-label={'选择结果 ' + (index + 1)}
                  type="checkbox"
                  checked={selected.includes(index)}
                  onChange={(e) =>
                    select(e.target.checked ? [...selected, index] : selected.filter((n) => n !== index))
                  }
                />
                <a
                  className="tile-action"
                  title="打开来源"
                  href={row.sourcePageUrl || row.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  <ArrowUpRight />
                </a>
              </article>
            )
          })}
        </div>
      ) : !result && keyword !== undefined ? null : (
        <Empty
          title={result ? '没有找到相关结果' : '为「' + project.name + '」寻找参考'}
          hint={result ? '换个关键词或切换搜索类型试试。' : '搜索后勾选所需内容，统一添加标签并入库。'}
        />
      )}
      {preview && (
        <Modal wide title={preview.title} close={() => show(undefined)}>
          {preview.kind !== 'link' && (
            <div className="preview">
              {preview.kind === 'image' ? (
                <img src={preview.url} alt={preview.title} referrerPolicy="no-referrer" />
              ) : (
                <video src={preview.url} controls />
              )}
            </div>
          )}
          <p>{preview.description}</p>
          <a href={preview.sourcePageUrl || preview.url} target="_blank" rel="noreferrer" className="accent">
            打开来源 ↗
          </a>
        </Modal>
      )}
      {history && (
        <History
          close={() => open(false)}
          load={(id) => {
            open(false)
            load(id)
          }}
        />
      )}
      {target && result && (
        <ImportDialog
          dramaId={project.id}
          projectName={project.name}
          target={target}
          selection={{ historyId: result.id, indexes: selected }}
          close={() => saveTo(undefined)}
          success={() => {
            reload()
            select([])
            saveTo(undefined)
          }}
        />
      )}
    </>
  )
}
