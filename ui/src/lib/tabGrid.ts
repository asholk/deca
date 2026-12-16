export function tabGridColumns(count: number): number {
  return count === 4 ? 2 : count
}

export function tabGridTracks(count: number) {
  return {
    gridTemplateColumns: `repeat(${tabGridColumns(count)}, minmax(0, 1fr))`,
    gridTemplateRows: `repeat(${count === 4 ? 2 : 1}, minmax(0, 1fr))`,
  }
}

export function tabGridSlot(index: number, count: number) {
  const columns = tabGridColumns(count)
  return { gridColumnStart: index % columns + 1, gridRowStart: Math.floor(index / columns) + 1 }
}
