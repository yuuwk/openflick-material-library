import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, X } from 'lucide-react'
import { Popover } from 'radix-ui'
import type { Project } from './library'

export const EpisodeProject = createContext<Project | undefined>(undefined)

export function toggleEpisode(selected: number[], episode: number) {
  if (selected.includes(episode)) return selected.filter((n) => n !== episode)
  return episode === -1 ? [-1] : [...selected.filter((n) => n !== -1), episode].sort((a, b) => a - b)
}

const title = (n: number) => (n === -1 ? '全集' : '第' + n + '集')

export function EpisodeInput({
  defaultValue = '',
  name = 'applicableEpisodes',
  compact = false,
  label = '适用集数',
  value,
  onValueChange,
  batchSelected,
  onCtrlSelect,
}: {
  defaultValue?: string
  name?: string
  compact?: boolean
  label?: string
  value?: string
  onValueChange?: (value: string) => void
  batchSelected?: boolean
  onCtrlSelect?: () => void
}) {
  const project = useContext(EpisodeProject)
  const total = project?.episodeCount
  const [localSelected, setLocalSelected] = useState(() =>
    defaultValue
      ? defaultValue
          .split(',')
          .map(Number)
          .sort((a, b) => a - b)
      : [],
  )
  const selected = value === undefined ? localSelected : value ? value.split(',').map(Number) : []
  function setSelected(next: number[]) {
    if (onValueChange) onValueChange(next.join(','))
    else setLocalSelected(next)
  }
  const [draft, setDraft] = useState('')
  const strip = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = strip.current
    if (!element) return
    function scroll(event: WheelEvent) {
      if (!event.deltaY || event.deltaX || !element) return
      const direction = Math.sign(event.deltaY)
      const max = element.scrollWidth - element.clientWidth
      if ((direction < 0 && element.scrollLeft <= 0) || (direction > 0 && element.scrollLeft >= max - 1))
        return
      event.preventDefault()
      element.scrollLeft +=
        event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientWidth : 1)
    }
    element.addEventListener('wheel', scroll, { passive: false })
    return () => element.removeEventListener('wheel', scroll)
  }, [])
  function toggle(n: number) {
    setSelected(toggleEpisode(selected, n))
  }
  function add() {
    const n = Number(draft)
    if (!selected.includes(n)) toggle(n)
    setDraft('')
  }
  function chip(n: number) {
    return (
      <button
        type="button"
        key={n}
        className="episode-chip"
        aria-label={'移除' + title(n)}
        onClick={() => toggle(n)}
      >
        <span>{n === -1 ? '全集' : n}</span>
        <X size={12} />
      </button>
    )
  }
  return (
    <div className={'field episode-field' + (compact ? ' episode-compact' : '')}>
      {!compact && <span>{label}</span>}
      <input type="hidden" name={name} value={selected.join(',')} />
      <Popover.Root>
        <Popover.Anchor
          className="tagbox episode-box"
          data-batch-selected={batchSelected || undefined}
          onClickCapture={(event) => {
            if (!onCtrlSelect || !event.ctrlKey || event.button !== 0) return
            event.preventDefault()
            event.stopPropagation()
            onCtrlSelect()
          }}
        >
          <div
            className="episode-strip"
            ref={strip}
            tabIndex={selected.length ? 0 : undefined}
            role="group"
            aria-label="已选集数"
          >
            {selected.map(chip)}
          </div>
          <Popover.Trigger className="episode-trigger" aria-label={label}>
            {!selected.length && '选择集数'}
            <ChevronDown size={16} />
          </Popover.Trigger>
        </Popover.Anchor>
        <Popover.Portal>
          <Popover.Content
            className={'episode-menu' + (compact ? ' episode-compact-menu' : '')}
            sideOffset={5}
            collisionPadding={10}
            aria-label="选择适用集数"
          >
            <EpisodeGrid
              total={total}
              episodes={project?.episodes?.map((e) => e.episode)}
              selected={selected}
              choose={toggle}
              actions={
                <div className="episode-actions">
                  <button type="button" aria-pressed={selected.includes(-1)} onClick={() => toggle(-1)}>
                    全集
                  </button>
                  <button type="button" disabled={!selected.length} onClick={() => setSelected([])}>
                    清空
                  </button>
                </div>
              }
              beforeGrid={
                !total && (
                  <div className="row">
                    <input
                      aria-label="添加集数"
                      inputMode="numeric"
                      placeholder="输入集号"
                      value={draft}
                      onChange={(e) => setDraft(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          if (Number(draft)) add()
                        }
                      }}
                    />
                    <button type="button" disabled={!Number(draft)} onClick={add}>
                      添加
                    </button>
                  </div>
                )
              }
            />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  )
}

export function EpisodeGrid({
  total,
  episodes = [],
  selected,
  choose,
  actions,
  beforeGrid,
  episodeNames,
}: {
  total?: number | null
  episodes?: number[]
  selected: number[]
  choose: (episode: number) => void
  actions?: ReactNode
  beforeGrid?: ReactNode
  episodeNames?: Record<string, string>
}) {
  const [requestedPage, setPage] = useState(0)
  const page = total ? Math.min(requestedPage, Math.floor((total - 1) / 50)) : 0
  const options = total
    ? Array.from({ length: Math.min(50, total - page * 50) }, (_, i) => page * 50 + i + 1)
    : episodes
  return (
    <>
      {(actions || (total && total > 50)) && (
        <div className="episode-ranges">
          {actions}
          {total &&
            total > 50 &&
            Array.from({ length: Math.ceil(total / 50) }, (_, i) => (
              <button type="button" key={i} aria-pressed={page === i} onClick={() => setPage(i)}>
                {i * 50 + 1}–{Math.min(total, (i + 1) * 50)}
              </button>
            ))}
        </div>
      )}
      {beforeGrid}
      <div className="episode-grid">
        {options.map((n) => (
          <button
            type="button"
            key={n}
            aria-label={episodeNames?.[n]?.trim() ? title(n) + ' · ' + episodeNames[n].trim() : title(n)}
            data-named={episodeNames?.[n]?.trim() ? true : undefined}
            aria-pressed={selected.includes(n)}
            onClick={() => choose(n)}
          >
            {n}
          </button>
        ))}
      </div>
    </>
  )
}
