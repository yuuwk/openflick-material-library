'use client'
import { useRef, useState } from 'react'
import { FilePlus2, Plus, Search, X, Link2, UploadCloud } from 'lucide-react'
import { Button } from './ui/button'
import {
  api,
  ErrorLine,
  Media,
  Modal,
  Pager,
  route,
  Submit,
  types,
  useData,
  useLibrary,
  uses,
  useTask,
  type Item,
  type Tab,
  type Page,
} from './library'
import { EpisodeInput } from './episode-input'
import { ArchiveEntries, type ArchiveEntriesHandle } from './archive-entries'
import { readZipDirectory, type ZipDirectoryEntry } from '@/lib/material-library/zip-directory'
import { isMediaFile } from '@/lib/material-library/upload-rules'

export function Tags({ dramaId, initial = [] }: { dramaId: string; initial?: string[] }) {
  const { data } = useData<string[]>(route(dramaId) + '/tags')
  const [values, setValues] = useState(initial),
    [text, setText] = useState('')
  const combined = [
    ...new Set([
      ...values,
      ...text
        .split(/[,，]/)
        .map((v) => v.trim())
        .filter(Boolean),
    ]),
  ]
  function commit() {
    setValues(combined)
    setText('')
  }
  return (
    <div className="field">
      <span>标签</span>
      <input type="hidden" name="tags" value={JSON.stringify(combined)} />
      <div className="tagbox">
        {values.map((v) => (
          <button key={v} type="button" onClick={() => setValues(values.filter((t) => t !== v))}>
            {v}
            <X size={12} />
          </button>
        ))}
        <input
          aria-label="标签"
          value={text}
          list="tag-options"
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (!e.nativeEvent.isComposing && ['Enter', ',', '，'].includes(e.key)) {
              e.preventDefault()
              commit()
            }
          }}
          placeholder="输入标签后按回车或逗号"
        />
        <datalist id="tag-options">
          {data
            ?.filter((t) => !values.includes(t))
            .map((t) => (
              <option key={t} value={t} />
            ))}
        </datalist>
      </div>
    </div>
  )
}

