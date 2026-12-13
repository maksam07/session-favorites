import { expect, mock, test } from 'claude-code/testing'

const ID = 'sid-1'
const CWD = '/work/project'

type Favorite = { path: string; title: string; cwd: string; note?: string }

function base64Of(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!)
  return btoa(bin)
}

function jsonl(records: object[]): string {
  return records.map((r) => JSON.stringify(r)).join('\n') + '\n'
}

// Transcripts of the current project share its folder; OTHER is another project's.
const SAME = '/home/u/.claude/projects/p/'
const OTHER = '/home/u/.claude/projects/q/'
const fav = (title: string, path = SAME + 'x.jsonl'): Favorite => ({ path, title, cwd: CWD })

// A command the person typed at the prompt, as the engine stamps it; the kit leaves origin unset unless the test gives one.
const command = ($: any, name: string, args: string) => $.command.run({ command: name, args, origin: { kind: 'composer' } })

// Stubs every Claude Code answer the mod needs and records what the mod did.
const DAY_MS = 24 * 60 * 60 * 1000

// ageDays gives a file's age by its file name; cleanupDays is what cleanupPeriodDays reads as (unset when undefined).
// linkFails makes every link the mod opens fail, as with no handler registered; platform is what session.info reports.
function setup(on: any, opts: { transcript?: string; favorites?: Record<string, Favorite>; missing?: string[]; surfaces?: string[]; saved?: string; ageDays?: Record<string, number>; cleanupDays?: number; paneRefused?: boolean; denied?: string[]; readDenied?: string[]; termProgram?: string; copyRefused?: boolean; shellCwd?: string; answer?: string | null; linkFails?: boolean; platform?: string; inWindowsTerminal?: boolean; tabFails?: boolean }) {
  const path = SAME + 'sid-1.jsonl'
  const bytes = new TextEncoder().encode(opts.transcript ?? '')
  const store = new Map<string, unknown>(Object.entries(opts.favorites ?? {}))
  const renames: string[] = []
  // Every command the mod runs through the engine, such as rename or exit.
  const commands: string[] = []
  const loads: string[] = []
  const logs: string[] = []
  const runs: Array<{ argv: string[]; url: string }> = []
  const clock = mock.clock(on)
  on('session.id', () => ({ value: ID }))
  // session.cwd follows a shell cd, session.root stays at the project.
  on('session.cwd', () => ({ value: opts.shellCwd ?? CWD }))
  on('session.root', () => ({ value: CWD }))
  on('session.info', () => ({ value: { transcriptPath: path, platform: opts.platform ?? 'linux' } }))
  on('session.surfaces', () => ({ value: opts.surfaces ?? ['terminal'] }))
  on('store.get', ($: any, e: any) => ({ value: store.get(e.key) }))
  on('store.set', ($: any, e: any) => {
    store.set(e.key, e.value)
    return { value: undefined }
  })
  on('store.delete', ($: any, e: any) => {
    store.delete(e.key)
    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...store.keys()] }))
  // e.path arrives absolute, with the OS's separators, so a missing file is matched by its file name.
  const ageOf = (p: string) => opts.ageDays?.[p.split(/[\\/]/).pop() ?? p] ?? 0
  on('fs.stat', ($: any, e: any) => (opts.missing?.some((m) => e.path.replace(/\\/g, '/').endsWith(m)) ? { deny: 'ENOENT' } : opts.denied?.some((m) => e.path.endsWith(m)) ? { deny: 'EACCES' } : { value: { kind: 'file', size: bytes.length, mtimeMs: Date.now() - ageOf(e.path) * DAY_MS, isLink: false } }))
  // settings.read answers with the merged settings object, and the API picks the key out of it.
  on('settings.read', () => ({ value: opts.cleanupDays === undefined ? {} : { cleanupPeriodDays: opts.cleanupDays } }))
  // Every transcript has the same bytes; custom-title.json exists only when opts.saved names it.
  const reads: Array<{ offset: number; length: number }> = []
  on('fs.read', ($: any, e: any) => {
    if (opts.readDenied?.some((m) => e.path.endsWith(m))) return { deny: 'EACCES' }
    if (e.path.endsWith('custom-title.json')) return opts.saved ? { value: JSON.stringify({ customTitle: opts.saved, by: 'command' }) } : { deny: 'ENOENT' }
    const start = e.offset ?? 0
    const length = e.length ?? bytes.length
    reads.push({ offset: start, length })
    return { value: { base64: base64Of(bytes.subarray(start, start + length)) } }
  })
  // The mod starts a process only to open a link; each run is recorded with the link it was given.
  on('process.run', ($: any, e: any) => {
    runs.push({ argv: [...e.argv], url: e.init?.env?.SESSION_FAVORITES_URL ?? '' })
    const fails = e.argv[0] === 'wt.exe' ? opts.tabFails : opts.linkFails
    return { value: { exitCode: fails ? 1 : 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  // WT_SESSION is set inside Windows Terminal.
  on('env.get', ($: any, e: any) => ({ value: e.name === 'WT_SESSION' && opts.inWindowsTerminal ? 'b6f3' : e.name === 'TERM_PROGRAM' ? opts.termProgram : undefined }))
  on('command.register', () => ({ value: undefined }))
  // The engine's own /rename, reached when the mod passes a rename on with next(e).
  on('command.run', ($: any, e: any) => {
    commands.push(e.command)
    if (e.command === 'rename') renames.push(e.args)
    return { text: '' }
  })
  // A session.load stub may only skip or pass on what next() answered, so it records the swap and skips it.
  on('session.load', ($: any, e: any) => {
    loads.push(e.id)
    return { skip: 'test' }
  })
  const copies: string[] = []
  on('ui.copy', ($: any, e: any) => {
    if (opts.copyRefused) return { deny: 'no clipboard' }
    copies.push(e.text)
    return { value: { isCopied: true } }
  })
  const panes: string[] = []
  const toasts: string[] = []
  on('ui.open', ($: any, e: any) => {
    panes.push('open ' + e.id)
    return { value: opts.paneRefused ? { isPlaced: false, reason: 'no surface places panes' } : { isPlaced: true } }
  })
  on('ui.close', ($: any, e: any) => {
    panes.push('close ' + e.id)
    return { value: undefined }
  })
  on('ui.toast', ($: any, e: any) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.log', ($: any, e: any) => {
    logs.push(e.text)
    return { value: undefined }
  })
  // The engine beneath moves the focus ring and handles a key the plugin lets go on; a hook naming no plugin would hear only the test's own elements.
  on('ui.focus', { plugin: '*' }, () => ({}))
  on('ui.key', { plugin: '*' }, () => ({}))
  // The /unfav dialog: answered with opts.answer (Remove unless set), or dismissed when it is null.
  const questions: string[] = []
  // $.ui.ask runs as a call of the AskUserQuestion tool, answered with the label under the question's text.
  on('tool.call', { tool: 'AskUserQuestion' }, ($: any, e: any) => {
    const asked = e.questions[0]
    questions.push(asked.question)
    if (opts.answer === null) return { deny: 'dismissed' }
    return { result: { questions: e.questions, answers: { [asked.question]: opts.answer ?? 'Remove' } } }
  })
  return { path, store, renames, commands, loads, copies, panes, toasts, logs, reads, runs, clock, questions }
}

const named = (title: string) => jsonl([{ type: 'user', message: { content: 'hi' } }, { type: 'custom-title', customTitle: title, sessionId: ID }])

test('/fav stores the session and prefixes its name, and starts no process', async ($, on) => {
  const t = setup(on, { transcript: named('My chat') })
  const answer = await command($, 'fav', '')
  expect(answer.text).toBe('Added to favorites.')
  expect(t.store.get(ID)).toEqual({ path: t.path, cwd: CWD, title: '* My chat' })
  await t.clock.advance(200)
  expect(t.renames).toEqual(['* My chat'])
  expect(t.runs).toEqual([])
  expect(t.logs).toEqual([])
})

test('a custom title wins over a later generated title, and a quoted record type is ignored', async ($, on) => {
  const transcript = jsonl([
    { type: 'user', message: { content: 'text with "custom-title" inside' } },
    { type: 'custom-title', customTitle: 'Mine', sessionId: ID },
    { type: 'ai-title', aiTitle: 'Generated', sessionId: ID },
  ])
  const t = setup(on, { transcript })
  await command($, 'fav', '')
  await t.clock.advance(200)
  expect(t.renames).toEqual(['* Mine'])
})

const EDGE = 64 * 1024
// A long middle line of two-byte Cyrillic letters, sized so a slice taken EDGE bytes from the end starts inside a letter.
function longTranscript(start: object[], end: object[]) {
  const enc = new TextEncoder()
  // The slice is measured from the end, so the padding goes after the letters; one byte of it moves the boundary by one.
  for (const pad of [0, 1]) {
    const middle = JSON.stringify({ type: 'user', message: { content: 'ж'.repeat(100000) + 'x'.repeat(pad) } })
    const text = jsonl([...start]) + middle + '\n' + (end.length ? jsonl(end) : '')
    const bytes = enc.encode(text)
    const b = bytes[bytes.length - EDGE]!
    if (b >= 0x80 && b < 0xc0) return { text, size: bytes.length }
  }
  throw new Error('no padding puts the slice start inside a letter')
}

test('a long transcript is read only at its end, and a Cyrillic name there is decoded whole', async ($, on) => {
  const { text, size } = longTranscript([], [{ type: 'custom-title', customTitle: 'Мой длинный чат', sessionId: ID }])
  const t = setup(on, { transcript: text })
  await command($, 'fav', '')
  await t.clock.advance(200)
  expect(t.renames).toEqual(['* Мой длинный чат'])
  expect(t.reads).toEqual([{ offset: size - EDGE, length: EDGE }])
})

// Names whose UTF-8 letters take two, three and four bytes, with right-to-left text, combining accents and surrogate pairs.
const SCRIPTS: [string, string, string][] = [
  ['Chinese', '修复购物车总价', '价'],
  ['Japanese', 'チェックアウト画面の修正', 'ア'],
  ['Hindi', 'भुगतान ठीक करें', 'क'],
  ['Arabic', 'إصلاح صفحة الدفع', 'ب'],
  ['French', 'Café crème, déjà vu', 'é'],
  ['decomposed accent', 'Cafe\u0301 cre\u0300me', 'e\u0301'],
  ['emoji', '🚀 Launch prep 🎉', '😀'],
]

// One transcript for each padding that puts the start of the end slice inside a letter of the filler; that letter sits in the partial first line, which is dropped, so these check decoding of the name rather than the cut itself.
function boundaryTranscripts(filler: string, title: string) {
  const enc = new TextEncoder()
  const found: { text: string; size: number; pad: number }[] = []
  for (let pad = 0; pad < 4; pad++) {
    const middle = JSON.stringify({ type: 'user', message: { content: filler.repeat(40000) + 'x'.repeat(pad) } })
    const text = middle + '\n' + jsonl([{ type: 'custom-title', customTitle: title, sessionId: ID }])
    const bytes = enc.encode(text)
    const b = bytes[bytes.length - EDGE]!
    if (b >= 0x80 && b < 0xc0) found.push({ text, size: bytes.length, pad })
  }
  return found
}

for (const [script, title, filler] of SCRIPTS) {
  const cases = boundaryTranscripts(filler, title)
  test(`a ${script} filler puts the slice start inside a letter at least once`, () => {
    expect(cases.length).toBeGreaterThan(0)
  })
  for (const { text, size, pad } of cases) {
    test(`a ${script} name is decoded whole from the end slice (padding ${pad})`, async ($, on) => {
      const t = setup(on, { transcript: text })
      await command($, 'fav', '')
      await t.clock.advance(200)
      expect(t.reads).toEqual([{ offset: size - EDGE, length: EDGE }])
      expect(t.renames).toEqual(['* ' + title])
      expect(t.store.get(ID)).toEqual({ path: t.path, cwd: CWD, title: '* ' + title })
    })
  }
}

test('a note is cut at 200 code points, so an emoji at the cut is kept whole rather than halved', async ($, on) => {
  const t = setup(on, { transcript: named('Notes') })
  await command($, 'fav', 'a'.repeat(199) + '😀 and more')
  expect(t.store.get(ID)).toEqual({ path: t.path, cwd: CWD, title: '* Notes', note: 'a'.repeat(199) + '😀' })
})

test('/favs <text> ignores case in Cyrillic and accented Latin, matches decomposed accents and finds Chinese text', async ($, on) => {
  const favorites = { [ID]: fav('* here'), r: fav('* Кафе меню', SAME + 'r.jsonl'), f: fav('* Café crème', SAME + 'f.jsonl'), z: fav('* 修复购物车总价', SAME + 'z.jsonl'), d: fav('* Cre\u0300me bru\u0302le\u0301e', SAME + 'd.jsonl') }
  setup(on, { favorites })
  expect((await command($, 'favs', 'КАФЕ')).text).toBe('Opening Кафе меню.')
  expect((await command($, 'favs', 'CAFÉ')).text).toBe('Opening Café crème.')
  expect((await command($, 'favs', '购物车')).text).toBe('Opening 修复购物车总价.')
  expect((await command($, 'favs', 'crème brûlée')).text).toBe('Opening Cre\u0300me bru\u0302le\u0301e.')
})

test('with no name near the end, the name comes from custom-title.json, as /resume reads it', async ($, on) => {
  const { text } = longTranscript([{ type: 'ai-title', aiTitle: 'Generated', sessionId: ID }], [])
  const t = setup(on, { transcript: text, saved: 'Saved name' })
  await command($, 'fav', '')
  await t.clock.advance(200)
  expect(t.renames).toEqual(['* Saved name'])
})

test('with no name near the end and no custom-title.json, the name comes from the start of the transcript', async ($, on) => {
  const { text, size } = longTranscript([{ type: 'ai-title', aiTitle: 'Generated', sessionId: ID }], [])
  const t = setup(on, { transcript: text })
  await command($, 'fav', '')
  await t.clock.advance(200)
  expect(t.renames).toEqual(['* Generated'])
  expect(t.reads).toEqual([{ offset: size - EDGE, length: EDGE }, { offset: 0, length: EDGE }])
})

test('/fav on a session with no name yet asks for one and renames nothing', async ($, on) => {
  const t = setup(on, { transcript: jsonl([{ type: 'user', message: { content: 'hi' } }]) })
  const answer = await command($, 'fav', '')
  expect(answer.text).toContain('/rename <name>')
  await t.clock.advance(200)
  expect(t.renames).toEqual([])
})

test('/unfav removes the favorite and drops the prefix', async ($, on) => {
  const t = setup(on, { transcript: named('* chat'), favorites: { [ID]: fav('* chat') } })
  await command($, 'unfav', '')
  expect(t.store.get(ID)).toEqual({ removed: true })
  await t.clock.advance(200)
  expect(t.renames).toEqual(['chat'])
})

test('a typed /rename keeps the prefix on a favorite and updates its stored name', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* old') } })
  await command($, 'rename', 'new name')
  expect(t.renames).toEqual(['* new name'])
  expect(t.store.get(ID)).toEqual(fav('* new name'))
})

test('an empty /rename on a favorite is refused instead of losing the prefix', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* old') } })
  const answer = await command($, 'rename', '')
  expect(answer.text).toContain('/rename <name>')
  expect(t.renames).toEqual([])
})

