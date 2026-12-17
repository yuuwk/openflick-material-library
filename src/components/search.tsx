'use client'
import { useEffect, useState } from 'react'
import {
  ArrowUpRight,
  Clock3,
  Download,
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
  base,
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
import { allPageSelected, mergePageSelection } from './page-selection'
const modes = { image: '图片', video: '视频', web: '网页' }
function isPageVideo(row: Candidate) {
  return row.acquisition === 'platform'
}
function isCommonsCandidate(row: Candidate) {
  return [row.url, row.sourcePageUrl].some((value) => {
    if (!value) return false
    try {
      return ['commons.wikimedia.org', 'upload.wikimedia.org'].includes(new URL(value).hostname)
    } catch {
      return false
    }
  })
}
function candidateDownload(row: Candidate) {
  const params = new URLSearchParams({ kind: row.kind, url: row.url, name: row.title })
  return base + '/search/download?' + params.toString()
}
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
  const kind = useLibrary((s) => s.searchKind)
  const [restoring, setRestoring] = useState(true),
    [restoreError, setRestoreError] = useState(''),
    [query, change] = useState(''),
    [keyword, setKeyword] = useState<string>(),
    [optimizing, setOptimizing] = useState(false)
  const [result, setResult] = useState<SearchRow>(),
    [history, open] = useState(false),
    [resultPage, setResultPage] = useState(1),
    [selected, select] = useState<number[]>([]),
    [downloading, setDownloading] = useState<number[]>([]),
    [downloadError, setDownloadError] = useState(''),
    [target, saveTo] = useState<Tab>()
  const [preview, show] = useState<Candidate>()
  const { busy: submitting, run, error, clear } = useTask()
  const busy = submitting || restoring
  const reload = useLibrary((s) => s.reload)
  useEffect(() => {
    if (!restoring) return
    let active = true
    api<{ row: SearchRow | null }>('/search/latest?kind=' + kind)
      .then(({ row }) => {
        if (!active || !row) return
        change(row.query)
        setKeyword(row.keyword === row.query ? undefined : row.keyword)
        setResult(row)
        setResultPage(1)
      })
      .catch((e: Error) => {
        if (active) setRestoreError(e.message)
      })
      .finally(() => {
        if (active) setRestoring(false)
      })
    return () => {
      active = false
    }
  }, [kind, restoring])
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
    setRestoreError('')
    void run(async () => {
      const row = id
        ? await api<SearchRow>('/search/' + id)
        : await api<SearchRow>('/search', 'POST', { kind, query, keyword })
      const showDraft = id ? row.keyword !== row.query : keyword !== undefined
      setKeyword(showDraft ? row.keyword : undefined)
      setResult(row)
      setResultPage(1)
      change(row.query)
      useLibrary.setState({ searchKind: row.kind })
      select([])
    })
  }
  async function startCandidateDownload(index: number) {
    if (!result || downloading.includes(index)) return
    setDownloadError('')
    setDownloading((items) => [...items, index])
    try {
      const { jobId } = await api<{ jobId: string }>('/search/download', 'POST', {
        dramaId: project.id,
        historyId: result.id,
        index,
      })
      for (let attempt = 0; attempt < 300; attempt++) {
        const status = await api<{ status: string; error: string | null; ready: boolean }>(
          '/search/download-status?jobId=' + jobId,
        )
        if (status.ready) {
          const anchor = document.createElement('a')
          anchor.href = base + '/search/download?jobId=' + jobId
          anchor.download = ''
          document.body.appendChild(anchor)
          anchor.click()
          anchor.remove()
          return
        }
        if (['failed', 'cancelled', 'partialFailed'].includes(status.status))
          throw new Error(status.error || '平台视频解析下载失败')
        await new Promise((resolve) => setTimeout(resolve, 2000))
      }
      throw new Error('平台视频下载等待超时，请稍后重试')
    } catch (error) {
      setDownloadError(error instanceof Error ? error.message : '平台视频下载失败')
    } finally {
      setDownloading((items) => items.filter((item) => item !== index))
    }
  }
  const submit = (
    <Button type="submit" disabled={busy || !query.trim() || !(keyword ?? query).trim()}>
      {busy && !optimizing ? <LoaderCircle className="spin" /> : <Search />}搜索
    </Button>
  )
  const hasLink = selected.some((i) => result?.results[i].kind === 'link')
  const hasPageVideo = selected.some((i) => {
    const row = result?.results[i]
    return row ? isPageVideo(row) : false
  })
  const allVisibleResults = result
    ? result.results.flatMap((row, index) => {
        const visible =
          !isCommonsCandidate(row) &&
          (result.kind !== 'video' ||
            (row.kind === 'video' && row.verification !== 'pending' && row.verification !== 'rejected'))
        return visible ? [{ row, index }] : []
      })
    : []
  const visibleResults = allVisibleResults.slice((resultPage - 1) * 10, resultPage * 10)
  const visibleIndexes = visibleResults.map(({ index }) => index)
  const resultTotalPages = Math.ceil(allVisibleResults.length / 10)
  const rejectedCount = result?.results.filter((row) => row.verification === 'rejected').length ?? 0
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
            disabled={submitting}
            aria-pressed={kind === k}
            onClick={() => {
              if (k === kind) return
              useLibrary.setState({ searchKind: k })
              setRestoring(true)
              setRestoreError('')
              change('')
              setKeyword(undefined)
              setResult(undefined)
              setResultPage(1)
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
                setRestoreError('')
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
              autoFocus={!result}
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
      <ErrorLine error={error || restoreError || downloadError} />
      {result && (
        <>
          <div className="bar wrap">
            <label className="check">
              <input
                type="checkbox"
                checked={allPageSelected(selected, visibleIndexes)}
                onChange={(e) => select(mergePageSelection(selected, visibleIndexes, e.target.checked))}
              />
              全选
            </label>
            <small>
              {allVisibleResults.length} 项有效结果 · 每页 10 项 · 已选 {selected.length} 项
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
          {result.kind === 'video' && rejectedCount > 0 && (
            <p className="hint">
              已过滤 {rejectedCount} 条未找到公开视频证据的网页；验证过程不增加 Tavily 调用。
            </p>
          )}
          {hasLink && <p className="hint">网页和视频平台链接可作为物料查阅。资产库只接收图片或视频文件。</p>}
          {hasPageVideo && <p className="hint">平台视频页面将在入库时解析；成功后可在项目空间下载。</p>}
          {!access.bound && <p className="hint">请先在主站绑定客户端再入库。</p>}
        </>
      )}
      {optimizing ? null : busy ? (
        <div className="empty">
          <LoaderCircle className="spin" />
          {restoring
            ? '正在读取搜索历史…'
            : kind === 'video'
              ? '正在检索并验证 10 条可访问视频…'
              : '正在查询…'}
        </div>
      ) : visibleResults.length ? (
        <>
          <div className="gallery">
            {visibleResults.map(({ row, index }) => {
              const Icon = row.kind === 'video' ? Film : row.kind === 'image' ? ImageIcon : Globe
              return (
                <article
                  key={(result?.id ?? '') + ':' + index + ':' + row.url}
                  className={'tile' + (selected.includes(index) ? ' selected' : '')}
                >
                  <button className="card-open" onClick={() => show(row)}>
                    <div className="thumb">
                      {row.kind === 'image' ? (
                        <img src={row.url} loading="lazy" referrerPolicy="no-referrer" alt={row.title} />
                      ) : (
                        <div className="placeholder">
                          <Icon />
                          {row.acquisition === 'platform' ? '平台视频 · 可解析下载' : kinds[row.kind]}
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
                  <div className="tile-actions">
                    {row.kind !== 'link' &&
                      (isPageVideo(row) ? (
                        <button
                          className="tile-action"
                          aria-label={'下载原始' + kinds[row.kind]}
                          title={downloading.includes(index) ? '正在解析并下载' : '无需入库，直接解析并下载'}
                          disabled={downloading.includes(index)}
                          onClick={() => void startCandidateDownload(index)}
                        >
                          {downloading.includes(index) ? <LoaderCircle className="spin" /> : <Download />}
                        </button>
                      ) : (
                        <a
                          className="tile-action"
                          aria-label={'下载原始' + kinds[row.kind]}
                          title={'下载原始' + kinds[row.kind]}
                          href={candidateDownload(row)}
                          download
                        >
                          <Download />
                        </a>
                      ))}
                    <a
                      className="tile-action"
                      aria-label="打开来源"
                      title="打开来源"
                      href={row.sourcePageUrl || row.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <ArrowUpRight />
                    </a>
                  </div>
                </article>
              )
            })}
          </div>
          {resultTotalPages > 1 && (
            <Pager page={resultPage} totalPages={resultTotalPages} go={setResultPage} />
          )}
        </>
      ) : !result && keyword !== undefined ? null : (
        <Empty
          title={result ? '没有找到相关结果' : '为「' + project.name + '」寻找参考'}
          hint={result ? '换个关键词或切换搜索类型试试。' : '搜索后勾选所需内容，统一添加标签并入库。'}
        />
      )}
      {preview && (
        <Modal wide title={preview.title} close={() => show(undefined)}>
          {isPageVideo(preview) ? (
            <div className="empty">
              <Film />
              可点击卡片下载按钮免入库解析下载，也可选择加入物料库。
            </div>
          ) : preview.kind !== 'link' ? (
            <div className="preview">
              {preview.kind === 'image' ? (
                <img src={preview.url} alt={preview.title} referrerPolicy="no-referrer" />
              ) : (
                <video src={preview.url} controls />
              )}
            </div>
          ) : null}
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
