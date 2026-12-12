export function notePath(head) {
  const match = /^(?:task\/(\d+)-(\d+)|release\/(\d+))$/.exec(head)
  if (!match) throw Error('Неизвестная ветка')
  return '.github/releases/' + (match[1] || match[3]) + '/' + (match[2] || 'release') + '/README.md'
}
const headings = ['Что сделано','Как реализовано','Почему так']
export function template(n) {
  return '# Задача #' + n + '\n\n' + headings.map(h=>'## ' + h + '\n\n<!-- Заполните раздел -->\n').join('\n')
}
export function validate(text) {
  const sections = text.replace(/<!--[\s\S]*?-->/g,'').split(/^## /m).slice(1)
  for (const h of headings) {
    const found = sections.find(s=>s.startsWith(h+'\n') || s.startsWith(h+'\r\n'))
    if (!found || !/\p{L}/u.test(found.slice(h.length))) throw Error('Заполните README.md — ' + h)
  }
}