test('a typed "* " prefix on a session that is not a favorite is dropped', async ($, on) => {
  const t = setup(on, {})
  await command($, 'rename', '* fake')
  expect(t.renames).toEqual(['fake'])
})

test('a main turn moves a favorite\'s stored path to where /cd put its transcript, a subagent turn does not', async ($, on) => {
  const t = setup(on, { transcript: named('* chat'), favorites: { [ID]: fav('* chat', OTHER + 'sid-1.jsonl') } })
  on('turn.complete', () => ({ text: '' }))
  await $.turn.complete({ turnId: 't1', reason: 'answer', answer: '', durationMs: 0, isAborted: false, agentId: 'sub' })
  await t.clock.advance(200)
  expect(t.store.get(ID)).toEqual(fav('* chat', OTHER + 'sid-1.jsonl'))
  await $.turn.complete({ turnId: 't2', reason: 'answer', answer: '', durationMs: 0, isAborted: false })
  await t.clock.advance(200)
  expect(t.store.get(ID)).toEqual(fav('* chat', t.path))
})

test('opening a favorite renamed elsewhere puts the prefix back', async ($, on) => {
  const t = setup(on, { transcript: named('renamed in picker'), favorites: { [ID]: fav('* old') } })
  on('session.start', () => ({ cwd: '/work' }))
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await t.clock.advance(1000)
  expect(t.store.get(ID)).toEqual({ path: t.path, cwd: CWD, title: '* renamed in picker' })
  expect(t.renames).toEqual(['* renamed in picker'])
  expect(t.runs).toEqual([])
  expect(t.logs).toEqual([])
})

