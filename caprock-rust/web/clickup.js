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
