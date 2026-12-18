'use client'
import { useImperativeHandle, useState, type MouseEvent, type Ref, type RefObject } from 'react'
import type { ArchiveEntryOptions } from '@/lib/material-library/contracts'
import type { ZipDirectoryEntry } from '@/lib/material-library/zip-directory'
import { types, uses, type Tab } from './library'
import type { FieldValues } from './forms'
import { EpisodeInput } from './episode-input'

export type ArchiveEntriesHandle = { values: () => ArchiveEntryOptions[] }

export function archiveEntryValues(
  entry: ZipDirectoryEntry,
  draft: FieldValues | undefined,
  target: Tab,
): ArchiveEntryOptions {
  return {
    path: entry.path,
    name: draft?.name?.trim() || undefined,
    type: (draft?.type ?? (target === 'entities' ? 'character' : undefined)) as ArchiveEntryOptions['type'],
    referenceUse: draft?.referenceUse,
    applicableEpisodes: draft ? draft.applicableEpisodes : target === 'entities' ? '-1' : null,
    tags: draft?.tags ?? [],
    remark: draft?.remark?.trim() || undefined,
  }
}

export function ArchiveEntries({
  ref,
  entries,
  target,
  formRef,
}: {
  ref?: Ref<ArchiveEntriesHandle>
  entries: ZipDirectoryEntry[]
  target: Tab
  formRef: RefObject<HTMLFormElement | null>
}) {
  const entity = target === 'entities'
  const [selected, setSelected] = useState<string[]>([])
  const [textValues, setTextValues] = useState<Record<string, string>>({})
  const useField = entity ? 'type' : 'referenceUse'
  const columns = [
    ['name', entity ? '资产名称' : '物料名称'],
    [useField, entity ? '资产类型' : '参考用途'],
    ['episodes', '适用集数'],
    ['tags', '标签'],
    ['remark', '备注'],
  ]

  function toggleCell(name: string) {
    setSelected((cells) => cells.includes(name) ? cells.filter((cell) => cell !== name) : [...cells, name])
  }

  function selectDropdownCell(event: MouseEvent<HTMLSelectElement>, name: string) {
    if (!event.ctrlKey || event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.focus()
    toggleCell(name)
  }

  function updateValue(name: string, value: string) {
    const isText = (cell: string) => /-(name|tags|remark)$/.test(cell)
    const cells = !selected.includes(name) ? [name] : selected.filter((cell) =>
      isText(name) ? isText(cell) : cell.endsWith(name.slice(name.lastIndexOf('-'))),
    )
    const sharedValue = cells.some((cell) => cell.endsWith('-name')) ? value.slice(0, 255) : value
    setTextValues((previous) => ({
      ...previous,
      ...Object.fromEntries(cells.map((cell) => [cell, sharedValue])),
    }))
  }

  function textInput(name: string, label: string, placeholder: string, maxLength?: number) {
    return (
      <input
        name={name}
        aria-label={label}
        placeholder={placeholder}
        maxLength={maxLength}
        value={textValues[name] ?? ''}
        data-batch-selected={selected.length > 1 && selected.includes(name) ? true : undefined}
        onClick={(event) => {
          if (event.ctrlKey) {
            toggleCell(name)
          } else if (!selected.includes(name)) {
            setSelected([name])
          }
        }}
        onChange={(event) => updateValue(name, event.currentTarget.value)}
      />
    )
  }
  useImperativeHandle(ref, () => ({
    values: () => {
      const data = new FormData(formRef.current ?? undefined)
      return entries.map((entry, index) => {
        const read = (field: string) => String(data.get('archive-' + index + '-' + field) ?? '').trim()
        return archiveEntryValues(entry, {
          name: read('name'),
          type: read('type') || undefined,
          referenceUse: Number(read('referenceUse')) || null,
          applicableEpisodes: read('episodes') || null,
          tags: [...new Set(read('tags').split(/[,，]/).map((tag) => tag.trim()).filter(Boolean))],
          remark: read('remark'),
        }, target)
      })
    },
  }), [entries, formRef, target])

  return (
    <section className="archive-list" aria-label="ZIP 文件配置">
      <p className="hint">
        共 {entries.length} 个文件。点击表头选中整列，按住 Ctrl 并点击左键可多选。
        {selected.length > 0 && (
          <button type="button" className="archive-clear-selection" onClick={() => setSelected([])}>
            清除选中（{selected.length}）
          </button>
        )}
      </p>
      <div className="archive-table-scroll" tabIndex={0} aria-label="ZIP 配置表，可横向滚动">
        <table className="archive-table">
          <thead>
            <tr>
              <th scope="col">素材路径</th>
              {columns.map(([field, title]) => {
                const cells = entries.map((_, index) => 'archive-' + index + '-' + field)
                const allSelected = cells.every((cell) => selected.includes(cell))
                return (
                  <th scope="col" key={field}>
                    <button type="button" className="archive-column-select" aria-pressed={allSelected}
                      onClick={() => setSelected(allSelected ? [] : cells)}>
                      {title}
                    </button>
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {entries.map((entry, index) => {
              const prefix = 'archive-' + index + '-'
              const label = (field: string) => entry.path + ' ' + field
              return (
                <tr key={entry.path}>
                  <th scope="row" title={entry.path}><span>{entry.path}</span></th>
                  <td>
                    {textInput(prefix + 'name', label(entity ? '资产名称' : '物料名称'), '默认名称', 255)}
                  </td>
                  <td>
                    <select name={prefix + useField}
                      aria-label={label(entity ? '资产类型' : '参考用途')}
                      value={textValues[prefix + useField] ?? (entity ? 'character' : '')}
                      data-batch-selected={selected.includes(prefix + useField) || undefined}
                      onMouseDown={(event) => selectDropdownCell(event, prefix + useField)}
                      onChange={(event) => updateValue(prefix + useField, event.currentTarget.value)}>
                      {!entity && <option value="">自动识别</option>}
                      {Object.entries(entity ? types : uses).map(([value, text]) => (
                        <option key={value} value={value}>{text}</option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <EpisodeInput compact name={prefix + 'episodes'} label={label('适用集数')}
                      value={textValues[prefix + 'episodes'] ?? (entity ? '-1' : '')}
                      batchSelected={selected.includes(prefix + 'episodes')}
                      onCtrlSelect={() => toggleCell(prefix + 'episodes')}
                      onValueChange={(value) => updateValue(prefix + 'episodes', value)} />
                  </td>
                  <td>
                    {textInput(prefix + 'tags', label('标签'), '逗号分隔', 10000)}
                  </td>
                  <td>
                    {textInput(prefix + 'remark', label('备注'), '选填', 10000)}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}