test('/favs prints a text list where no app draws, as in claude -p: this project first, by name, with marks', async ($, on) => {
  const favorites = { d: { path: OTHER + 'd.jsonl', title: '* far', cwd: '/elsewhere' }, [ID]: fav('* here'), c: fav('', SAME + 'c.jsonl') }
  const t = setup(on, { favorites, surfaces: [] })
  const answer = await command($, 'favs', '')
  expect(answer.text).toBe(['Favorite sessions:', '', 'project  (this project)  ·  /work/project', '', '- 1: c', '- 2: here  (this session)', '', 'elsewhere  ·  /elsewhere', '', '- 3: far', '', 'Get the command that opens one in a terminal with /favs <number>, or filter the list with /favs <text>.'].join('\n'))
  expect(t.loads).toEqual([])
})

test('/fav <note> saves a note that /favs shows, and a later /fav with no text keeps it', async ($, on) => {
  const t = setup(on, { transcript: named('Billing fixes'), surfaces: [] })
  expect((await command($, 'fav', 'release checklist')).text).toBe('Added to favorites. Note: release checklist')
  expect(t.store.get(ID)).toEqual({ path: t.path, cwd: CWD, title: '* Billing fixes', note: 'release checklist' })
  await command($, 'fav', '')
  expect(t.store.get(ID)).toEqual({ path: t.path, cwd: CWD, title: '* Billing fixes', note: 'release checklist' })
  expect((await command($, 'favs', '')).text).toContain('- 1: Billing fixes  · release checklist  (this session)')
})

test('/favs <text> filters by name, note or folder and keeps the full-list numbers', async ($, on) => {
  const favorites = { [ID]: fav('* here'), a: { ...fav('* alpha', SAME + 'a.jsonl'), note: 'deploy notes' }, b: fav('* beta', SAME + 'b.jsonl'), c: { path: OTHER + 'c.jsonl', title: '* gamma', cwd: '/deploy/tools' } }
  setup(on, { favorites, surfaces: [] })
  const answer = await command($, 'favs', 'DEPLOY')
  expect(answer.text).toContain('- 1: alpha  · deploy notes')
  expect(answer.text).toContain('tools  ·  /deploy/tools\n\n- 4: gamma')
  expect(answer.text).not.toContain('beta')
  expect((await command($, 'favs', 'nothing like it')).text).toBe('No favorite has "nothing like it" in its name, note or folder.')
})

test('/favs <text> with one match opens it at once', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), b: fav('* beta', SAME + 'b.jsonl') } })
  expect((await command($, 'favs', 'bet')).text).toBe('Opening beta.')
  await t.clock.advance(200)
  expect(t.loads).toEqual(['b'])
})

test('/favs drops a favorite whose session was deleted, as /resume no longer lists it, and says so', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), gone: fav('* old chat', SAME + 'gone.jsonl') }, missing: ['gone.jsonl'], surfaces: [] })
  const answer = await command($, 'favs', '')
  expect(answer.text).toContain('Removed from favorites, their sessions were deleted: old chat')
  expect(answer.text).not.toContain('. old chat')
  expect(t.store.has('gone')).toBe(false)
  expect(t.store.has(ID)).toBe(true)
})

test('/favs warns about a favorite the cleanup reaches within a week, from cleanupPeriodDays', async ($, on) => {
  const favorites = { [ID]: fav('* here'), soon: fav('* soon', SAME + 'soon.jsonl'), fine: fav('* fine', SAME + 'fine.jsonl') }
  // 14 days, not the default 30, so the test sees that the setting is read: 14 - 10.5 rounds up to 4 days left.
  const t = setup(on, { favorites, surfaces: [], cleanupDays: 14, ageDays: { 'soon.jsonl': 10.5, 'fine.jsonl': 2 } })
  const answer = await command($, 'favs', '')
  expect(answer.text).toContain('- 1: fine\n')
  expect(answer.text).toContain('- 3: soon  (cleanup in 4 days)')
  expect(answer.text).toContain('send a message in it to keep it longer')
  expect(t.store.has('soon')).toBe(true)
})

test('with cleanupPeriodDays unset /favs counts 30 days, and a list with nothing close gives no warning', async ($, on) => {
  setup(on, { favorites: { [ID]: fav('* here'), old: fav('* old', SAME + 'old.jsonl') }, surfaces: [], ageDays: { 'old.jsonl': 29.5 } })
  const answer = await command($, 'favs', '')
  expect(answer.text).toContain('- 1: here  (this session)')
  expect(answer.text).toContain('- 2: old  (cleanup in 1 day)')
})

test('/unfav <number> asks first, then removes another favorite without opening or renaming it', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), other: fav('* there', SAME + 'o.jsonl') } })
  const answer = await command($, 'unfav', '2')
  expect(t.questions).toEqual(['Remove "there" (/work/project) from favorites?'])
  expect(answer.text).toContain('Removed there from favorites')
  expect(t.store.get('other')).toEqual({ removed: true })
  expect(t.store.has(ID)).toBe(true)
  await t.clock.advance(200)
  expect(t.renames).toEqual([])
  expect((await command($, 'unfav', '9')).text).toContain('There is no favorite number 9')
})

