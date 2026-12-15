'use client'
import { useState } from 'react'
import { Activity, RefreshCw, RotateCw, X } from 'lucide-react'
import { Button } from './ui/button'
import {
  api,
  date,
  Empty,
  ErrorLine,
  Modal,
  Pager,
  route,
  states,
  useData,
  useLibrary,
  useTask,
  type Page,
  type Project,
} from './library'
type Job = {
  id: string
  drama: { name: string }
  status: string
  title: string
  error: string | null
  createdAt: string
  items: { stage: string; status: string; error: string | null; originalPath: string }[]
}
type UsageRow = {
  id: string
  billingName: string
  model: string
  inputTokens: number
  outputTokens: number
  costCNY: string
  createdAt: string
}
export function Usage({ close }: { close: () => void }) {
  const [page, go] = useState(1)
  const { data, error } = useData<Page<UsageRow> & { summary: UsageRow }>('/usage?page=' + page)
  return (
    <Modal title="我的用量" close={close} wide>
      <ErrorLine error={error} />
      {data && (
        <>
          <p>
            共 {data.total} 次 · 输入 {data.summary.inputTokens ?? 0} / 输出 {data.summary.outputTokens ?? 0}{' '}
            Token · 估算 ¥{data.summary.costCNY ?? 0}
          </p>
          <small>仅统计本服务的调用，不从主站扣费。</small>
          <div className="history">
            {data.items.map((v) => (
              <div className="line" key={v.id}>
                <strong>{v.billingName}</strong>
                <small>
                  {v.model} · {v.inputTokens} / {v.outputTokens} Token
                </small>
                <span>¥{v.costCNY}</span>
                <small>{date(v.createdAt)}</small>
              </div>
            ))}
          </div>
          <Pager {...data} go={go} />
        </>
      )}
    </Modal>
  )
}
export function Jobs({ project }: { project: Project }) {
  const [page, go] = useState(1),
    [status, setStatus] = useState('all'),
    [all, change] = useState(false)
  const { revision, reload } = useLibrary()
  const { data, error } = useData<Page<Job>>(
    (all ? '' : route(project.id)) + '/jobs?page=' + page + '&status=' + status,
    revision,
    3500,
  )
  const task = useTask()
  function action(id: string, op: string) {
    void task.run(async () => {
      await api('/jobs/' + id + '/' + op, 'POST')
      reload()
    })
  }
  return (
    <>
      <div className="heading">
        <div>
          <div className="eyebrow">
            <Activity />
            处理进度
          </div>
          <h1>入库任务</h1>
        </div>
        <Button variant="outline" onClick={reload}>
          <RefreshCw />
          刷新
        </Button>
      </div>
      <div className="row wrap jobcontrols">
        <select
          aria-label="项目范围"
          value={all ? 'all' : 'current'}
          onChange={(e) => {
            change(e.target.value === 'all')
            go(1)
          }}
        >
          <option value="current">{project.name}</option>
          <option value="all">全部授权项目</option>
        </select>
        <select
          aria-label="任务状态"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value)
            go(1)
          }}
        >
          <option value="all">所有状态</option>
          {['queued', 'running', 'completed', 'partialFailed', 'failed', 'cancelled'].map((k) => (
            <option key={k} value={k}>
              {states[k]}
            </option>
          ))}
        </select>
        <small>共 {data?.total ?? 0} 个任务</small>
      </div>
      <ErrorLine error={error || task.error} />
      {data && !data.total && (
        <Empty title="暂无入库任务" hint="从本地上传或从搜索中心入库后，可在这里查看进度。" />
      )}
      <div className="jobs">
        {data?.items.map((j) => {
          const finished = j.items.filter((i) => ['created', 'reused', 'skipped'].includes(i.status)).length
          return (
            <details key={j.id}>
              <summary>
                <div>
                  <strong>{j.title}</strong>
                  <small>
                    {j.drama.name} · {date(j.createdAt)}
                  </small>
                </div>
                <span className={'state ' + j.status}>{states[j.status]}</span>
                <small>
                  {finished} / {j.items.length}
                </small>
                {['failed', 'partialFailed', 'cancelled'].includes(j.status) && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={task.busy}
                    onClick={(e) => {
                      e.preventDefault()
                      action(j.id, 'retry')
                    }}
                  >
                    <RotateCw />
                    重试
                  </Button>
                )}
                {['running', 'queued'].includes(j.status) && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={task.busy}
                    onClick={(e) => {
                      e.preventDefault()
                      action(j.id, 'cancel')
                    }}
                  >
                    <X />
                    取消
                  </Button>
                )}
              </summary>
              <div className="jobitems">
                <small>任务 #{j.id}</small>
                {j.error && <p className="danger">{j.error}</p>}
                {j.items.map((i, n) => (
                  <div className="line" key={n}>
                    <span>{i.originalPath}</span>
                    <small>
                      {states[i.stage]} · {states[i.status]}
                    </small>
                    {i.error && <span className="danger">{i.error}</span>}
                  </div>
                ))}
              </div>
            </details>
          )
        })}
      </div>
      {data && <Pager {...data} go={go} />}
    </>
  )
}
