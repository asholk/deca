import { useEffect, useRef, useState } from 'react'
import { api, errText, isPairedDevice, type ChatFile } from '@/lib/api'
import { fileName } from '@/lib/chats'
import { matchesNotAfter } from '@/lib/notAfter'
import { parseDoc } from './Prose'
import { ActionMenu, type ActionMenuItem } from './ActionMenu'
import { MoreIcon } from './AppIcons'

const IMAGE = 'png|jpe?g|gif|webp|avif|svg|bmp|ico'
const VIDEO = 'mp4|m4v|mov|webm'
const DOCUMENT = 'markdown|mdx?|html?|pdf|txt|csv|tsv|json|log|docx?|xlsx?|pptx?|odt|ods|odp|rtf|mp3|wav|m4a|flac|ogg|zip|7z|rar'
const images = new RegExp(`\\.(?:${IMAGE})$`, 'i')
const videos = new RegExp(`\\.(?:${VIDEO})$`, 'i')
const nativeFile = new RegExp(`\\.(?:${IMAGE}|${VIDEO}|${DOCUMENT})$`, 'i')
const printedFile = new RegExp(`(?:[a-z]:[\\\\/]|\\.?[\\\\/])?(?:[\\w@+.-]+[\\\\/])*[\\w@+-][\\w@+.-]*\\.(?:${IMAGE}|${VIDEO}|${DOCUMENT})(?![\\w/\\\\-])`, 'gi')
const fileSuffix = /\.[\p{L}\p{N}][\p{L}\p{N}_+-]*$/u

export function localArtifacts(): boolean {
  return import.meta.env.VITE_CAPROCK_REMOTE !== '1' && !isPairedDevice() &&
    !new URLSearchParams(location.search).has('machine')
}

export function artifactUrl(sessionId: string, path: string): string {
  return `/v1/sessions/${encodeURIComponent(sessionId)}/artifact?path=${encodeURIComponent(path)}`
}