test('/unfav <number> keeps the favorite when the person answers Keep or closes the question', async ($, on) => {
  const kept = setup(on, { favorites: { [ID]: fav('* here'), other: fav('* there', SAME + 'o.jsonl') }, answer: 'Keep' })
  expect((await command($, 'unfav', '2')).text).toBe('Kept there in favorites.')
  expect(kept.store.get('other')).toEqual(fav('* there', SAME + 'o.jsonl'))
})

test('/unfav <number> removes nothing where the question cannot be answered', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), other: fav('* there', SAME + 'o.jsonl') }, answer: null })
  expect((await command($, 'unfav', '2')).text).toContain('Nothing removed')
  expect(t.store.get('other')).toEqual(fav('* there', SAME + 'o.jsonl'))
})

test('a refused check of a transcript keeps the favorite: only a file that is not there counts as deleted', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), locked: fav('* locked', OTHER + 'locked.jsonl') }, denied: ['locked.jsonl'], surfaces: [] })
  const answer = await command($, 'favs', '')
  expect(answer.text).toContain('locked')
  expect(answer.text).not.toContain('Removed from favorites')
  expect(t.store.get('locked')).toBeDefined()
})

test('a starred session the store does not list becomes a favorite when opened, as after a reinstall that emptied the store', async ($, on) => {
  const t = setup(on, { transcript: named('* kept chat') })
  await ($ as any).session.load({ id: ID })
  await t.clock.advance(1000)
  expect(t.renames).toEqual([])
  expect(t.store.get(ID)).toEqual({ path: t.path, cwd: CWD, title: '* kept chat' })
})

test('a session that /unfav <number> removed from elsewhere drops its prefix when next opened', async ($, on) => {
  const t = setup(on, { transcript: named('* old chat'), favorites: { [ID]: { removed: true } as any } })
  await ($ as any).session.load({ id: ID })
  await t.clock.advance(1000)
  expect(t.renames).toEqual(['old chat'])
  expect(t.store.has(ID)).toBe(false)
})

test('/cd moves a favorite\'s stored path at once, so a session closed before any turn is not taken for deleted', async ($, on) => {
  const t = setup(on, { transcript: named('* chat'), favorites: { [ID]: fav('* chat', OTHER + 'sid-1.jsonl') } })
  await command($, 'cd', '../other')
  await t.clock.advance(200)
  expect(t.commands).toContain('cd')
  expect(t.store.get(ID)).toEqual(fav('* chat', t.path))
})

test('/fav stores the project root, not a folder a shell cd moved into', async ($, on) => {
  const t = setup(on, { transcript: named('My chat'), shellCwd: CWD + '/src' })
  await command($, 'fav', '')
  expect(t.store.get(ID)).toEqual({ path: t.path, cwd: CWD, title: '* My chat' })
})

test('on Windows the copied command is written for PowerShell, which has no &&, with a quote in the folder doubled', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), far: { path: OTHER + 'far.jsonl', title: '* far', cwd: "D:\\Bob's work" } }, surfaces: ['vscode'], platform: 'windows' })
  await command($, 'favs', '2')
  expect(t.copies).toEqual(["Set-Location -LiteralPath 'D:\\Bob''s work'; claude --resume far"])
})

test('elsewhere the copied command single-quotes the folder, so a $ in it stays literal', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), far: { path: OTHER + 'far.jsonl', title: '* far', cwd: "/home/u/it's $HOME" } }, surfaces: ['vscode'] })
  await command($, 'favs', '2')
  expect(t.copies).toEqual(["cd '/home/u/it'\\''s $HOME' && claude --resume far"])
})

test('/unfav with the number of this session removes it and drops its prefix', async ($, on) => {
  const t = setup(on, { transcript: named('* here'), favorites: { [ID]: fav('* here') } })
  await command($, 'unfav', '1')
  expect(t.store.get(ID)).toEqual({ removed: true })
  await t.clock.advance(200)
  expect(t.renames).toEqual(['here'])
})

test('a favorite whose project folder is gone opens in a new terminal with no folder, since /resume finds it by id', async ($, on) => {
  const t = setup(on, { favorites: { far: { path: OTHER + 'far.jsonl', title: '* far', cwd: '/elsewhere' } }, missing: ['elsewhere'] })
  const answer = await command($, 'favs', '1')
  expect(t.runs).toEqual([{ argv: ['xdg-open', 'claude-cli://open?q=%2Fresume%20far'], url: 'claude-cli://open?q=%2Fresume%20far' }])
  expect(answer.text).toBe('Opened a new terminal with /resume typed in: press Enter there to open far. Closing this session.')
})

test('where no terminal opens and the folder is gone, the copied command has no cd', async ($, on) => {
  const t = setup(on, { favorites: { far: { path: OTHER + 'far.jsonl', title: '* far', cwd: '/elsewhere' } }, missing: ['elsewhere'], linkFails: true })
  const answer = await command($, 'favs', '1')
  expect(t.copies).toEqual(['claude --resume far'])
  expect(answer.text).toContain('Its folder /elsewhere is gone')
})

test('/favs shows a name changed elsewhere and stores it', async ($, on) => {
  const t = setup(on, { transcript: named('* New name'), favorites: { other: fav('* Old name', SAME + 'o.jsonl') }, surfaces: [] })
  const answer = await command($, 'favs', '')
  expect(answer.text).toContain('- 1: New name')
  expect(t.store.get('other')).toEqual(fav('* New name', SAME + 'o.jsonl'))
})

// The documented claude-cli:// link that opens /elsewhere in a new terminal with /resume far typed in.
const FAR_LINK = 'claude-cli://open?cwd=%2Felsewhere&q=%2Fresume%20far'

// What Claude Code passes to a ui.render hook for the /favs pane.
const PANE = {
  plugin: 'session-favorites',
  component: 'Pane',
  requestId: 'session-favorites',
  surface: 'terminal',
  viewport: { columns: 100, rows: 30 },
  props: { title: 'Favorites', isFocused: true, bodyColumns: 60, placement: 'inline', scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const

test('the /favs pane groups favorites by project, opens this project\'s in place and another project\'s in a new terminal', async ($, on) => {
  const favorites = { [ID]: fav('* here'), local: fav('* near', SAME + 'near.jsonl'), far: { path: OTHER + 'far.jsonl', title: '* far', cwd: '/elsewhere' } }
  const t = setup(on, { favorites })
  const answer = await command($, 'favs', '')
  expect(answer.text).toBeUndefined()
  expect(t.panes).toEqual(['open session-favorites'])
  const ui = await ($ as any).ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: 'project  (this project)' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'elsewhere' })).toBeDefined()
  expect((await ui.find({ key: 'fav-' + ID }))?.text).toBe('here  (this session)')
  expect((await ui.find({ key: 'fav-' + ID }))?.props.hotkey).toBe('1')
  await ui.press({ key: 'fav-far' })
  expect(t.runs).toEqual([{ argv: ['xdg-open', FAR_LINK], url: FAR_LINK }])
  expect(t.copies).toEqual([])
  expect(t.toasts).toEqual(['Opened a new terminal in /elsewhere with /resume typed in: press Enter there to open far. Closing this session.'])
  await ui.press({ key: 'fav-local' })
  await t.clock.advance(200)
  expect(t.loads).toEqual(['local'])
  expect(t.panes).toEqual(['open session-favorites', 'close session-favorites', 'close session-favorites'])
})