function Picker({
  dramaId,
  initial,
  save,
  close,
}: {
  dramaId: string
  initial: Item[]
  save: (items: Item[]) => void
  close: () => void
}) {
  const [query, setQuery] = useState(''),
    [page, setPage] = useState(1),
    [selected, setSelected] = useState(initial)
  const { data, error } = useData<Page<Item>>(
    route(dramaId) +
      '/materials?status=all&pageSize=12&page=' +
      page +
      '&keyword=' +
      encodeURIComponent(query),
  )
  return (
    <Modal title="选择关联物料" wide close={close}>
      <div className="searchbox">
        <Search />
        <input
          placeholder="搜索项目内的物料名称、标签或备注"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setPage(1)
          }}
        />
      </div>
      <ErrorLine error={error} />
      <div className="pickgrid">
        {data?.items.map((row) => {
          const checked = selected.some((v) => v.id === row.id)
          return (
            <button
              type="button"
              className={checked ? 'picked' : ''}
              key={row.id}
              aria-pressed={checked}
              onClick={() =>
                setSelected(checked ? selected.filter((v) => v.id !== row.id) : [...selected, row])
              }
            >
              <div className="thumb">
                <Media item={row} />
              </div>
              <strong>{row.name}</strong>
              <small>#{row.id}</small>
            </button>
          )
        })}
      </div>
      {data && !data.total && <p>没有匹配的物料</p>}
      {data && <Pager {...data} go={setPage} />}
      <footer>
        <span className="muted">已选 {selected.length} 项</span>
        <Button type="button" onClick={() => save(selected)}>
          确认关联
        </Button>
      </footer>
    </Modal>
  )
}
export function Associations({ dramaId, initial = [] }: { dramaId: string; initial?: Item[] }) {
  const [selected, setSelected] = useState(initial),
    [open, setOpen] = useState(false)
  return (
    <div className="field">
      <div className="row spread">
        <span>关联物料 · {selected.length}</span>
        <Button size="sm" type="button" variant="outline" onClick={() => setOpen(true)}>
          <Plus />
          选择物料
        </Button>
      </div>
      <input type="hidden" name="materialIds" value={selected.map((v) => v.id).join(',')} />
      {!!selected.length && (
        <div className="references">
          {selected.map((row) => (
            <div key={row.id} title={'#' + row.id}>
              <a
                target="_blank"
                rel="noreferrer"
                title={'打开 ' + row.name}
                href={row.fileUrl || row.sourceUrl}
              >
                <div className="thumb">
                  <Media item={row} />
                </div>
                <span>{row.name}</span>
              </a>
              <button
                type="button"
                onClick={() => setSelected(selected.filter((v) => v.id !== row.id))}
                aria-label={'解除关联 ' + row.name}
              >
                <X size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
      {open && (
        <Picker
          dramaId={dramaId}
          initial={selected}
          save={(s) => {
            setSelected(s)
            setOpen(false)
          }}
          close={() => setOpen(false)}
        />
      )}
    </div>
  )
}
export type FieldValues = Partial<
  Pick<
    Item,
    'name' | 'type' | 'referenceUse' | 'applicableEpisodes' | 'tags' | 'remark' | 'materials' | 'status'
  >
>
export function Fields({
  target,
  dramaId,
  row,
  multiple = false,
  archiveEntry = false,
}: {
  target: Tab
  dramaId: string
  row?: FieldValues
  multiple?: boolean
  archiveEntry?: boolean
}) {
  const entity = target === 'entities'
  return (
    <>
      {!multiple && (
        <label>
          {entity ? '资产名称' : '物料名称'}
          <input
            name="name"
            defaultValue={row?.name}
            required={!!row && !archiveEntry}
            maxLength={255}
            placeholder={entity ? '默认使用文件名或搜索结果标题' : '留空由 AI 根据内容命名'}
          />
        </label>
      )}
      <div className="columns">
        {entity ? (
          <label>
            资产类型
            <select name="type" defaultValue={row?.type || 'character'}>
              {Object.entries(types).map(([k, v]) => (
                <option value={k} key={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label>
            参考用途
            <select name="referenceUse" defaultValue={row?.referenceUse ?? ''}>
              <option value="">{row ? '待补充' : '自动识别'}</option>
              {Object.entries(uses).map(([k, v]) => (
                <option value={k} key={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          适用集数
          <EpisodeInput
            name="applicableEpisodes"
            defaultValue={row ? (row.applicableEpisodes ?? '') : entity ? '-1' : ''}
            placeholder="1,2,3 或 -1 表示全集"
            required={entity}
          />
        </label>
      </div>
      <Tags dramaId={dramaId} initial={row?.tags} />
      {entity && !archiveEntry && <Associations dramaId={dramaId} initial={row?.materials} />}
      <label>
        备注
        <textarea
          name="remark"
          rows={2}
          placeholder="填写参考说明或使用要求"
          defaultValue={row?.remark ?? ''}
        />
      </label>
      {row && !archiveEntry && (
        <label>
          使用状态
          <select name="status" defaultValue={row.status}>
            <option value="0">使用中</option>
            <option value="1">停用</option>
          </select>
        </label>
      )}
    </>
  )
}
export function fields(form: HTMLFormElement, target: Tab) {
  const values = new FormData(form),
    read = (key: string) => String(values.get(key) ?? '').trim()
  return {
    ...(read('name') ? { name: read('name') } : {}),
    ...(target === 'entities'
      ? { type: read('type'), materialIds: read('materialIds') }
      : { referenceUse: Number(read('referenceUse')) || null }),
    applicableEpisodes: read('applicableEpisodes').replaceAll('，', ',') || null,
    tags: JSON.parse(read('tags')) as string[],
    remark: read('remark'),
  }
}
export type Selection = { historyId: string; indexes: number[] }
export function ImportDialog({
  dramaId,
  projectName,
  target,
  selection,
  close,
  success,
}: {
  dramaId: string
  projectName: string
  target: Tab
  selection?: Selection
  close: () => void
  success: () => void
}) {
  const entity = target === 'entities',
    label = entity ? '资产' : '物料'
  const [files, setFiles] = useState<File[]>([]),
    picker = useRef<HTMLInputElement>(null)
  const [progress, setProgress] = useState('')
  const [archive, setArchive] = useState<{ file: File; entries: ZipDirectoryEntry[] }>()
  const [fileError, setFileError] = useState(''),
    [reading, setReading] = useState(false)
  const formRef = useRef<HTMLFormElement>(null),
    archiveRef = useRef<ArchiveEntriesHandle>(null),
    selectionVersion = useRef(0)
  const { run, error, busy, clear } = useTask()
  const { notice, watch } = useLibrary()
  const hasZip = files.some((file) => file.name.toLowerCase().endsWith('.zip'))
  const multiple = selection
    ? selection.indexes.length > 1
    : files.length > 1 || files[0]?.name.toLowerCase().endsWith('.zip')
  async function chooseFiles(selected: File[]) {
    const version = ++selectionVersion.current
    setFiles(selected)
    setArchive(undefined)
    setFileError('')
    setReading(false)
    clear()
    if (!selected.some((file) => file.name.toLowerCase().endsWith('.zip'))) return
    if (selected.length !== 1) {
      setFileError('ZIP 逐项配置时请只选择一个 ZIP，其他文件可另行上传')
      return
    }
    setReading(true)
    try {
      const entries = (await readZipDirectory(selected[0])).filter(
        (entry) => !entity || isMediaFile(entry.path),
      )
      if (!entries.length) throw new Error(entity ? 'ZIP 中没有可上传的图片或视频' : 'ZIP 中没有可上传的文件')
      if (version === selectionVersion.current) setArchive({ file: selected[0], entries })
    } catch (cause) {
      if (version === selectionVersion.current)
        setFileError(cause instanceof Error ? cause.message : 'ZIP 目录读取失败，请重新选择文件')
    } finally {
      if (version === selectionVersion.current) setReading(false)
    }
  }
  return (
    <Modal
      title={selection ? '加入' + label + '库' : '上传' + label}
      close={() => {
        if (!busy) close()
      }}
    >
      <form
        ref={formRef}
        onSubmit={(event) => {
          event.preventDefault()
          const path = route(dramaId) + '/import'
          void run(async () => {
            const archiveEntries = hasZip ? archiveRef.current?.values() : undefined
            if (hasZip && (!archive || !archiveEntries?.length))
              throw new Error(fileError || 'ZIP 目录尚未读取完成，请稍后重试')
            const input = hasZip
              ? {
                  target,
                  materialIds: String(new FormData(event.currentTarget).get('materialIds') ?? ''),
                  archiveEntries,
                }
              : { target, ...fields(event.currentTarget, target) }
            if (selection) {
              await api(path, 'POST', { ...selection, input })
              watch(dramaId)
            } else {
              if (!files.length) throw new Error('请先选择文件')
              for (const [i, file] of files.entries()) {
                setProgress('上传中 ' + (i + 1) + ' / ' + files.length)
                const data = new FormData()
                data.set('options', JSON.stringify(input))
                data.set('file', file)
                await api(path, 'POST', data)
                watch(dramaId)
                setFiles(files.slice(i + 1))
              }
            }
            notice('已提交，可在入库任务查看进度')
            success()
          })
        }}
      >
        <div className="hint">
          <Link2 size={15} /> {projectName} / {label}库{' '}
          {selection && ' · 已选 ' + selection.indexes.length + ' 项'}
        </div>
        {!selection && (
          <>
            <input
              type="file"
              aria-label="上传文件"
              multiple
              hidden
              ref={picker}
              accept={entity ? 'image/*,video/*,.zip' : 'image/*,video/*,.zip,.pdf,.docx,.txt,.md'}
              onChange={(e) => {
                const selected = Array.from(e.target.files ?? [])
                e.currentTarget.value = ''
                void chooseFiles(selected)
              }}
            />
            <button
              type="button"
              className="drop"
              onClick={() => picker.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault()
                void chooseFiles(Array.from(e.dataTransfer.files))
              }}
            >
              {files.length ? <FilePlus2 /> : <UploadCloud />}
              <strong>
                {files.length
                  ? files.length === 1
                    ? files[0].name
                    : '已选择 ' + files.length + ' 个文件'
                  : '点击选择或拖入文件'}
              </strong>
              <small>
                {hasZip
                  ? reading
                    ? '正在读取 ZIP 目录，不解压文件内容'
                    : 'ZIP 按其中的相对路径逐项配置'
                  : entity
                    ? '每张图片或视频建立一条资产，也可上传 ZIP'
                    : '图片、视频、PDF、DOCX、TXT、Markdown 或 ZIP'}
              </small>
            </button>
          </>
        )}
        {!hasZip && <Fields dramaId={dramaId} target={target} multiple={multiple} />}
        {archive && (
          <ArchiveEntries
            key={archive.file.name + ':' + archive.file.lastModified}
            ref={archiveRef}
            entries={archive.entries}
            target={target}
            dramaId={dramaId}
            formRef={formRef}
          />
        )}
        {archive && entity && <Associations dramaId={dramaId} />}
        <ErrorLine error={error || fileError} />
        <footer>
          {busy && <small>{progress}</small>}
          <Button type="button" variant="outline" disabled={busy} onClick={close}>
            取消
          </Button>
          <Submit
            busy={busy}
            label="确认入库"
            disabled={!selection && (!!fileError || reading || (hasZip && !archive))}
          />
        </footer>
      </form>
    </Modal>
  )
}
