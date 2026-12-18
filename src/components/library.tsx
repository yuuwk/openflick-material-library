'use client'
import { create } from 'zustand'
import { Dialog } from 'radix-ui'
import { useEffect, useState, type ReactNode } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  FileText,
  Film,
  Globe,
  Image as Picture,
  LoaderCircle,
  X,
} from 'lucide-react'
import { Button } from './ui/button'

export const base = '/material-library/api'
export type Access = { isAdmin: boolean; username: string; menuVisible: boolean; bound: boolean }
export type Project = {
  id: string
  name: string
  remark: string | null
  _count: { materials: number; entities: number }
  episodeCount: number | null
  episodeNames: Record<string, string>
  episodes?: { episode: number; count: number }[]
}
export type Page<T> = { items: T[]; page: number; totalPages: number; total: number }
export type Tab = 'materials' | 'entities'
export type Kind = 'image' | 'video' | 'link' | 'document'
export const kinds = { image: '图片', video: '视频', link: '链接', document: '文档' }
export const types: Record<string, string> = { character: '角色', scene: '场景', prop: '道具' }
export const uses: Record<string, string> = {
  '1': '角色参考',
  '2': '场景参考',
  '3': '道具参考',
  '4': '生成视频参考',
}
export const states: Record<string, string> = {
  queued: '排队中',
  running: '处理中',
  pending: '待处理',
  resolving: '解析视频页面',
  downloading: '下载视频',
  technical: '媒体检查',
  semantic: '内容盘点',
  vector: '生成向量',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  partialFailed: '部分失败',
  created: '已入库',
  reused: '已复用',
  skipped: '已跳过',
  deleting: '删除中',
  done: '完成',
}
export type Item = {
  id: string
  dramaId: string
  name: string
  kind: Kind
  fileUrl: string | null
  fileName: string
  keyframes: string[]
  tags: string[]
  status: number
  createdAt: string
  createdBy: string | null
  type?: string
  referenceUse?: number | null
  remark: string | null
  applicableEpisodes: string | null
  summary?: string
  subjects?: string[]
  locations?: string[]
  expressiveMeaning?: string
  qualityIssues?: string[]
  technical?: {
    width?: number
    height?: number
    durationSec?: number
    sizeBytes?: number
    rights?: {
      license?: string
      licenseUrl?: string
      artist?: string
      credit?: string
      attribution?: string
    }
  }
  usableRanges?: { startSec: number; endSec: number; description: string; quality?: string }[]
  sourceType?: string
  sourceUrl?: string
  sourcePageUrl?: string
  searchKeyword?: string
  processingStatus?: string
  materialIds?: string
  materials?: Item[]
}
export type Candidate = {
  title: string
  description: string
  url: string
  kind: 'image' | 'video' | 'link'
  sourcePageUrl?: string
  acquisition?: 'direct' | 'commons' | 'platform'
  provider?: 'tavily' | 'commons'
  verification?: 'pending' | 'verified' | 'rejected'
}
export function date(value: string) {
  return new Date(value).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}