test('a second /favs redraws a pane that is still open, so a note added since shows', async ($, on) => {
  const t = setup(on, { transcript: named('* here'), favorites: { [ID]: fav('* here'), b: fav('* beta', SAME + 'b.jsonl') } })
  await command($, 'favs', '')
  const ui = await ($ as any).ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /test note/ })).toBeUndefined()
  await command($, 'fav', 'test note')
  await command($, 'favs', '')
  await t.clock.settle()
  expect((await ui.find({ key: 'fav-' + ID }))?.text).toBe('here  · test note  (this session)')
})

test('switching to another conversation closes the /favs pane, whose marks belong to the old one', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), b: fav('* beta', SAME + 'b.jsonl') } })
  await command($, 'favs', '')
  await ($ as any).session.load({ id: 'b' })
  await t.clock.advance(100)
  expect(t.panes).toEqual(['open session-favorites', 'close session-favorites'])
})

test('/favs <number> opens a favorite of this project, and refuses a wrong number or this session', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), other: fav('* there', SAME + 'o.jsonl') } })
  expect((await command($, 'favs', '1')).text).toBe('That is this session.')
  expect((await command($, 'favs', '7')).text).toContain('There is no favorite number 7')
  expect((await command($, 'favs', '0')).text).toContain('There is no favorite number 0')
  expect((await command($, 'favs', '2')).text).toBe('Opening there.')
  await t.clock.advance(200)
  expect(t.loads).toEqual(['other'])
  expect(t.copies).toEqual([])
})

test('/favs <number> opens a favorite of another project in a new terminal through the claude-cli link', async ($, on) => {
  const t = setup(on, { favorites: { far: { path: OTHER + 'far.jsonl', title: '* far', cwd: '/elsewhere' } } })
  expect((await command($, 'favs', '1')).text).toBe('Opened a new terminal in /elsewhere with /resume typed in: press Enter there to open far. Closing this session.')
  expect(t.runs).toEqual([{ argv: ['xdg-open', FAR_LINK], url: FAR_LINK }])
  expect(t.copies).toEqual([])
  await t.clock.advance(100)
  expect(t.commands).toEqual(['exit'])
})

test('on Windows the link opens with PowerShell, the URL passed in an environment variable rather than on the command line', async ($, on) => {
  const t = setup(on, { favorites: { far: { path: OTHER + 'far.jsonl', title: '* far', cwd: '/elsewhere' } }, platform: 'windows' })
  await command($, 'favs', '1')
  expect(t.runs).toEqual([{ argv: ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', 'Start-Process $env:SESSION_FAVORITES_URL'], url: FAR_LINK }])
})

test('in Windows Terminal another project opens in a new tab of the current window, resumed at once', async ($, on) => {
  const t = setup(on, { favorites: { far: { path: OTHER + 'far.jsonl', title: '* far', cwd: 'D:\\other project' } }, platform: 'windows', inWindowsTerminal: true })
  expect((await command($, 'favs', '1')).text).toBe('Opened far in a new Windows Terminal tab. Closing this session.')
  await t.clock.advance(100)
  expect(t.commands).toEqual(['exit'])
  expect(t.runs).toEqual([{ argv: ['wt.exe', '-w', '0', 'new-tab', '-d', 'D:\\other project', 'cmd', '/d', '/c', 'set NoDefaultCurrentDirectoryInExePath=1&& claude --resume far'], url: '' }])
})

test('when the Windows Terminal tab does not open, the link opens a new window instead', async ($, on) => {
  const t = setup(on, { favorites: { far: { path: OTHER + 'far.jsonl', title: '* far', cwd: '/elsewhere' } }, platform: 'windows', inWindowsTerminal: true, tabFails: true })
  expect((await command($, 'favs', '1')).text).toContain('Opened a new terminal in /elsewhere')
  expect(t.runs.map((r) => r.argv[0])).toEqual(['wt.exe', 'powershell.exe'])
  expect(t.runs[1]!.url).toBe(FAR_LINK)
})

test('a Windows Terminal tab for a favorite whose folder is gone opens with no folder', async ($, on) => {
  const t = setup(on, { favorites: { far: { path: OTHER + 'far.jsonl', title: '* far', cwd: '/elsewhere' } }, platform: 'windows', inWindowsTerminal: true, missing: ['elsewhere'] })
  await command($, 'favs', '1')
  expect(t.runs[0]!.argv).toEqual(['wt.exe', '-w', '0', 'new-tab', 'cmd', '/d', '/c', 'set NoDefaultCurrentDirectoryInExePath=1&& claude --resume far'])
})

test('with close_current off, opening another project leaves this session open', { options: { close_current: false } }, async ($, on) => {
  const t = setup(on, { favorites: { far: { path: OTHER + 'far.jsonl', title: '* far', cwd: '/elsewhere' } } })
  expect((await command($, 'favs', '1')).text).toBe('Opened a new terminal in /elsewhere with /resume typed in: press Enter there to open far.')
  await t.clock.advance(100)
  expect(t.commands).toEqual([])
})

test('when nothing opens, the command is copied and this session stays open', async ($, on) => {
  const t = setup(on, { favorites: { far: { path: OTHER + 'far.jsonl', title: '* far', cwd: '/elsewhere' } }, linkFails: true })
  await command($, 'favs', '1')
  await t.clock.advance(100)
  expect(t.copies).toEqual(["cd '/elsewhere' && claude --resume far"])
  expect(t.commands).toEqual([])
})

test('on macOS the link opens with open', async ($, on) => {
  const t = setup(on, { favorites: { far: { path: OTHER + 'far.jsonl', title: '* far', cwd: '/elsewhere' } }, platform: 'macos' })
  await command($, 'favs', '1')
  expect(t.runs).toEqual([{ argv: ['open', FAR_LINK], url: FAR_LINK }])
})

test('/favs <number> copies the resume command for a favorite of another project when no terminal opens', async ($, on) => {
  const t = setup(on, { favorites: { far: { path: OTHER + 'far.jsonl', title: '* far', cwd: '/elsewhere' } }, linkFails: true })
  const answer = await command($, 'favs', '1')
  expect(t.copies).toEqual(["cd '/elsewhere' && claude --resume far"])
  expect(answer.text).toBe("far is in another project, so it opens from a shell. Copied to the clipboard: cd '/elsewhere' && claude --resume far")
  await t.clock.advance(200)
  expect(t.loads).toEqual([])
})

test('in the Desktop app the /favs pane opens a favorite of this project through the claude:// link, since only the app switches sessions there', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), local: fav('* near', SAME + 'near.jsonl') }, surfaces: ['desktop'] })
  const answer = await command($, 'favs', '')
  expect(answer.text).toBeUndefined()
  expect(t.panes).toEqual(['open session-favorites'])
  const ui = await ($ as any).ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: 'Type to search, or a number and Enter · click to open · Esc: close' })).toBeDefined()
  await ui.press({ key: 'fav-local' })
  await t.clock.advance(200)
  expect(t.loads).toEqual([])
  expect(t.runs).toEqual([{ argv: ['xdg-open', 'claude://resume?session=local'], url: 'claude://resume?session=local' }])
  expect(t.toasts).toEqual(['Opening near in Claude Desktop.'])
})

