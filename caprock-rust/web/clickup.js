// The relay owns its group. Never infer a destination from a linked session.
function destination(value) {
  if (typeof value?.chat !== 'string' || !/^-[1-9]\d*$/.test(value.chat) ||
      !Number.isSafeInteger(value.thread) || value.thread <= 1) throw new Error('Invalid ClickUp destination')
  return { chat: value.chat, thread: value.thread }
}

export async function clickUpDestination(api) {
  return destination(await api('clickup/destination'))
}

export async function setClickUpDestination(api, next, previous) {
  const { chat, thread } = destination(next)
  if (chat !== destination(previous).chat) throw new Error('Invalid ClickUp group')
  const actual = destination(await api('clickup/destination', 'POST', { chat, thread, previous: previous.thread }))
  if (actual.chat !== chat || actual.thread !== thread) throw new Error('Unconfirmed ClickUp destination')
  return actual
}

// Only interpret the relay header. Message text may contain the same labels.
export function parseNotification(text) {
  const result = { title: '', actor: '', task: '', list: '', dialog: '', body: text }
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  if (!lines[0].startsWith('ClickUp · ')) return result
  result.title = lines.shift().slice('ClickUp · '.length)
  const fields = new Map([['\u041e\u0442 \u043a\u043e\u0433\u043e', 'actor'], ['\u0417\u0430\u0434\u0430\u0447\u0430', 'task'], ['\u0414\u0438\u0430\u043b\u043e\u0433', 'dialog'], ['\u0421\u043f\u0438\u0441\u043e\u043a', 'list']])
  while (lines[0]) {
    const [label, ...value] = lines[0].split(' — ')
    if (!fields.has(label) || !value.length) break
    result[fields.get(label)] = value.join(' — ')
    lines.shift()
  }
  if (result.dialog === '\u041b\u0438\u0447\u043d\u044b\u0439 \u0447\u0430\u0442 \u0441 ' + result.actor) result.dialog = ''
  result.body = lines.join('\n').trim()
  return result
}

