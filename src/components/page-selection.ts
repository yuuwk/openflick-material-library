export function allPageSelected(selected: number[], indexes: number[]) {
  return indexes.length > 0 && indexes.every((index) => selected.includes(index))
}

export function mergePageSelection(selected: number[], indexes: number[], checked: boolean) {
  if (checked) return [...new Set([...selected, ...indexes])]
  const page = new Set(indexes)
  return selected.filter((index) => !page.has(index))
}
