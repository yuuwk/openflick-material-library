import type { InputHTMLAttributes } from 'react'

export function sanitizeEpisodesInput(value: string) {
  const normalized = value.replaceAll('，', ',').replace(/\s+/g, '')
  if (normalized.startsWith('-'))
    return normalized
      .replace(/[^0-9,\-]/g, '')
      .replace(/,+/g, ',')
      .replace(/^,/, '')
  return normalized
    .replace(/[^0-9,]/g, '')
    .replace(/,+/g, ',')
    .replace(/^,/, '')
}

export function EpisodeInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      inputMode="numeric"
      autoComplete="off"
      pattern="-1|[0-9]+(,[0-9]+)*"
      title="请输入正整数集数，用英文逗号分隔；-1 表示当前及未来所有集数"
      onInput={(event) => {
        event.currentTarget.value = sanitizeEpisodesInput(event.currentTarget.value)
        props.onInput?.(event)
      }}
    />
  )
}