export function resolution(item: Item) {
  const { width, height } = item.technical ?? {}
  return width && height ? width + ' × ' + height : ''
}
export function creator(value?: string | null) {
  return value?.trim() || '未知用户'
}
export function episodes(value?: string | null, limit = Infinity) {
  if (!value) return '未指定'
  if (value === '-1') return '全集'
  const numbers = value
    .split(',')
    .map(Number)
    .sort((a, b) => a - b)
  const visible = numbers.slice(0, limit).join(',')
  return `第 ${visible}${numbers.length > limit ? '…' : ''} 集`
}
export function route(id: string) {
  return '/dramas/' + id
}
export function download(item: Item) {
  return base + route(item.dramaId) + (item.type ? '/entities/' : '/materials/') + item.id + '/download'
}
export class Failure extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly detail?: { references?: { name: string }[] },
  ) {
    super(message)
  }
}
export async function api<T>(path: string, method = 'GET', data?: unknown): Promise<T> {
  const form = data instanceof FormData
  const res = await fetch(base + path, {
    method,
    cache: 'no-store',
    ...(data !== undefined
      ? form
        ? { body: data }
        : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }
      : {}),
  })
  if (res.status === 401) {
    window.location.assign('/login?returnTo=/material-library')
    throw new Error('请登录主站')
  }
  const result = await res.json().catch(() => null)
  if (!res.ok || !result)
    throw new Failure(result?.error || '服务暂不可用，请稍后重试', res.status, result?.detail)
  return result as T
}
type Store = {
  searchKind: 'image' | 'video' | 'web'
  tracking: Record<string, number>
  watch: (id: string) => void
  projectId: string
  revision: number
  message: string
  choose: (id: string) => void
  notice: (s: string) => void
  reload: () => void
}
export const useLibrary = create<Store>((set) => ({
  searchKind: 'image',
  tracking: {},
  watch: (id) => set((s) => ({ tracking: { ...s.tracking, [id]: (s.tracking[id] ?? 0) + 1 } })),
  projectId: '',
  revision: 0,
  message: '',
  choose: (projectId) => set({ projectId }),
  notice: (message) => set({ message }),
  reload: () => set((state) => ({ revision: state.revision + 1 })),
}))
export function Toast() {
  const { message, notice } = useLibrary()
  useEffect(() => {
    if (message) {
      const timer = setTimeout(() => notice(''), 4500)
      return () => clearTimeout(timer)
    }
  }, [message, notice])
  return message ? (
    <div className="toast" role="status">
      {message}
      <button aria-label="关闭提示" onClick={() => notice('')}>
        <X size={16} />
      </button>
    </div>
  ) : null
}
export function useTask() {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  async function run(fn: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败')
    } finally {
      setBusy(false)
    }
  }
  return { busy, run, error, clear: () => setError('') }
}
export function useData<T>(path: string, refresh = 0, interval = 0) {
  const [data, setData] = useState<T>(),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(false)
  useEffect(() => {
    if (!path) {
      setData(undefined)
      return
    }
    let live = true,
      timer: ReturnType<typeof setTimeout>
    const load = async () => {
      try {
        const next = await api<T>(path)
        if (live) {
          setData(next)
          setError('')
        }
      } catch (e) {
        if (live) {
          setData(undefined)
          setError((e as Error).message)
        }
      } finally {
        if (live) {
          setLoading(false)
          if (interval) timer = setTimeout(load, interval)
        }
      }
    }
    setLoading(true)
    void load()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [path, refresh, interval])
  return { data, error, loading }
}
export function Modal({
  title,
  close,
  children,
  wide = false,
  className,
}: {
  title: string
  close: () => void
  children: ReactNode
  wide?: boolean
  className?: string
}) {
  return (
    <Dialog.Root
      open
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content aria-describedby={undefined} className={['modal', wide && 'wide', className].filter(Boolean).join(' ')}>
          <header>
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close aria-label="关闭">
              <X size={20} />
            </Dialog.Close>
          </header>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
export function ErrorLine({ error }: { error?: string }) {
  return error ? (
    <p role="alert" className="error">
      {error}
    </p>
  ) : null
}
export function Submit({
  busy,
  label,
  disabled = false,
}: {
  busy: boolean
  label: string
  disabled?: boolean
}) {
  return (
    <Button disabled={busy || disabled} type="submit">
      {busy && <LoaderCircle className="spin" />}
      {label}
    </Button>
  )
}
export function Pager({
  page,
  totalPages,
  go,
  pageSize,
  total,
}: {
  page: number
  totalPages: number
  go: (n: number) => void
  pageSize?: number
  total?: number
}) {
  const detailed = pageSize !== undefined && total !== undefined
  if (!detailed && totalPages <= 1) return null
  const start = Math.max(1, Math.min(page - 2, totalPages - 4))
  return (
    <div className={detailed ? 'pager collection-pager' : 'pager'} role="group" aria-label="分页">
      {detailed && (
        <span>
          第 {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} 项，共 {total} 项
        </span>
      )}
      <div className="row">
        <button type="button" aria-label="上一页" disabled={page <= 1} onClick={() => go(page - 1)}>
          <ChevronLeft />
        </button>
        {detailed
          ? Array.from({ length: Math.min(totalPages, 5) }, (_, i) => start + i).map((n) => (
              <button
                key={n}
                type="button"
                aria-label={'第' + n + '页'}
                aria-current={page === n ? 'page' : undefined}
                onClick={() => {
                  if (n !== page) go(n)
                }}
              >
                {n}
              </button>
            ))
          : page + ' / ' + totalPages}
        <button type="button" aria-label="下一页" disabled={page >= totalPages} onClick={() => go(page + 1)}>
          <ChevronRight />
        </button>
      </div>
      {detailed && (
        <span>
          每页 {pageSize} 项 · 共 {totalPages} 页
        </span>
      )}
      {detailed && totalPages > 5 && (
        <form
          key={page}
          className="row"
          onSubmit={(e) => {
            e.preventDefault()
            const target = Number(new FormData(e.currentTarget).get('page'))
            if (target !== page && target >= 1 && target <= totalPages) go(target)
          }}
        >
          <input
            aria-label="跳转页码"
            name="page"
            type="number"
            min={1}
            max={totalPages}
            required
            defaultValue={page}
          />
          <button type="submit">跳转</button>
        </form>
      )}
    </div>
  )
}
export function Media({ item, full = false }: { item: Item; full?: boolean }) {
  const [broken, setBroken] = useState(false)
  const src = full ? item.fileUrl : item.keyframes?.[0] || item.fileUrl
  const Icon = { image: Picture, video: Film, link: Globe, document: FileText }[item.kind]
  if (!broken && item.kind === 'video' && item.fileUrl && (full || !item.keyframes?.length))
    return (
      <video
        controls={full}
        muted={!full}
        preload="metadata"
        src={item.fileUrl}
        onError={() => setBroken(true)}
        playsInline
      />
    )
  if (!broken && src && (item.kind === 'image' || item.kind === 'video'))
    return <img loading="lazy" alt={item.name} src={src} onError={() => setBroken(true)} />
  return (
    <div className="placeholder">
      <Icon size={36} />
      {broken ? '预览不可用' : kinds[item.kind]}
    </div>
  )
}
export function Empty({ title, hint, children }: { title: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <svg viewBox="0 0 140 96" width="140" fill="none" aria-hidden="true">
        <rect
          x="21"
          y="26"
          width="84"
          height="61"
          rx="7"
          transform="rotate(-12 21 26)"
          fill="#ecdfd2"
          stroke="#d1bcae"
        />
        <g transform="rotate(6 78 51)">
          <rect x="35" y="20" width="84" height="62" rx="6" fill="#fffdf7" stroke="#b89680" />
          <rect x="41" y="26" width="72" height="44" rx="3" fill="#f4e3cd" />
          <circle cx="91" cy="40" r="8" fill="#df764c" />
          <path d="M41 61L63 39L94 70H44Q41 70 41 67Z" fill="#7b9384" />
          <path d="M67 70L96 49L113 61V67Q113 70 110 70Z" fill="#355e52" />
        </g>
      </svg>
      <h3>{title}</h3>
      {hint && <p>{hint}</p>}
      {children}
    </div>
  )
}