test('where the pane cannot be shown, /favs closes it and puts the list in the conversation instead', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), local: { path: SAME + 'near.jsonl', title: '* near', cwd: 'D:\\work' } }, surfaces: ['desktop'], paneRefused: true })
  const answer = await command($, 'favs', '')
  expect(answer.text).toBe(['Favorite sessions:', '', 'project  (this project)  ·  /work/project', '', '- 1: here  (this session)', '', 'work  (this project)  ·  D:\\work', '', '- 2: near', '', 'Open one with /favs <number>, or filter the list with /favs <text>.'].join('\n'))
  expect(answer.isTextDisplayOnly).toBe(true)
  expect(t.panes).toEqual(['open session-favorites', 'close session-favorites'])
})

test('a pane left open across a plugin reload, which empties its list, asks for /favs again', async ($, on) => {
  setup(on, { favorites: { [ID]: fav('* here') } })
  const ui = await ($ as any).ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /Run \/favs again/ })).toBeDefined()
})

test('/favs <number> in the Desktop app opens the session through the claude:// link', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), other: fav('* there', SAME + 'o.jsonl') }, surfaces: ['desktop'] })
  expect((await command($, 'favs', '2')).text).toBe('Opening there in Claude Desktop.')
  expect(t.runs).toEqual([{ argv: ['xdg-open', 'claude://resume?session=other'], url: 'claude://resume?session=other' }])
  await t.clock.advance(200)
  expect(t.loads).toEqual([])
})

test('/favs <number> in the Desktop app copies the command when the link does not open', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), other: fav('* there', SAME + 'o.jsonl') }, surfaces: ['desktop'], linkFails: true })
  expect((await command($, 'favs', '2')).text).toContain("there opens from this app's session list")
  expect(t.copies).toEqual(["cd '/work/project' && claude --resume other"])
})

test('in VS Code /favs <number> copies the command and opens no link', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), other: fav('* there', SAME + 'o.jsonl') }, surfaces: ['vscode'] })
  expect((await command($, 'favs', '2')).text).toContain('Copied to the clipboard')
  expect(t.runs).toEqual([])
})

test('/favs <number> opens in place when a phone shows the session too, because the terminal still runs it', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), other: fav('* there', SAME + 'o.jsonl') }, surfaces: ['mobile', 'terminal'] })
  expect((await command($, 'favs', '2')).text).toBe('Opening there.')
  await t.clock.advance(200)
  expect(t.loads).toEqual(['other'])
})

test('/favs with no favorites says how to add one', async ($, on) => {
  setup(on, {})
  expect((await command($, 'favs', '')).text).toBe('No favorites yet. Mark a session with /fav.')
})

// The Desktop app and VS Code render the text as Markdown, where an ordered list keeps only its first number and counts on from it (CommonMark).
// Plain lines next to each other join into one paragraph there, so each favorite must also stay a line of its own: a bullet item, or blank lines around it.
test('a filtered text list leaving favorites 1 and 3 of one project writes no Markdown ordered list, and keeps each favorite on its own line', async ($, on) => {
  const favorites = { [ID]: fav('* here'), a: { ...fav('* alpha', SAME + 'a.jsonl'), note: 'deploy' }, b: fav('* beta', SAME + 'b.jsonl'), c: { ...fav('* gamma', SAME + 'c.jsonl'), note: 'deploy' } }
  setup(on, { favorites, surfaces: ['vscode'] })
  const lines = (await command($, 'favs', 'deploy')).text.split('\n')
  expect(lines.filter((l: string) => /^ {0,3}\d{1,9}[.)]( |$)/.test(l))).toEqual([])
  const alpha = lines.findIndex((l: string) => l.includes('alpha'))
  const gamma = lines.findIndex((l: string) => l.includes('gamma'))
  expect(lines[alpha]).toMatch(/(^|\D)1(\D|$)/)
  expect(lines[gamma]).toMatch(/(^|\D)3(\D|$)/)
  const ownLine = (i: number) => /^ {0,3}[-+*] /.test(lines[i]!) || (!lines[i - 1]?.trim() && !lines[i + 1]?.trim())
  expect([alpha, gamma].filter((i) => !ownLine(i)).map((i) => lines[i])).toEqual([])
})

// Without isTextDisplayOnly a command's text goes into the requests the model reads, and the list names every project's folders and notes.
test('the /favs text list, whole or filtered, is shown to the person and kept out of model requests', async ($, on) => {
  const favorites = { [ID]: fav('* here'), a: fav('* alpha', SAME + 'a.jsonl'), b: fav('* beta', SAME + 'b.jsonl') }
  setup(on, { favorites, surfaces: ['vscode'] })
  expect((await command($, 'favs', '')).isTextDisplayOnly).toBe(true)
  expect((await command($, 'favs', 'a')).isTextDisplayOnly).toBe(true)
})

// A Pane refuses a tree with a control character in a text child, and a refused pane opens blank.
test('a control character in a session name or note is dropped, so the /favs pane still draws', async ($, on) => {
  const favorites = { [ID]: fav('* here'), b: { ...fav('* bad\u0007name', SAME + 'b.jsonl'), note: 'x\u001b[31my' } }
  setup(on, { favorites })
  await command($, 'favs', '')
  const ui = await ($ as any).ui.mount(PANE)
  expect((await ui.find({ key: 'fav-b' }))?.text).toBe('badname  · x[31my')
})

test('in a narrow /favs pane a project heading and its folder stay on one line each, the folder keeping its tail', async ($, on) => {
  setup(on, { favorites: { [ID]: fav('* here'), far: { path: OTHER + 'far.jsonl', title: '* far', cwd: '/a/very/long/path/to/elsewhere' } } })
  await command($, 'favs', '')
  const ui = await ($ as any).ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: 'elsewhere' }))?.props.wrap).toBe('truncate')
  expect((await ui.find({ type: 'Text', text: '/a/very/long/path/to/elsewhere' }))?.props.wrap).toBe('truncate-start')
})

// A plain Button shows its number only through a hotkey, and hotkeys stop at 9, yet /favs <n> and /unfav <n> take every number.
test('in the /favs pane favorites 10 and up show their number too', async ($, on) => {
  const favorites: Record<string, Favorite> = {}
  for (let i = 1; i <= 12; i++) favorites['s' + i] = fav('* n' + String(i).padStart(2, '0'), SAME + 's' + i + '.jsonl')
  setup(on, { favorites })
  await command($, 'favs', '')
  const ui = await ($ as any).ui.mount(PANE)
  expect((await ui.find({ key: 'fav-s9' }))?.text).toBe('n09')
  expect((await ui.find({ key: 'fav-s10' }))?.text).toBe('10: n10')
  expect((await ui.find({ key: 'fav-s12' }))?.text).toBe('12: n12')
})


test('a favorite whose stored path is under a moved Claude Code folder is found under the current one, not dropped', async ($, on) => {
  const old = '/old/home/.claude/projects/q/far.jsonl'
  const t = setup(on, { favorites: { [ID]: fav('* here'), far: { path: old, title: '* far', cwd: '/elsewhere' } }, missing: [old], surfaces: [] })
  const answer = await command($, 'favs', '')
  expect(answer.text).toContain('far')
  expect(answer.text).not.toContain('Removed from favorites')
  expect((t.store.get('far') as Favorite).path).toBe(OTHER + 'far.jsonl')
})

test('a transcript whose read is refused keeps its stored name, and the rest of the list still shows', async ($, on) => {
  setup(on, { favorites: { [ID]: fav('* here'), locked: fav('* locked name', OTHER + 'locked.jsonl'), b: fav('* beta', SAME + 'b.jsonl') }, readDenied: ['locked.jsonl'], surfaces: [] })
  const answer = await command($, 'favs', '')
  expect(answer.text).toContain('locked name')
  expect(answer.text).toContain('beta')
})