// The workspace provides shared UI primitives and the current access check.
export function clickUpWidget({ $, api, button, enabled, glyph, node, selectedLanguage, stored, t, updateRows }) {
  let inboxPending = false
  let inboxItems = []
  let inboxSignature = ''
  const readInbox = new Set()
  try {
    for (const id of JSON.parse(stored('deca.clickup.read') || '[]')) readInbox.add(id)
  } catch {}

  let showRead = false
  let inboxOffline = false
  const inboxTabs = [$('cu-inbox'), $('cu-archive')]
  function finishExpanded() {
    if (showRead) return
    const expanded = $('clickup-items').querySelectorAll('article.expanded:not([hidden])')
    if (!expanded.length) return
    for (const row of expanded) readInbox.add(Number(row.dataset.id))
    updateInboxCount()
  }

  function switchInbox(read) {
    if (read) finishExpanded()
    showRead = read
    inboxTabs.forEach((tab, i) => {
      const selected = i === Number(read)
      tab.setAttribute('aria-selected', String(selected))
      tab.tabIndex = selected ? 0 : -1
      if (selected) $('clickup-items').setAttribute('aria-labelledby', tab.id)
    })
    $('clickup-scroll').scrollTop = 0
    filterInbox()
  }
  inboxTabs.forEach((tab, i) => {
    tab.onclick = () => switchInbox(Boolean(i))
    tab.onkeydown = event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - i
      switchInbox(Boolean(next))
      inboxTabs[next].focus()
    }
  })
  $('clickup-feed').addEventListener('beforetoggle', e => {
    if (e.newState === 'open') switchInbox(false)
    else finishExpanded()
  })

  function filterInbox() {
    let visible = 0
    for (const row of $('clickup-items').children) {
      const read = readInbox.has(Number(row.dataset.id))
      row.classList.toggle('unread', !read)
      row.hidden = read !== showRead
      if (!row.hidden) visible++
    }
    $('clickup-read').style.visibility = showRead ? 'hidden' : ''
    $('clickup-state').textContent = inboxOffline ? t('Delivery history unavailable') :
      visible ? '' : t(showRead ? 'No read notifications' : 'Inbox is empty')
  }

  function updateInboxCount() {
    const count = inboxItems.filter(item => !readInbox.has(item.id)).length
    $('clickup-count').textContent = String(count)
    $('clickup-count').hidden = !count
    $('clickup-read').disabled = !count
    $('clickup-button').setAttribute('aria-label', count ? 'ClickUp (' + count + ')' : 'ClickUp')
    inboxTabs[0].lastElementChild.textContent = String(count)
    inboxTabs[1].lastElementChild.textContent = String(inboxItems.length - count)
    filterInbox()
    stored('deca.clickup.read', JSON.stringify(inboxItems.map(item => item.id).filter(id => readInbox.has(id))))
  }

  $('clickup-read').onclick = () => {
    for (const item of inboxItems) readInbox.add(item.id)
    updateInboxCount()
  }

  function replyControls(row, foot, item) {
    const title = { chat: 'Reply in chat', thread: 'Reply in thread', comment: 'Reply to comment', task: 'Comment on task' }[item.reply]
    if (!title || !item.token) return
    const form = node('form', undefined, 'cu-reply')
    form.hidden = true
    const input = node('textarea')
    input.rows = 3
    input.maxLength = 4000
    input.placeholder = t(title)
    input.setAttribute('aria-label', input.placeholder)
    const status = node('small')
    status.setAttribute('role', 'status')
    const respond = button(t(title), () => {
      form.hidden = false
      respond.hidden = true
      input.focus()
    })
    const cancel = button(t('Cancel'), () => {
      input.value = ''
      status.textContent = ''
      form.hidden = true
      respond.hidden = false
      respond.focus()
    })
    const send = node('button', t('Send'), 'primary')
    send.type = 'submit'
    send.disabled = true
    input.oninput = () => { send.disabled = !input.value.trim() }
    form.onsubmit = async event => {
      event.preventDefault()
      if (send.disabled || !input.value.trim()) return
      send.disabled = cancel.disabled = input.disabled = true
      status.textContent = t('Sending reply…')
      try {
        const result = await api('clickup/reply', 'POST', { id: item.id, token: item.token, text: input.value.trim() })
        if (result.sent !== true) {
          status.textContent = t(result.stale ? 'Destination unavailable. Open the original.' : 'Delivery unconfirmed. Check ClickUp before retrying.')
          return
        }
        input.value = ''
        form.hidden = true
        respond.hidden = false
        status.textContent = t('Reply sent')
        readInbox.add(item.id)
        updateInboxCount()
        if (row.hidden) $('clickup-state').textContent = t('Reply sent')
      } catch {
        status.textContent = t('Delivery unconfirmed. Check ClickUp before retrying.')
      } finally {
        input.disabled = cancel.disabled = false
        send.disabled = !input.value.trim()
      }
    }
    form.append(input, cancel, send)
    foot.prepend(respond)
    row.append(form, status)
  }

  function inboxRow(item, expanded) {
    const { title, actor, task, list, dialog, body } = parseNotification(item.text)
    const row = node('article')
    row.dataset.id = item.id
    const head = node('div', undefined, 'cu-head')
    const initials = actor.split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase()
    const avatar = node('span', initials || 'CU', 'cu-avatar')
    avatar.setAttribute('aria-hidden', 'true')
    const author = node('div')
    author.append(node('strong', actor || 'ClickUp'), node('small', title))
    const when = new Date(item.created).toLocaleString(selectedLanguage(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    head.append(avatar, author, node('time', when))
    row.append(head)
    if (task || dialog) row.append(node('strong', task || dialog, 'cu-task'))
    if (list) {
      const location = node('div', undefined, 'cu-list')
      location.append(glyph('folder'), node('span', list))
      row.append(location)
    }
    if (body || !item.text) {
      const message = node('p', body || t('Open the original in ClickUp'))
      row.append(message)
      if (body.length > 320 || body.split('\n').length > 6) {
        const preview = Array.from(body.split('\n').slice(0, 6).join('\n')).slice(0, 320).join('').trimEnd() + '…'
        const more = button('', () => draw(!row.classList.contains('expanded')), 'cu-more')
        function draw(open) {
          row.classList.toggle('expanded', open)
          more.setAttribute('aria-expanded', String(open))
          more.textContent = t(open ? 'Collapse message' : 'Read full message')
          message.textContent = open ? body : preview
        }
        draw(expanded)
        row.append(more)
      }
    }
    const foot = node('div', undefined, 'cu-foot')
    if (item.reconstructed && item.text) foot.append(node('small', t('Restored from ClickUp')))
    try {
      const url = new URL(item.link)
      if (url.origin === 'https://app.clickup.com' && !url.username && !url.password) {
        const link = node('a', t('Open in ClickUp') + ' ↗')
        link.href = url.href
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
        foot.append(link)
      }
    } catch {}
    row.append(foot)
    replyControls(row, foot, item)
    row.tabIndex = 0
    row.onclick = event => {
      if (event.target.closest('.cu-reply, .cu-foot button') || row.querySelector('.cu-reply:not([hidden])')) return
      if (event.target.closest('.cu-more') && row.classList.contains('expanded')) return
      if (!readInbox.has(item.id)) {
        readInbox.add(item.id)
        updateInboxCount()
      }
    }
    row.onkeydown = e => { if (e.target === row && e.key === 'Enter') row.click() }
    return row
  }
  async function refreshInbox() {
    if (inboxPending || !enabled() || document.hidden) return
    inboxPending = true
    try {
      const data = await api('clickup')
      $('clickup-button').hidden = !data.configured
      if (!data.configured) return
      const signature = JSON.stringify([data.items, selectedLanguage()])
      if (signature !== inboxSignature) {
        inboxSignature = signature
        inboxItems = data.items || []
        const items = $('clickup-items')
        const open = new Set([...items.querySelectorAll('.expanded')].map(el => el.dataset.id))
        const drafts = new Map([...items.children].filter(row => row.querySelector('.cu-reply:not([hidden])'))
          .map(row => [Number(row.dataset.id), row]))
        const rows = inboxItems.map(item => {
          const draft = drafts.get(item.id)
          drafts.delete(item.id)
          return draft || inboxRow(item, open.has(String(item.id)))
        })
        updateRows(items, [...rows, ...drafts.values()])
        updateInboxCount()
      }
      inboxOffline = Boolean(data.offline)
      filterInbox()
    } catch {
      inboxOffline = true
      filterInbox()
    } finally { inboxPending = false }
  }
  $('clickup-feed').addEventListener('toggle', e => {
    if (e.newState === 'open') void refreshInbox()
  })
  document.addEventListener('visibilitychange', refreshInbox)
  setInterval(refreshInbox, 30000)
  return refreshInbox
}
