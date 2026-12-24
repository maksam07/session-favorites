// Reading a session's transcript: whether the file is there, where a moved one went, the session name /resume shows, and when its last message was said.
import type { EngineInterface as Api } from 'claude-code'

// Transcripts of one project share a folder, and $.session.load opens only sessions of the current project.
export const folderOf = (path: string) => path.replace(/[\\/][^\\/]*$/, '')

// How much of each end of a transcript is read, as /resume does.
const EDGE_BYTES = 64 * 1024

// Undefined only for a file that is not there, since /favs drops those: a refused one (a policy, no access, an offline share) reads as present now, with no size.
export async function seen($: Api, path: string): Promise<{ mtimeMs: number; size?: number } | undefined> {
  try {
    return await $.fs.stat(path)
  } catch (err) {
    return /ENOENT$/.test(String(err)) ? undefined : { mtimeMs: Date.now() }
  }
}

// The same transcript under the projects folder this session uses: a copied or moved Claude Code folder keeps the project folder names.
export function relocated(oldPath: string, currentPath: string) {
  if (!currentPath) return oldPath
  return [folderOf(folderOf(currentPath)), ...oldPath.split(/[\\/]/).slice(-2)].join(currentPath.includes('\\') ? '\\' : '/')
}

// Whether a record is dialogue: not a note Claude Code adds, the summary a compaction leaves, a slash command, its output, or the text written in place of an answer after an error.
const isSaid = ({ type, isMeta, isCompactSummary, message }: any) => (type === 'user' ? !isMeta && !isCompactSummary && !String(message?.content).startsWith('<') : type === 'assistant' && message?.model !== '<synthetic>')

// What a slice of a transcript says: the last title records, when the last message was said (0 for none), and the app that wrote last.
function recordsIn(bytes: Uint8Array) {
  const found = { custom: '', ai: '', last: 0, app: '' }
  for (const line of new TextDecoder().decode(bytes).split('\n')) {
    try {
      const rec = JSON.parse(line)
      if (rec.type === 'custom-title') found.custom = rec.customTitle || ''
      else if (rec.type === 'ai-title') found.ai = rec.aiTitle || ''
      else if (isSaid(rec)) found.last = Date.parse(rec.timestamp) || found.last
      if (rec.entrypoint) found.app = rec.entrypoint
    } catch {
      // Not JSON, as the line cut in two at either end of a slice never is.
    }
  }
  return found
}

async function readSlice($: Api, path: string, offset: number, length = EDGE_BYTES) {
  const { base64 } = await $.fs.read(path, { as: 'bytes', offset, length })
  // The engine's type settings stop at ES2023, which has no fromBase64.
  return (Uint8Array as unknown as { fromBase64(base64: string): Uint8Array }).fromBase64(base64)
}

async function readEnd($: Api, path: string, size: number, length = EDGE_BYTES) {
  return recordsIn(await readSlice($, path, Math.max(0, size - length), length))
}

// /rename also writes the name to custom-title.json in a folder named after the session, beside its transcript.
async function savedTitle($: Api, path: string) {
  try {
    const saved = JSON.parse(await $.fs.read(path.replace(/\.jsonl$/, '') + '/custom-title.json'))
    return typeof saved.customTitle === 'string' ? saved.customTitle : ''
  } catch {
    return ''
  }
}

// Looked up as /resume does: a custom-title record near the end, where Claude Code writes the metadata again, else custom-title.json, else the records near the start.
async function titleFrom($: Api, path: string, size: number, tail: ReturnType<typeof recordsIn>) {
  if (tail.custom) return tail.custom
  const saved = await savedTitle($, path)
  if (saved) return saved
  const head = size > EDGE_BYTES ? recordsIn(await readSlice($, path, 0)) : tail
  return head.custom || tail.ai || head.ai
}

// A read that fails (refused by a policy, or the file deleted since the stat) gives no name, so the caller keeps the one it stored.
export async function sessionTitle($: Api, path: string) {
  try {
    const { size } = await $.fs.stat(path)
    return await titleFrom($, path, size, await readEnd($, path, size))
  } catch {
    return ''
  }
}

// The file time stands in only where no message is found, since opening and closing a session moves it; a file with no size has no time to show.
export async function sessionFacts($: Api, path: string, { mtimeMs, size }: { mtimeMs: number; size?: number }) {
  if (size === undefined) return { title: '', last: 0, isDesktop: false }
  try {
    const tail = await readEnd($, path, size)
    // Claude Code can write over 64 KiB after the last answer.
    const end = tail.last || size <= EDGE_BYTES ? tail : await readEnd($, path, size, 4 * EDGE_BYTES)
    // Not documented: entrypoint names the app a record was written from.
    return { title: await titleFrom($, path, size, tail), last: end.last || mtimeMs, isDesktop: end.app === 'claude-desktop' }
  } catch {
    return { title: '', last: mtimeMs, isDesktop: false }
  }
}