test('this session stays a favorite while its transcript is not written yet, as when /fav is its first command', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here') }, missing: ['sid-1.jsonl'], surfaces: [] })
  const answer = await command($, 'favs', '')
  expect(answer.text).not.toContain('Removed from favorites')
  expect(t.store.has(ID)).toBe(true)
})

test('a pick from a phone over Remote Control opens no window on the computer and keeps the session, copying the command instead', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), far: { path: OTHER + 'far.jsonl', title: '* far', cwd: '/elsewhere' } }, surfaces: ['terminal', 'mobile'] })
  await command($, 'favs', '')
  const ui = await ($ as any).ui.mount({ ...PANE, surface: 'mobile' })
  await ui.press({ key: 'fav-far' })
  await t.clock.advance(200)
  expect(t.runs).toEqual([])
  expect(t.commands).not.toContain('exit')
  expect(t.copies).toEqual(["cd '/elsewhere' && claude --resume far"])
})

test('/favs <number> sent over Remote Control opens no window on the computer either', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), far: { path: OTHER + 'far.jsonl', title: '* far', cwd: '/elsewhere' } } })
  await ($ as any).command.run({ command: 'favs', args: '2', origin: { kind: 'bridge' } })
  await t.clock.advance(200)
  expect(t.runs).toEqual([])
  expect(t.commands).not.toContain('exit')
})

test('a VS Code terminal that inherited WT_SESSION opens another project through the link, not a Windows Terminal tab', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), far: { path: OTHER + 'far.jsonl', title: '* far', cwd: 'D:\\other project' } }, platform: 'windows', inWindowsTerminal: true, termProgram: 'vscode' })
  await command($, 'favs', '2')
  expect(t.runs.map((r) => r.argv[0])).toEqual(['powershell.exe'])
})

test('/unfav reads a number as /favs does, so 2.0 or 0x2 is no number', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), other: fav('* there', SAME + 'o.jsonl') } })
  expect((await command($, 'unfav', '2.0')).text).toContain('There is no favorite number 2.0')
  expect((await command($, 'unfav', '0x2')).text).toContain('There is no favorite number 0x2')
  expect(t.questions).toEqual([])
})

test('/unfav on a session that is not a favorite says so', async ($, on) => {
  setup(on, { transcript: named('plain chat') })
  expect((await command($, 'unfav', '')).text).toBe('This session is not a favorite.')
})

test('the removed marker goes when its session is opened, even if the prefix was already taken off', async ($, on) => {
  const t = setup(on, { transcript: named('old chat'), favorites: { [ID]: { removed: true } as any } })
  await ($ as any).session.load({ id: ID })
  await t.clock.advance(1000)
  expect(t.renames).toEqual([])
  expect(t.store.has(ID)).toBe(false)
})

test('a control character in a project folder is dropped, so the /favs pane still draws', async ($, on) => {
  setup(on, { favorites: { [ID]: fav('* here'), far: { path: OTHER + 'far.jsonl', title: '* far', cwd: '/odd\u001bname' } } })
  await command($, 'favs', '')
  const ui = await ($ as any).ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: '/oddname' })).toBeDefined()
})


test('the Windows Terminal tab keeps cmd from running a claude.cmd in the favorite\'s folder, and escapes a ; in that folder', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), far: { path: OTHER + 'far.jsonl', title: '* far', cwd: 'D:\\a;b' } }, platform: 'windows', inWindowsTerminal: true })
  await command($, 'favs', '2')
  expect(t.runs[0]!.argv).toEqual(['wt.exe', '-w', '0', 'new-tab', '-d', 'D:\\a\\;b', 'cmd', '/d', '/c', 'set NoDefaultCurrentDirectoryInExePath=1&& claude --resume far'])
})

test('/favs <number> run by another plugin or the SDK opens no window and keeps the session', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), far: { path: OTHER + 'far.jsonl', title: '* far', cwd: '/elsewhere' } } })
  for (const kind of ['plugin', 'sdk']) await ($ as any).command.run({ command: 'favs', args: '2', origin: { kind, name: 'other' } })
  await t.clock.advance(200)
  expect(t.runs).toEqual([])
  expect(t.commands).not.toContain('exit')
})

test('/unfav <number> names the favorites whose sessions were deleted, as /favs does', async ($, on) => {
  setup(on, { favorites: { [ID]: fav('* here'), dead: fav('* dead one', OTHER + 'dead.jsonl') }, missing: ['dead.jsonl'] })
  expect((await command($, 'unfav', '7')).text).toBe('Removed from favorites, their sessions were deleted: dead one\n\nThere is no favorite number 7. Run /favs to see the list.')
})

test('/cd closes an open /favs pane, whose "this project" marks belong to the project it left', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), b: fav('* beta', SAME + 'b.jsonl') } })
  await command($, 'favs', '')
  await command($, 'cd', '../other')
  await t.clock.advance(200)
  expect(t.panes).toEqual(['open session-favorites', 'close session-favorites'])
})

test('a clipboard another mod refuses gives the command to run instead of an error', async ($, on) => {
  setup(on, { favorites: { [ID]: fav('* here'), far: { path: OTHER + 'far.jsonl', title: '* far', cwd: '/elsewhere' } }, surfaces: ['vscode'], copyRefused: true })
  expect((await command($, 'favs', '2')).text).toBe("far opens from this app's session list, or from a terminal. Run: cd '/elsewhere' && claude --resume far")
})

test('the text list drops a control character in a folder, as the pane does', async ($, on) => {
  setup(on, { favorites: { [ID]: fav('* here'), far: { path: OTHER + 'far.jsonl', title: '* far', cwd: '/odd\u0007name' } }, surfaces: [] })
  const text = (await command($, 'favs', '')).text
  expect(text).toContain('/oddname')
  expect(text).not.toContain('\u0007')
})


test('typing in the /favs pane search filters the list at once, keeping each favorite\'s number', async ($, on) => {
  setup(on, { favorites: { [ID]: fav('* here'), a: fav('* alpha', SAME + 'a.jsonl'), b: fav('* beta', SAME + 'b.jsonl'), c: { ...fav('* gamma', SAME + 'c.jsonl'), note: 'beta notes' } } })
  await command($, 'favs', '')
  const ui = await ($ as any).ui.mount(PANE)
  expect((await ui.find({ key: 'search' }))?.props.autoFocus).toBe(true)
  await ui.input({ key: 'search', text: 'BETA', kind: 'change' })
  expect(await ui.find({ key: 'fav-a' })).toBeUndefined()
  expect((await ui.find({ key: 'fav-b' }))?.props.hotkey).toBe('2')
  expect((await ui.find({ key: 'fav-c' }))?.props.hotkey).toBe('3')
  await ui.input({ key: 'search', text: 'nothing like it', kind: 'change' })
  expect(await ui.find({ type: 'Text', text: 'No favorite has "nothing like it" in its name, note or folder.' })).toBeDefined()
})

test('Enter in the /favs pane search opens the first favorite it shows', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), a: fav('* alpha', SAME + 'a.jsonl'), b: fav('* beta', SAME + 'b.jsonl') } })
  await command($, 'favs', '')
  const ui = await ($ as any).ui.mount(PANE)
  await ui.input({ key: 'search', text: 'bet', kind: 'submit' })
  await t.clock.advance(200)
  expect(t.loads).toEqual(['b'])
})

