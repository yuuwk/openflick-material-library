'use client'
import { useEffect, useImperativeHandle, useRef, useState, type Ref, type RefObject } from 'react'
import { ChevronRight } from 'lucide-react'
import type { ArchiveEntryOptions } from '@/lib/material-library/contracts'
import type { ZipDirectoryEntry } from '@/lib/material-library/zip-directory'
import type { Tab } from './library'
import { Fields, fields, type FieldValues } from './forms'

export type ArchiveEntriesHandle = { values: () => ArchiveEntryOptions[] }

export function archiveEntryValues(
  entry: ZipDirectoryEntry,
  draft: FieldValues | undefined,
  target: Tab,
): ArchiveEntryOptions {
  return {
    path: entry.path,
    name: draft?.name,
    type: (draft?.type ?? (target === 'entities' ? 'character' : undefined)) as ArchiveEntryOptions['type'],
    referenceUse: draft?.referenceUse,
    applicableEpisodes: draft ? draft.applicableEpisodes : target === 'entities' ? '-1' : null,
    tags: draft?.tags ?? [],
    remark: draft?.remark ?? undefined,
  }
}

export function ArchiveEntries({
  ref,
  entries,
  target,
  dramaId,
  formRef,
}: {
  ref?: Ref<ArchiveEntriesHandle>
  entries: ZipDirectoryEntry[]
  target: Tab
  dramaId: string
  formRef: RefObject<HTMLFormElement | null>
}) {
  const [open, setOpen] = useState<string>()
  const drafts = useRef(new Map<string, FieldValues>())
  const expandedEntry = useRef<HTMLElement>(null)
  function saveOpen() {
    if (!open || !formRef.current) return
    const values = fields(formRef.current, target)
    drafts.current.set(open, {
      name: values.name,
      type: 'type' in values ? values.type : undefined,
      referenceUse: 'referenceUse' in values ? values.referenceUse : undefined,
      applicableEpisodes: values.applicableEpisodes,
      tags: values.tags,
      remark: values.remark,
    })
  }
  useImperativeHandle(ref, () => ({
    values: () => {
      saveOpen()
      return entries.map((entry) => archiveEntryValues(entry, drafts.current.get(entry.path), target))
    },
  }))
  useEffect(() => {
    if (open) expandedEntry.current?.scrollIntoView({ block: 'start' })
  }, [open])
  return (
    <div className="archive-list" aria-label="ZIP 文件逐项配置">
      <p className="hint">
        共 {entries.length} 个可上传文件。点击相对路径逐项填写，未填写的字段沿用默认规则。
      </p>
      {entries.map((entry, index) => {
        const expanded = open === entry.path
        const draft = drafts.current.get(entry.path)
        return (
          <section className="archive-entry" key={entry.path} ref={expanded ? expandedEntry : undefined}>
            <button
              type="button"
              className="archive-path"
              aria-expanded={expanded}
              aria-controls={'archive-entry-' + index}
              aria-label={'配置 ' + entry.path}
              onClick={() => {
                saveOpen()
                setOpen(expanded ? undefined : entry.path)
              }}
            >
              <ChevronRight className={expanded ? 'expanded' : ''} />
              <span title={entry.path}>{entry.path}</span>
              <small>{draft?.name || (target === 'entities' ? '待配置' : '自动盘点')}</small>
            </button>
            {expanded && (
              <div className="archive-fields" id={'archive-entry-' + index}>
                <Fields
                  target={target}
                  dramaId={dramaId}
                  archiveEntry
                  row={
                    draft ?? {
                      tags: [],
                      applicableEpisodes: target === 'entities' ? '-1' : null,
                    }
                  }
                />
              </div>
            )}
          </section>
        )
      })}
    </div>
  )
}
