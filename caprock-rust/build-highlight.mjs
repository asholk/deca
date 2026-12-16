// Run from caprock-rust with the sibling UI dependencies installed.
import { rolldown } from '../ui/node_modules/rolldown/dist/index.mjs'
import { copyFile } from 'node:fs/promises'
const languages = ('javascript typescript bash powershell python ruby rust go java kotlin swift c cpp csharp objectivec ' +
  'lua php perl r scala dart sql graphql xml css scss less json yaml ini dockerfile makefile cmake nginx ' +
  'markdown diff dos shell glsl properties gradle groovy protobuf apache').split(' ')
const base = '../ui/node_modules/highlight.js'
const entry = [
  "import highlighter from 'highlight.js/lib/core'",
  ...languages.map((name, i) => "import lang" + i + " from 'highlight.js/lib/languages/" + name + "'"),
  ...languages.map((name, i) => "highlighter.registerLanguage('" + name + "', lang" + i + ")"),
  'export default highlighter',
].join('\n')
const bundle = await rolldown({
  input: 'deca-highlight',
  plugins: [{
    name: 'deca-highlight',
    resolveId(id) { if (id === 'deca-highlight') return process.cwd().replaceAll('\\', '/') + '/../ui/deca-highlight.js' },
    load(id) { if (id.endsWith('/deca-highlight.js')) return entry },
  }],
})
await bundle.write({ file: 'web/highlight.js', format: 'esm', minify: true })
await bundle.close()
await copyFile(base + '/LICENSE', 'web/vendor/highlight.LICENSE')
