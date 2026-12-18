'use client'
import { useEffect, useState } from 'react'
import {
  ArrowUpRight,
  BookOpen,
  ClipboardList,
  Folder,
  FolderOpen,
  Globe,
  Library,
  Plus,
  Search,
  ChartNoAxesColumn,
  ChevronDown,
  ChevronUp,
} from 'lucide-react'
import { EpisodeProject } from '@/components/episode-input'
import { OpenFlickLogo } from '@/components/OpenFlickLogo'
import { Button } from '@/components/ui/button'
import { Workspace } from '@/components/collection'
import { ProjectEditor, Permissions, ProjectEpisodeRow } from '@/components/projects'
import { SearchPanel } from '@/components/search'
import { Jobs, Usage } from '@/components/jobs'
import {
  api,
  Empty,
  ErrorLine,
  Toast,
  useLibrary,
  useData,
  type Page,
  type Project,
  type Access,
} from '@/components/library'

const sections = [
  ['workspace', '项目空间', Library],
  ['search', '搜索中心', Globe],
  ['jobs', '入库任务', ClipboardList],
] as const
async function allProjects() {
  const items: Project[] = []
  for (let page = 1; ; page++) {
    const response = await api<Page<Project>>('/dramas?pageSize=100&page=' + page)
    items.push(...response.items)
    if (page >= response.totalPages) return items
  }
}
export default function Home() {
  const { revision, choose, projectId, tracking, reload } = useLibrary()
  useEffect(() => {
    const ids = Object.keys(tracking)
    if (!ids.length) return
    const timer = setTimeout(async () => {
      const complete = await Promise.all(
        ids.map(async (id) => {
          try {
            const info = await api<{ remaining: number }>('/dramas/' + id + '/jobs?watch=1')
            return info.remaining === 0
          } catch {
            return true
          }
        }),
      )
      useLibrary.setState((s) => {
        const next = { ...s.tracking }
        ids.forEach((id, i) => {
          if (complete[i] && tracking[id] === next[id]) delete next[id]
        })
        return { tracking: next, revision: s.revision + 1 }
      })
    }, 2500)
    return () => clearTimeout(timer)
  }, [tracking])
  const [tab, navigate] = useState<'workspace' | 'search' | 'jobs'>('workspace')
  const [dialog, setDialog] = useState<'create' | 'edit' | 'permissions' | 'usage'>()
  const [selection, setSelection] = useState<{ id: string; episode: number }>()
  const selectedEpisode = selection?.id === projectId ? selection?.episode : undefined
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({})
  const [filter, setFilter] = useState(''),
    [projects, setProjects] = useState<Project[]>(),
    [error, setError] = useState('')
  const { data: access, error: sessionError } = useData<Access>('/access', revision)
  useEffect(() => {
    let live = true
    if (access?.menuVisible)
      allProjects()
        .then((list) => {
          if (!live) return
          setProjects(list)
          setError('')
          if (!list.some((p) => p.id === projectId)) choose(list[0]?.id ?? '')
        })
        .catch((e) => {
          if (live) {
            setProjects([])
            setError(e.message)
          }
        })
    return () => {
      live = false
    }
  }, [access, projectId, choose])
  const project = projects?.find((v) => v.id === projectId)
  const close = () => setDialog(undefined)
  return (
    <>
      <header className="top">
        <div className="topinner">
          <a href="/" title="返回 OpenFlick" className="brand">
            <OpenFlickLogo size={31} textClass="brand-name" />
            <span>物料库</span>
          </a>
          {access?.menuVisible && (
            <nav>
              {sections.map(([key, label, Icon]) => (
                <button
                  aria-pressed={tab === key}
                  key={key}
                  onClick={() => {
                    navigate(key)
                    reload()
                  }}
                >
                  <Icon />
                  {label}
                </button>
              ))}
            </nav>
          )}
          <div className="row push account">
            {access && (
              <a
                href="/material-library/docs"
                target="_blank"
                rel="noopener noreferrer"
                title="接口文档"
                aria-label="接口文档"
              >
                <BookOpen size={17} />
                <span>接口文档</span>
              </a>
            )}
            {access && (
              <button onClick={() => setDialog('usage')} title="我的用量">
                <ChartNoAxesColumn size={17} />
                <span>我的用量</span>
              </button>
            )}
            <a href="/auto" title="返回主站">
              主站
              <ArrowUpRight />
            </a>
            {access && (
              <span className="avatar" title={access.username}>
                {access.username.slice(0, 1).toUpperCase()}
              </span>
            )}
          </div>
        </div>
      </header>
      {sessionError || error ? (
        <main className="solo">
          <ErrorLine error={sessionError || error} />
          <Button variant="outline" onClick={() => window.location.reload()}>
            重新连接
          </Button>
        </main>
      ) : !access ? (
        <main className="solo muted">正在核验登录状态…</main>
      ) : !access.menuVisible ? (
        <Empty title="尚未获得项目数据权限" hint="请联系管理员，在项目的数据权限中勾选你的账号。" />
      ) : (
        <div className="layout">
          <aside>
            <div className="row spread">
              <h2>
                我的项目 <small>{projects?.length ?? 0}</small>
              </h2>
              {access.isAdmin && (
                <button title="新建项目" aria-label="新建项目" onClick={() => setDialog('create')}>
                  <Plus />
                </button>
              )}
            </div>
            <div className="searchbox">
              <Search />
              <input
                type="search"
                placeholder="查找项目"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
            </div>
            <div className="projects">
              {projects
                ?.filter((p) => p.name.toLowerCase().includes(filter.toLowerCase().trim()))
                .map((p) => {
                  const Icon = projectId === p.id ? FolderOpen : Folder
                  const episodes = p.episodes ?? []
                  const expanded = !!expandedProjects[p.id]
                  return (
                    <div className="project-node" key={p.id}>
                      <div className="project-row">
                        <button
                          className="project-select"
                          aria-pressed={p.id === projectId && selectedEpisode === undefined}
                          onClick={() => {
                            setSelection(undefined)
                            choose(p.id)
                          }}
                          title={p.name}
                        >
                          <Icon />
                          <span>{p.name}</span>
                        </button>
                        <small className="project-count">{p._count.materials + p._count.entities}</small>
                        {!!episodes.length && (
                          <button
                            type="button"
                            className="project-toggle"
                            aria-label={(expanded ? '收起' : '展开') + p.name + '集数列表'}
                            aria-expanded={expanded}
                            title={expanded ? '收起列表' : '展开列表'}
                            onClick={() =>
                              setExpandedProjects((current) => ({ ...current, [p.id]: !current[p.id] }))
                            }
                          >
                            {expanded ? <ChevronUp /> : <ChevronDown />}
                          </button>
                        )}
                      </div>
                      {expanded && !!episodes.length && (
                        <div className="episode-list" role="group" aria-label={p.name + '集数列表'}>
                          {episodes.map(({ episode, count }) => (
                            <ProjectEpisodeRow
                              key={episode}
                              project={p}
                              episode={episode}
                              count={count}
                              active={p.id === projectId && selectedEpisode === episode}
                              editable={access.isAdmin && episode <= (p.episodeCount ?? 0)}
                              select={() => {
                                choose(p.id)
                                setSelection({ id: p.id, episode })
                                navigate('workspace')
                              }}
                              onSaved={(episodeNames) =>
                                setProjects((current) =>
                                  current?.map((item) =>
                                    item.id === p.id ? { ...item, episodeNames } : item,
                                  ),
                                )
                              }
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  )
                })}
            </div>
          </aside>
          <main>
            <EpisodeProject.Provider value={project}>
              {project ? (
                tab === 'workspace' ? (
                  <Workspace
                    key={project.id}
                    project={project}
                    access={access}
                    settings={setDialog}
                    episode={selectedEpisode}
                    onClearEpisode={() => setSelection(undefined)}
                  />
                ) : tab === 'search' ? (
                  <SearchPanel project={project} access={access} />
                ) : (
                  <Jobs key={project.id} project={project} />
                )
              ) : projects?.length === 0 ? (
                <Empty title="建立第一个项目" hint="每个项目都有独立的物料库、资产库和访问权限。">
                  {access.isAdmin && (
                    <Button onClick={() => setDialog('create')}>
                      <Plus />
                      创建项目
                    </Button>
                  )}
                </Empty>
              ) : (
                <p className="muted">正在加载项目…</p>
              )}
            </EpisodeProject.Provider>
          </main>
        </div>
      )}
      {dialog === 'usage' && <Usage close={close} />}
      {dialog === 'create' && (
        <ProjectEditor
          close={() => {
            setFilter('')
            close()
          }}
        />
      )}
      {dialog === 'edit' && project && access?.isAdmin && (
        <ProjectEditor
          key={project.id}
          project={project}
          close={close}
          onDeleted={(id) => {
            const remaining = projects?.filter((p) => p.id !== id) ?? []
            setProjects(remaining)
            setFilter('')
            choose(remaining[0]?.id ?? '')
          }}
        />
      )}
      {dialog === 'permissions' && project && <Permissions project={project} close={close} />}
      <Toast />
    </>
  )
}
