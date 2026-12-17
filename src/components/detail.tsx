'use client'
import { useState } from 'react'
import { ArrowUpRight, Download, RefreshCw } from 'lucide-react'
import { Button } from './ui/button'
import {
  api,
  creator,
  date,
  download,
  ErrorLine,
  kinds,
  Media,
  Modal,
  route,
  resolution,
  states,
  Submit,
  useData,
  useLibrary,
  useTask,
  type Item,
  type Tab,
} from './library'
import { Fields, fields } from './forms'

export function Detail({ item, close, refresh }: { item: Item; close: () => void; refresh: () => void }) {
  const target: Tab = item.type ? 'entities' : 'materials'
  const path = route(item.dramaId) + '/' + target + '/' + item.id
  const { data: row, error: loadingError } = useData<Item>(path)
  const [ranges, setRanges] = useState<Item['usableRanges']>()
  const { run, error, busy } = useTask()
  const notice = useLibrary((s) => s.notice)
  const editable = !row?.processingStatus || row.processingStatus === 'completed'
  const title = target === 'entities' ? '资产详情' : '物料详情'
  const rights = row?.technical?.rights
  const segments = ranges ?? row?.usableRanges ?? []
  return (
    <Modal wide title={title} close={close}>
      <ErrorLine error={loadingError} />
      {row ? (
        <div className="detail">
          <div>
            <div className="preview">
              <Media item={row} full />
            </div>
            {row.kind === 'video' && (
              <div className="filmstrip">
                {row.keyframes.map((src) => (
                  <img key={src} src={src} alt="视频代表帧" />
                ))}
              </div>
            )}
            <div className="row wrap">
              {row.fileUrl && (
                <Button size="sm" variant="outline" asChild>
                  <a href={download(row)}>
                    <Download />
                    下载原文件
                  </a>
                </Button>
              )}
              {row.sourceUrl && (
                <Button size="sm" variant="outline" asChild>
                  <a href={row.sourcePageUrl || row.sourceUrl} target="_blank" rel="noreferrer">
                    查看来源
                    <ArrowUpRight />
                  </a>
                </Button>
              )}
            </div>
            <dl>
              <dt>编号</dt>
              <dd>{row.id}</dd>
              <dt>类型</dt>
              <dd>{kinds[row.kind]}</dd>
              <dt>文件</dt>
              <dd>{row.fileName}</dd>
              {resolution(row) && (
                <>
                  <dt>分辨率</dt>
                  <dd>{resolution(row)} 像素</dd>
                </>
              )}
              {!!row.technical?.durationSec && (
                <>
                  <dt>时长</dt>
                  <dd>{row.technical.durationSec.toFixed(2)} 秒</dd>
                </>
              )}
              <dt>来源</dt>
              <dd>
                {row.searchKeyword
                  ? (row.sourceType === 'commons' ? 'Wikimedia Commons' : 'Tavily') +
                    ' · ' +
                    row.searchKeyword
                  : '本地上传'}
              </dd>
              <dt>创建人</dt>
              <dd>{creator(row.createdBy)}</dd>
              {rights?.artist && (
                <>
                  <dt>作者</dt>
                  <dd>{rights.artist}</dd>
                </>
              )}
              {(rights?.license || rights?.licenseUrl) && (
                <>
                  <dt>许可</dt>
                  <dd>
                    {rights.licenseUrl ? (
                      <a className="accent" href={rights.licenseUrl} target="_blank" rel="noreferrer">
                        {rights.license || '查看许可'}
                      </a>
                    ) : (
                      rights.license
                    )}
                  </dd>
                </>
              )}
              {rights?.attribution && (
                <>
                  <dt>署名</dt>
                  <dd>{rights.attribution}</dd>
                </>
              )}
              {rights?.credit && (
                <>
                  <dt>版权信息</dt>
                  <dd>{rights.credit}</dd>
                </>
              )}
              <dt>入库时间</dt>
              <dd>{date(row.createdAt)}</dd>
            </dl>
            {row.processingStatus && (
              <div className="row wrap">
                <small>处理状态 · {states[row.processingStatus]}</small>
                {(editable || row.processingStatus === 'failed') && (
                  <Button
                    disabled={busy}
                    variant="outline"
                    size="sm"
                    type="button"
                    onClick={() =>
                      void run(async () => {
                        await api(path + '/process', 'POST', {
                          operation: editable ? 'rebuildVector' : 'retry',
                        })
                        notice('已提交处理任务')
                        refresh()
                        close()
                      })
                    }
                  >
                    <RefreshCw />
                    {editable ? '重建向量' : '重试处理'}
                  </Button>
                )}
              </div>
            )}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const form = e.currentTarget,
                data = new FormData(form)
              const read = (field: string) => String(data.get(field) ?? '').trim()
              const list = (field: string) =>
                read(field)
                  .split(/[,，、]/)
                  .map((v) => v.trim())
                  .filter(Boolean)
              const info = {
                ...fields(form, target),
                status: Number(read('status')),
                ...(target === 'materials'
                  ? {
                      summary: read('summary'),
                      expressiveMeaning: read('expressiveMeaning'),
                      subjects: list('subjects'),
                      locations: list('locations'),
                      qualityIssues: list('qualityIssues'),
                      usableRanges: segments,
                    }
                  : {}),
              }
              void run(async () => {
                await api(path, 'PATCH', info)
                notice('已保存修改')
                refresh()
                close()
              })
            }}
          >
            <fieldset disabled={!editable || busy}>
              <Fields dramaId={row.dramaId} target={target} row={row} />
              {target === 'materials' && (
                <>
                  <label>
                    画面摘要
                    <textarea name="summary" rows={3} required defaultValue={row.summary || ''} />
                  </label>
                  <label>
                    表达含义
                    <textarea name="expressiveMeaning" rows={2} defaultValue={row.expressiveMeaning || ''} />
                  </label>
                  <label>
                    主体
                    <input name="subjects" defaultValue={row.subjects?.join('，')} />
                  </label>
                  <label>
                    地点
                    <input name="locations" defaultValue={row.locations?.join('，')} />
                  </label>
                  <label>
                    质量问题
                    <input name="qualityIssues" defaultValue={row.qualityIssues?.join('，')} />
                  </label>
                  {row.kind === 'video' && (
                    <div className="field">
                      <span>可用片段（秒）</span>
                      {segments.map((r, index) => (
                        <div className="row segment" key={index}>
                          {(['startSec', 'endSec', 'description'] as const).map((k, i) => (
                            <input
                              key={k}
                              aria-label={['开始', '结束', '片段说明'][i]}
                              required
                              type={i === 2 ? 'text' : 'number'}
                              min={0}
                              step="any"
                              value={r[k]}
                              onChange={(e) =>
                                setRanges(
                                  segments.map((s, n) =>
                                    n !== index
                                      ? s
                                      : { ...s, [k]: i === 2 ? e.target.value : Number(e.target.value) },
                                  ),
                                )
                              }
                            />
                          ))}
                          <button
                            type="button"
                            onClick={() => setRanges(segments.filter((_, n) => n !== index))}
                          >
                            移除
                          </button>
                        </div>
                      ))}
                      <Button
                        size="sm"
                        type="button"
                        variant="outline"
                        onClick={() =>
                          setRanges([
                            ...segments,
                            { startSec: 0, endSec: row.technical?.durationSec ?? 0, description: '' },
                          ])
                        }
                      >
                        添加片段
                      </Button>
                    </div>
                  )}
                </>
              )}
            </fieldset>
            <ErrorLine error={error} />
            {editable ? (
              <footer>
                <Submit busy={busy} label="保存修改" />
              </footer>
            ) : (
              <p className="muted">物料处理完成后可编辑</p>
            )}
          </form>
        </div>
      ) : (
        !loadingError && <p>加载详情中…</p>
      )}
    </Modal>
  )
}