function artifactPath(raw: string, cwd: string, markdown: boolean): string {
  let name = raw.trim().replace(/^@/, '').replace(/[?#].*$/, '').replace(/:\d+(?::\d+)?$/, '')
  if (markdown) {
    try { name = decodeURIComponent(name) } catch { return '' }
  }
  name = name.replace(/\\/g, '/')
  if (name.startsWith('//') && !cwd.startsWith('\\\\')) return ''
  if (/^(?:[a-z]:\/|\/)/i.test(name)) {
    const root = cwd.replace(/\\/g, '/').replace(/\/+$/, '') + '/'
    const windows = /^[a-z]:\/|^\/\//i.test(root)
    if (!(windows ? name.toLowerCase().startsWith(root.toLowerCase()) : name.startsWith(root))) return ''
    name = name.slice(root.length)
  }
  name = name.replace(/^\.\//, '')
  return !/[:*<>|\r\n]/.test(name) && fileSuffix.test(name) &&
    name.split('/').every((part) => part && !part.startsWith('.')) ? name : ''
}

type ReplyArtifact = { path: string; label: string }

/** Reuse the reply parser so examples in code blocks never become previews. */
export function replyArtifacts(text: string, cwd: string): ReplyArtifact[] {
  const files = new Map<string, ReplyArtifact>()
  const note = (raw: string, label = '', markdown = false) => {
    const path = artifactPath(raw, cwd, markdown)
    if (path && !files.has(path)) files.set(path, { path, label: label || fileName(path) })
  }
  for (const block of parseDoc(text, { reply: true })) {
    const parts = block.kind === 'table' ? [...(block.head ?? []).flat(), ...block.rows.flat(2)] :
      'parts' in block ? block.parts : []
    for (const part of parts) {
      if (part.image || part.href !== undefined) note(part.src ?? part.href ?? '', part.text, true)
      else if (part.code) {
        if (nativeFile.test(part.text) || /[\\/]/.test(part.text)) note(part.text)
      } else {
        for (const m of matchesNotAfter(part.text, printedFile, /[\w/\\.%~:-]/)) note(m[0])
      }
    }
  }
  return [...files.values()]
}

export function ArtifactActions({ sessionId, path, corner = false }: { sessionId: string; path: string; corner?: boolean }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)
  const run = async (action: 'app' | 'folder' | 'telegram') => {
    setBusy(true)
    setError('')
    try {
      if (action === 'telegram') {
        await api.sendSessionArtifact(sessionId, path)
        setSent(true)
      } else {
        await api.openSessionArtifact(sessionId, path, action)
      }
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }
  const items: ActionMenuItem[] = [
    { label: 'Show in folder', run: () => void run('folder'), disabled: busy },
    { label: 'Send to my Telegram', run: () => void run('telegram'), disabled: busy || sent },
  ]
  if (nativeFile.test(path)) items.unshift({ label: 'Open in app', run: () => void run('app'), disabled: busy })
  return (
    <>
      <ActionMenu label={`Actions for ${fileName(path)}`} icon={<MoreIcon size={17} />} items={items}
        className={`grid h-8 w-8 shrink-0 place-items-center rounded-[6px] text-fg-muted hover:bg-panel-2 hover:text-fg ${corner ? 'absolute right-3 top-3 border border-border bg-panel/95 shadow-sm' : ''}`} />
      {sent && <p role="status" className="text-[12px] text-ok">Sent to Telegram</p>}
      {error && <p role="alert" className="text-[12px] text-danger">{error}</p>}
    </>
  )
}

function ArtifactPreview({ sessionId, path, label, video, local }: ReplyArtifact & { sessionId: string; video: boolean; local: boolean }) {
  const [active, setActive] = useState(false)
  const [blobUrl, setBlobUrl] = useState('')
  const [error, setError] = useState('')
  const placeholder = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const el = placeholder.current
    if (local || video || !el) return
    if (typeof IntersectionObserver === 'undefined') { setActive(true); return }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) { setActive(true); observer.disconnect() }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [local, video])
  useEffect(() => {
    if (local || !active) return
    const abort = new AbortController()
    let url = ''
    api.chatFile(sessionId, path, abort.signal).then((blob) => {
      if (abort.signal.aborted) return
      url = URL.createObjectURL(blob)
      setBlobUrl(url)
    }).catch((e: unknown) => { if (!abort.signal.aborted) setError(errText(e)) })
    return () => {
      abort.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [active, local, path, sessionId])
  if (error) return <p className="text-[12px] text-fg-muted">{error}</p>
  const src = local ? artifactUrl(sessionId, path) : blobUrl
  if (!src) {
    if (!active && video) {
      return <button type="button" className="link self-start" onClick={() => setActive(true)}>Load video</button>
    }
    return <span ref={placeholder} className="block h-6 text-[12px] text-fg-muted">{active && 'Loading preview…'}</span>
  }
  const fail = () => setError('Preview unavailable')
  return video
    ? <video src={src} aria-label={label} controls playsInline preload="none" onError={fail} className="block max-h-[360px] w-full rounded-[6px] bg-black" />
    : <img src={src} alt={label} loading="lazy" decoding="async" onError={fail} className="block h-auto w-full rounded-[6px]" />
}

export function ChatArtifacts({ sessionId, cwd, text, files }: { sessionId: string; cwd?: string; text: string; files?: readonly ChatFile[] }) {
  if (!cwd) return null
  const local = localArtifacts()
  if (!local && !files?.length) return null
  const refs = replyArtifacts(text, cwd).filter(({ path }) => local ||
    files?.some((file) => file.path === path && (file.kind === 'image' || file.kind === 'video')))
  if (!refs.length) return null
  return (
    <ul className="mt-2 grid w-full min-w-0 gap-2" aria-label="Files in this reply">
      {refs.map((ref) => {
        const video = videos.test(ref.path)
        const preview = video || images.test(ref.path)
        return (
          <li key={ref.path} className="relative grid min-w-0 gap-2 rounded-[8px] border border-border bg-bg p-2.5">
            {preview && <ArtifactPreview sessionId={sessionId} {...ref} video={video} local={local} />}
            <div className={`flex min-w-0 items-center gap-2 ${preview || !local ? '' : 'min-h-8'}`}>
              <p className="min-w-0 flex-1 truncate text-[12px] text-fg-muted" title={ref.path}>{fileName(ref.path)}</p>
              {local && <ArtifactActions sessionId={sessionId} path={ref.path} corner={preview} />}
            </div>
          </li>
        )
      })}
    </ul>
  )
}
