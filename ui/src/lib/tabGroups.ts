import type { Tab } from './tabs'

export interface TabGroup {
  id: string
  name: string
  tabIds: string[]
}

const KEY = 'caprock.app.tab-groups'
export const GROUP_LIMIT = 4

export function loadTabGroups(): TabGroup[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(raw) ? raw.filter((g): g is TabGroup => g && typeof g.id === 'string' &&
      typeof g.name === 'string' && Array.isArray(g.tabIds) && g.tabIds.every((id: unknown) => typeof id === 'string')) : []
  } catch {
    return []
  }
}

export function saveTabGroups(groups: readonly TabGroup[]): void {
  try { localStorage.setItem(KEY, JSON.stringify(groups)) } catch { /* not kept */ }
}

/** Leave each tab in at most one group, and discard empty groups. */
export function liveTabGroups(groups: readonly TabGroup[], tabs: readonly Pick<Tab, 'id'>[]): TabGroup[] {
  const available = new Set(tabs.map((tab) => tab.id))
  const claimed = new Set<string>()
  return groups.flatMap((group) => {
    const tabIds: string[] = []
    for (const id of group.tabIds) {
      if (tabIds.length === GROUP_LIMIT) break
      if (!available.has(id) || claimed.has(id)) continue
      claimed.add(id)
      tabIds.push(id)
    }
    return tabIds.length ? [{ ...group, tabIds }] : []
  })
}

/** Keep each group together, followed by the ungrouped tabs in their strip order. */
export function packTabGroups(tabs: readonly Tab[], groups: readonly TabGroup[]): Tab[] {
  const byId = new Map(tabs.map((tab) => [tab.id, tab]))
  const groupedIds = groups.flatMap((group) => group.tabIds)
  const grouped = new Set(groupedIds)
  return [...groupedIds.flatMap((id) => byId.get(id) ?? []), ...tabs.filter((tab) => !grouped.has(tab.id))]
}

export function moveTabToGroup(groups: readonly TabGroup[], tabId: string, groupId?: string): TabGroup[] {
  const destination = groups.find((group) => group.id === groupId)
  if (destination && (destination.tabIds.length >= GROUP_LIMIT || destination.tabIds.includes(tabId))) return [...groups]
  return groups.flatMap((group) => {
    const tabIds = group.id === destination?.id ? [...group.tabIds, tabId] : group.tabIds.filter((id) => id !== tabId)
    return tabIds.length ? [{ ...group, tabIds }] : []
  })
}

export function createTabGroup(groups: readonly TabGroup[], ids: readonly string[], id: string): TabGroup[] {
  const tabIds = [...new Set(ids)].slice(0, GROUP_LIMIT)
  const existing = new Set(groups.map((group) => group.name))
  let number = 1
  while (existing.has(`Group ${number}`)) number++
  const rest = groups.flatMap((group) => {
    const remaining = group.tabIds.filter((tabId) => !tabIds.includes(tabId))
    return remaining.length ? [{ ...group, tabIds: remaining }] : []
  })
  return tabIds.length ? [...rest, { id, name: `Group ${number}`, tabIds }] : rest
}
