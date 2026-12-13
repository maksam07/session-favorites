// Reading a session's transcript: whether the file is there, where a moved one went, and the session name /resume shows.
import type { EngineInterface as Api } from 'claude-code'

// Transcripts of one project share a folder, and $.session.load opens only sessions of the current project.
export const folderOf = (path: string) => path.replace(/[\\/][^\\/]*$/, '')

// How much of each end of a transcript is read for its name, as /resume reads the head and tail rather than the whole file.
const EDGE_BYTES = 64 * 1024

// Undefined only for a file that is not there: a refusal (a policy, no access, an offline share) must not read as a deleted session, since /favs drops those.
// A refused file reads as present now, with no size.
export async function seen($: Api, path: string): Promise<{ mtimeMs: number; size?: number } | undefined> {
  try {
    const { mtimeMs, size } = await $.fs.stat(path)
    return { mtimeMs, size }
  } catch (err) {
    return /ENOENT$/.test(String(err)) ? undefined : { mtimeMs: Date.now() }
  }
}

// The same transcript under the projects folder this session uses: a copied or moved Claude Code folder keeps the project folder names.
export function relocated(oldPath: string, currentPath: string | undefined) {
  if (!currentPath) return undefined
  const sep = currentPath.includes('\\') ? '\\' : '/'
  const parts = oldPath.split(/[\\/]/)
  return [folderOf(folderOf(currentPath)), parts[parts.length - 2], parts[parts.length - 1]].join(sep)
}

function bytesOf(base64: string) {
  const bin = atob(base64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

// The last title records in the whole lines of a slice of a transcript; a slice that starts or ends mid-line drops that partial line.
// Lines are cut at the newline byte, which never occurs inside a multi-byte UTF-8 character, so only whole lines are decoded.
function titlesIn(bytes: Uint8Array, cutsStart: boolean, cutsEnd: boolean) {
  const titles = { custom: '', ai: '' }
  const from = cutsStart ? bytes.indexOf(10) + 1 : 0
  const to = cutsEnd ? bytes.lastIndexOf(10) : bytes.length
  if ((cutsStart && from === 0) || to <= from) return titles
  for (const line of new TextDecoder().decode(bytes.subarray(from, to)).split('\n')) {
    if (!line.includes('-title"')) continue
    try {
      const rec = JSON.parse(line)
      if (rec.type === 'custom-title') titles.custom = rec.customTitle || ''
      else if (rec.type === 'ai-title') titles.ai = rec.aiTitle || ''
    } catch {
      // not a JSON line, or a line that only mentions a title type
    }
  }
  return titles
}

async function readSlice($: Api, path: string, offset: number) {
  const { base64 } = await $.fs.read(path, { as: 'bytes', offset, length: EDGE_BYTES })
  return bytesOf(base64)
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

// The session name, found where /resume finds it: a custom-title record near the end of the transcript, where Claude Code writes the metadata again, else custom-title.json, else the records near the start.
// A custom name wins over a generated one; empty when there is none.
// A read that fails (refused by a policy, or the file deleted since the stat) gives no name, so the caller keeps the one it stored.
export async function sessionTitle($: Api, path: string, knownSize?: number) {
  try {
    const size = knownSize ?? (await $.fs.stat(path)).size
    const isLong = size > EDGE_BYTES
    const tail = titlesIn(await readSlice($, path, Math.max(0, size - EDGE_BYTES)), isLong, false)
    if (tail.custom) return tail.custom
    const saved = await savedTitle($, path)
    if (saved) return saved
    const head = isLong ? titlesIn(await readSlice($, path, 0), false, true) : tail
    return head.custom || tail.ai || head.ai
  } catch {
    return ''
  }
}