test('in the Desktop app, remove in the /favs pane takes two presses, then drops the favorite from the list and the store', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), b: fav('* beta', SAME + 'b.jsonl') }, surfaces: ['desktop'] })
  await command($, 'favs', '')
  const ui = await ($ as any).ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'unfav-b' })
  expect(t.store.get('b')).toEqual(fav('* beta', SAME + 'b.jsonl'))
  expect((await ui.find({ key: 'unfav-b' }))?.text).toBe('press again to remove')
  await ui.press({ key: 'unfav-b' })
  await t.clock.advance(200)
  expect(t.store.get('b')).toEqual({ removed: true })
  expect(await ui.find({ key: 'fav-b' })).toBeUndefined()
  expect(t.toasts).toEqual(['Removed beta from favorites.'])
})

test('a remove press armed on one favorite is dropped by typing in the search', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), b: fav('* beta', SAME + 'b.jsonl') }, surfaces: ['desktop'] })
  await command($, 'favs', '')
  const ui = await ($ as any).ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'unfav-b' })
  await ui.input({ key: 'search', text: 'b', kind: 'change' })
  expect((await ui.find({ key: 'unfav-b' }))?.text).toBe('remove')
  await ui.press({ key: 'unfav-b' })
  await t.clock.advance(200)
  expect(t.store.get('b')).toEqual(fav('* beta', SAME + 'b.jsonl'))
})

test('removing this session in the /favs pane takes its prefix off at once, and an emptied list says so', async ($, on) => {
  const t = setup(on, { transcript: named('* here'), favorites: { [ID]: fav('* here') }, surfaces: ['desktop'] })
  await command($, 'favs', '')
  const ui = await ($ as any).ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'unfav-' + ID })
  await ui.press({ key: 'unfav-' + ID })
  await t.clock.advance(200)
  expect(t.store.get(ID)).toEqual({ removed: true })
  expect(t.renames).toEqual(['here'])
  expect(await ui.find({ type: 'Text', text: 'No favorites left.' })).toBeDefined()
})


// The terminal raises ui.focus as the ring moves; the test raises it as the engine would.
// The kit cannot raise ui.key for a Pane, so the Delete key reaches the same two-step removal that the Desktop app's remove button tests here.
const focus = ($: any, element: string) => $.ui.focus({ component: 'Pane', requestId: 'session-favorites', plugin: 'session-favorites', element, origin: 'person' })

test('in a terminal the list has no remove buttons, and a favorite asked once shows that Delete removes it', async ($, on) => {
  setup(on, { favorites: { [ID]: fav('* here'), b: fav('* beta', SAME + 'b.jsonl') }, surfaces: ['desktop', 'terminal'] })
  await command($, 'favs', '')
  const desktop = await ($ as any).ui.mount({ ...PANE, surface: 'desktop' })
  await desktop.press({ key: 'unfav-b' })
  const terminal = await ($ as any).ui.mount(PANE)
  expect(await terminal.find({ key: 'unfav-b' })).toBeUndefined()
  expect((await terminal.find({ key: 'fav-b' }))?.text).toBe('beta  · Delete again to remove')
})

test('moving the focus off a favorite asked once for removal disarms it', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), a: fav('* alpha', SAME + 'a.jsonl'), b: fav('* beta', SAME + 'b.jsonl') }, surfaces: ['desktop'] })
  await command($, 'favs', '')
  const ui = await ($ as any).ui.mount({ ...PANE, surface: 'desktop' })
  await focus($, 'fav-b')
  await ui.press({ key: 'unfav-b' })
  await focus($, 'fav-a')
  expect((await ui.find({ key: 'unfav-b' }))?.text).toBe('remove')
  await ui.press({ key: 'unfav-b' })
  await t.clock.advance(200)
  expect(t.store.get('b')).toEqual(fav('* beta', SAME + 'b.jsonl'))
})


test('the copied PowerShell command doubles typographic single quotes too, which PowerShell also ends a string with', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), far: { path: OTHER + 'far.jsonl', title: '* far', cwd: 'D:\\Bob\u2019s; calc #' } }, surfaces: ['vscode'], platform: 'windows' })
  await command($, 'favs', '2')
  expect(t.copies).toEqual(["Set-Location -LiteralPath 'D:\\Bob\u2019\u2019s; calc #'; claude --resume far"])
})

test('a number and Enter in the /favs pane search opens the favorite with that number, not one whose text holds the digit', async ($, on) => {
  const favorites: Record<string, Favorite> = { [ID]: fav('* here') }
  for (let i = 1; i <= 11; i++) favorites['s' + i] = fav('* n' + String(i).padStart(2, '0') + (i === 1 ? ' 2026' : ''), SAME + 's' + i + '.jsonl')
  const t = setup(on, { favorites })
  await command($, 'favs', '')
  const ui = await ($ as any).ui.mount(PANE)
  await ui.input({ key: 'search', text: '12', kind: 'submit' })
  await t.clock.advance(200)
  expect(t.loads).toEqual(['s11'])
})

test('in the Desktop app a press on the armed row\'s own remove button, which moves the focus there, still removes it', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), b: fav('* beta', SAME + 'b.jsonl') }, surfaces: ['desktop'] })
  await command($, 'favs', '')
  const ui = await ($ as any).ui.mount({ ...PANE, surface: 'desktop' })
  await focus($, 'unfav-b')
  await ui.press({ key: 'unfav-b' })
  await focus($, 'unfav-b')
  await ui.press({ key: 'unfav-b' })
  await t.clock.advance(200)
  expect(t.store.get('b')).toEqual({ removed: true })
})

test('a first ask to remove expires, so a second one much later asks again', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), b: fav('* beta', SAME + 'b.jsonl') }, surfaces: ['desktop'] })
  await command($, 'favs', '')
  const ui = await ($ as any).ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'unfav-b' })
  await t.clock.advance(11000)
  expect((await ui.find({ key: 'unfav-b' }))?.text).toBe('remove')
  await ui.press({ key: 'unfav-b' })
  await t.clock.advance(200)
  expect(t.store.get('b')).toEqual(fav('* beta', SAME + 'b.jsonl'))
})

test('a typed /fav or /unfav closes an open /favs pane, whose list it made stale', async ($, on) => {
  const t = setup(on, { transcript: named('* here'), favorites: { [ID]: fav('* here'), b: fav('* beta', SAME + 'b.jsonl') } })
  await command($, 'favs', '')
  await command($, 'unfav', '')
  await t.clock.advance(200)
  expect(t.panes).toEqual(['open session-favorites', 'close session-favorites'])
  await command($, 'favs', '')
  await command($, 'fav', 'a note')
  await t.clock.advance(200)
  expect(t.panes).toEqual(['open session-favorites', 'close session-favorites', 'open session-favorites', 'close session-favorites'])
})

test('the /unfav dialog shows the folder without control characters', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), far: { path: OTHER + 'far.jsonl', title: '* far', cwd: '/odd\u0007name' } } })
  await command($, 'unfav', '2')
  expect(t.questions).toEqual(['Remove "far" (/oddname) from favorites?'])
})

test('a store key that is not a session id is skipped, so it never reaches a command line', async ($, on) => {
  setup(on, { favorites: { [ID]: fav('* here'), 'x" & calc': fav('* odd', SAME + 'odd.jsonl') }, surfaces: [] })
  expect((await command($, 'favs', '')).text).not.toContain('odd')
})
