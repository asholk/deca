// Offline TinyASR adapter. One isolated worker and one recognition session per recording.
let engine, session, pcm, committed = [], draft = []
const encoder = new TextEncoder()
const decoder = new TextDecoder()
function copy(bytes) {
  const ptr = engine.tinyasr_alloc(bytes.length)
  new Uint8Array(engine.memory.buffer, ptr, bytes.length).set(bytes)
  return ptr
}
function string(ptr) {
  const bytes = new Uint8Array(engine.memory.buffer)
  return decoder.decode(bytes.subarray(ptr, bytes.indexOf(0, ptr)))
}
async function load(name) {
  const response = await fetch('/plugins/voice/' + name)
  if (!response.ok) throw Error('Plugin not installed')
  const body = name.endsWith('.gz') ? response.body.pipeThrough(new DecompressionStream('gzip')) : response.body
  return new Uint8Array(await new Response(body).arrayBuffer())
}
async function initialize() {
  const [wasm, model, detector] = await Promise.all(['tinyasr.wasm', 'en-ru-uk.tzf.gz', 'silero_vad.onnx.gz'].map(load))
  const { instance } = await WebAssembly.instantiate(wasm, { env: { now: () => performance.now() / 1000 } })
  engine = instance.exports
  const m = copy(model), v = copy(detector), error = engine.tinyasr_alloc(256)
  const handle = engine.tinyasr_load(m, model.length, v, detector.length, error, 256)
  engine.tinyasr_dealloc(m, model.length)
  engine.tinyasr_dealloc(v, detector.length)
  if (!handle) throw Error(string(error))
  const languages = copy(encoder.encode('ru\0'))
  const first = copy(encoder.encode('ru\0'))
  session = engine.tinyasr_session_new(handle, languages, first, engine.tinyasr_clock(), 2, 0)
  if (!session) throw Error('No speech session')
  pcm = engine.tinyasr_alloc(4096 * 4)
  postMessage({ ready: true })
}
function update(ptr, final) {
  const events = JSON.parse(string(ptr))
  for (const event of events) {
    if (event.type === 'partial') draft = [...event.open, ...event.tail]
    if (event.type === 'commit' || event.type === 'replace') {
      committed = event.type === 'replace' ? event.words : committed.concat(event.words)
      draft = []
    }
  }
  if (events.length || final) {
    const text = [...committed, ...draft].map((w, i) => (i && !w.join ? ' ' : '') + w.text).join('').trim()
    postMessage({ text, final })
  }
}
onmessage = async ({ data }) => {
  try {
    if (data === 'load') return await initialize()
    if (data === 'finish') return update(engine.tinyasr_session_finish(session), true)
    new Float32Array(engine.memory.buffer, pcm, data.length).set(data)
    update(engine.tinyasr_session_push(session, pcm, data.length), false)
  } catch (error) {
    postMessage({ error: error.message })
  }
}
