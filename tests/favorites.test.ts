import { expect, mock, test } from 'claude-code/testing'
import { dateText } from '../hooks/listing'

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

// A transcript with no message in it shows the time its file was written, here the time of the test run, so a test about something else drops it.
const dateless = (text: string | undefined) => text?.replace(/  · \d[\d./-]*,?\s\d\d:\d\d(\s[AP]M)?(?=  |\n|$)/g, '')

// A command the person typed at the prompt, as the engine stamps it; the kit leaves origin unset unless the test gives one.
const command = ($: any, name: string, args: string) => $.command.run({ command: name, args, origin: { kind: 'composer' } })

// Stubs every Claude Code answer the mod needs and records what the mod did.
const DAY_MS = 24 * 60 * 60 * 1000

// transcripts gives a file its own text by its file name; the others hold transcript.
// ageDays gives a file's age by its file name; settings is what the settings of every source merge into, policy what the managed ones hold.
// linkFails makes every link the mod opens fail, as with no handler registered; platform is what session.info reports.
// over replaces the stub of an event, given the stub it replaces.
function setup(kitOn: any, opts: { transcript?: string; transcripts?: Record<string, string>; favorites?: Record<string, Favorite>; missing?: string[]; surfaces?: string[]; saved?: string; ageDays?: Record<string, number>; settings?: object; policy?: object; paneRefused?: boolean; denied?: string[]; readDenied?: string[]; termProgram?: string; copyRefused?: boolean; answer?: string | null; linkFails?: boolean; platform?: string; inWindowsTerminal?: boolean; tabFails?: boolean; dataRules?: string[]; over?: Record<string, (stub: any) => any> }) {
  const on: any = (event: string, ...rest: any[]) => {
    const stub = rest.pop()
    kitOn(event, ...rest, opts.over?.[event]?.(stub) ?? stub)
  }
  const path = SAME + 'sid-1.jsonl'
  const now = Date.now()
  const bytesOf = (p: string) => new TextEncoder().encode(opts.transcripts?.[p.split(/[\\/]/).pop() ?? p] ?? opts.transcript ?? '')
  const store = new Map<string, unknown>(Object.entries(opts.favorites ?? {}))
  const renames: string[] = []
  // Every command the mod runs through the engine, such as rename or exit.
  const commands: string[] = []
  const loads: string[] = []
  const logs: string[] = []
  const runs: Array<{ argv: string[]; url: string }> = []
  const clock = mock.clock(on)
  on('session.id', () => ({ value: ID }))
  // A shell cd moved session.cwd, while session.root, which a favorite stores, stays at the project.
  on('session.cwd', () => ({ value: CWD + '/src' }))
  on('session.root', () => ({ value: CWD }))
  on('session.info', () => ({ value: { transcriptPath: path, platform: opts.platform ?? 'linux', dataRules: opts.dataRules ?? [] } }))
  on('session.surfaces', () => ({ value: opts.surfaces ?? ['terminal'] }))
  // A key's version is the place of its value among all seen so far, 0 when unset, so a write a test makes past the stubs, as another session would, moves it too.
  const states = ['']
  const versionOf = (key: string) => {
    const state = store.has(key) ? key + JSON.stringify(store.get(key)) : ''
    if (!states.includes(state)) states.push(state)
    return states.indexOf(state)
  }
  // A write with ifVersion lands only while the key stands at that version, and says whether it did.
  const write = (e: any, answer: string, change: () => void) => {
    const lands = e.ifVersion === undefined || e.ifVersion === versionOf(e.key)
    if (lands) change()
    return { value: e.ifVersion === undefined ? undefined : { [answer]: lands, version: versionOf(e.key) } }
  }
  on('store.get', ($: any, e: any) => ({ value: store.get(e.key), ...(e.isVersioned ? { version: versionOf(e.key) } : {}) }))
  on('store.set', ($: any, e: any) => write(e, 'isSet', () => store.set(e.key, e.value)))
  on('store.delete', ($: any, e: any) => write(e, 'isDeleted', () => store.delete(e.key)))
  on('store.keys', () => ({ value: [...store.keys()] }))
  // e.path arrives absolute, with the OS's separators, so a missing file is matched by its file name.
  const ageOf = (p: string) => opts.ageDays?.[p.split(/[\\/]/).pop() ?? p] ?? 0
  on('fs.stat', ($: any, e: any) => (opts.missing?.some((m) => e.path.replace(/\\/g, '/').endsWith(m)) ? { deny: 'ENOENT' } : opts.denied?.some((m) => e.path.endsWith(m)) ? { deny: 'EACCES' } : { value: { kind: 'file', size: bytesOf(e.path).length, mtimeMs: now - ageOf(e.path) * DAY_MS, isLink: false } }))
  on('settings.read', ($: any, e: any) => ({ value: (e.source === 'policy' ? opts.policy : opts.settings) ?? {} }))
  // custom-title.json exists only when opts.saved names it.
  const reads: Array<{ offset: number; length: number }> = []
  on('fs.read', ($: any, e: any) => {
    if (opts.readDenied?.some((m) => e.path.endsWith(m))) return { deny: 'EACCES' }
    if (e.path.endsWith('custom-title.json')) return opts.saved ? { value: JSON.stringify({ customTitle: opts.saved, by: 'command' }) } : { deny: 'ENOENT' }
    const bytes = bytesOf(e.path)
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

test('a name in any script, with combining accents and emoji, is read and kept as written', async ($, on) => {
  const title = '修复 チェック भुगतान إصلاح déjà Cafe\u0301 🚀'
  const t = setup(on, { transcript: named(title) })
  await command($, 'fav', '')
  await t.clock.advance(200)
  expect(t.renames).toEqual(['* ' + title])
  expect(t.store.get(ID)).toEqual({ path: t.path, cwd: CWD, title: '* ' + title })
})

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

for (const typed of ['* fake', '* * fake']) {
  test(`the prefix of a typed /rename ${typed} on a session that is not a favorite is dropped whole, so the next open does not adopt it`, async ($, on) => {
    const t = setup(on, {})
    await command($, 'rename', typed)
    expect(t.renames).toEqual(['fake'])
  })
}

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

test('/favs prints a text list where no app draws, as in claude -p: this project first, this session before the others, with marks', async ($, on) => {
  const favorites = { d: { path: OTHER + 'd.jsonl', title: '* far', cwd: '/elsewhere' }, [ID]: fav('* here'), c: fav('', SAME + 'c.jsonl') }
  const t = setup(on, { favorites, surfaces: [] })
  const answer = await command($, 'favs', '')
  expect(dateless(answer.text)).toBe(['Favorite sessions:', '', 'project  (this project)  ·  /work/project', '', '- 1: here  (this session)', '- 2: c', '', 'elsewhere  ·  /elsewhere', '', '- 3: far', '', 'Get the command that opens one in a terminal with /favs <number>, or filter the list with /favs <text>.'].join('\n'))
  expect(t.loads).toEqual([])
})

test('/fav <note> saves a note that /favs shows, and a later /fav with no text keeps it', async ($, on) => {
  const t = setup(on, { transcript: named('Billing fixes'), surfaces: [] })
  expect((await command($, 'fav', 'release checklist')).text).toBe('Added to favorites. Note: release checklist')
  expect(t.store.get(ID)).toEqual({ path: t.path, cwd: CWD, title: '* Billing fixes', note: 'release checklist' })
  await command($, 'fav', '')
  expect(t.store.get(ID)).toEqual({ path: t.path, cwd: CWD, title: '* Billing fixes', note: 'release checklist' })
  expect(dateless((await command($, 'favs', '')).text)).toContain('- 1: Billing fixes  · release checklist  (this session)')
})

test('/favs <text> filters by name, note or folder and keeps the full-list numbers', async ($, on) => {
  const favorites = { [ID]: fav('* here'), a: { ...fav('* alpha', SAME + 'a.jsonl'), note: 'deploy notes' }, b: fav('* beta', SAME + 'b.jsonl'), c: { path: OTHER + 'c.jsonl', title: '* gamma', cwd: '/deploy/tools' } }
  setup(on, { favorites, surfaces: [] })
  const answer = await command($, 'favs', 'DEPLOY')
  expect(dateless(answer.text)).toContain('- 2: alpha  · deploy notes')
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
  const t = setup(on, { favorites, surfaces: [], settings: { cleanupPeriodDays: 14 }, ageDays: { 'soon.jsonl': 10.5, 'fine.jsonl': 2 } })
  const answer = await command($, 'favs', '')
  expect(dateless(answer.text)).toContain('- 2: fine\n')
  expect(dateless(answer.text)).toContain('- 3: soon  (cleanup in 4 days)')
  expect(answer.text).toContain('send a message in it to keep it longer')
  expect(t.store.has('soon')).toBe(true)
})

test('/unfav <number> asks first, then removes another favorite without opening or renaming it', async ($, on) => {
  const t = setup(on, { transcripts: { 'sid-1.jsonl': named('* here') }, favorites: { [ID]: fav('* here'), other: fav('* there', SAME + 'o.jsonl') } })
  const answer = await command($, 'unfav', '2')
  expect(t.questions).toEqual(['Remove "there" (/work/project) from favorites?'])
  expect(answer.text).toContain('Removed there from favorites')
  expect(t.store.get('other')).toEqual({ removed: true })
  expect(t.store.has(ID)).toBe(true)
  await t.clock.advance(200)
  expect(t.renames).toEqual([])
  expect((await command($, 'unfav', '9')).text).toContain('There is no favorite number 9')
})

for (const [answer, says] of [['Keep', 'Kept there in favorites.'], ['wait', 'Kept there in favorites.'], [null, 'Nothing removed']] as const) {
  test(`/unfav <number> keeps the favorite when its question is ${answer === null ? 'closed' : 'answered "' + answer + '"'}`, async ($, on) => {
    const t = setup(on, { favorites: { [ID]: fav('* here'), other: fav('* there', SAME + 'o.jsonl') }, answer })
    expect((await command($, 'unfav', '2')).text).toContain(says)
    expect(t.store.get('other')).toEqual(fav('* there', SAME + 'o.jsonl'))
  })
}

test('a refused check of a transcript keeps the favorite: only a file that is not there counts as deleted', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), locked: fav('* locked', OTHER + 'locked.jsonl') }, denied: ['locked.jsonl'], surfaces: [] })
  const answer = await command($, 'favs', '')
  // A file that could not be looked at has no date to show.
  expect(answer.text).toContain(': locked\n')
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
  expect(t.store.get(ID)).toEqual({ removed: true })
})

test('a removed session whose rename never ran is not adopted when opened again', async ($, on) => {
  const t = setup(on, { transcript: named('* old chat'), favorites: { [ID]: { removed: true } as any }, over: { 'command.run': () => () => ({ deny: 'the session ended first' }) } })
  for (let i = 0; i < 2; i++) {
    await ($ as any).session.load({ id: ID })
    await t.clock.advance(1000)
  }
  expect(t.store.get(ID)).toEqual({ removed: true })
})

test('/cd moves a favorite\'s stored path at once, so a session closed before any turn is not taken for deleted', async ($, on) => {
  const t = setup(on, { transcript: named('* chat'), favorites: { [ID]: fav('* chat', OTHER + 'sid-1.jsonl') } })
  await command($, 'cd', '../other')
  await t.clock.advance(200)
  expect(t.commands).toContain('cd')
  expect(t.store.get(ID)).toEqual(fav('* chat', t.path))
})

// PowerShell has no && and ends a string at a typographic single quote too; in a POSIX shell single quotes keep a $ literal.
for (const [platform, cwd, copied] of [
  ['windows', "D:\\Bob's work", "Set-Location -LiteralPath 'D:\\Bob''s work'; claude --resume far"],
  ['windows', 'D:\\Bob\u2019s; calc #', "Set-Location -LiteralPath 'D:\\Bob\u2019\u2019s; calc #'; claude --resume far"],
  ['linux', "/home/u/it's $HOME", "cd '/home/u/it'\\''s $HOME' && claude --resume far"],
] as const) {
  test(`on ${platform} the copied command quotes the folder ${cwd}`, async ($, on) => {
    const t = setup(on, { favorites: { far: { ...far, cwd } }, surfaces: ['vscode'], platform })
    await command($, 'favs', '1')
    expect(t.copies).toEqual([copied])
  })
}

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

// Runs /favs, or /favs <text>, and mounts the pane it opened.
const openPane = async ($: any, view: object = PANE, text = '') => {
  await command($, 'favs', text)
  return $.ui.mount(view)
}

test('the /favs pane groups favorites by project, opens this project\'s in place and another project\'s in a new terminal', async ($, on) => {
  const favorites = { [ID]: fav('* here'), local: fav('* near', SAME + 'near.jsonl'), far: { path: OTHER + 'far.jsonl', title: '* far', cwd: '/elsewhere' } }
  const t = setup(on, { favorites })
  const answer = await command($, 'favs', '')
  expect(answer.text).toBeUndefined()
  expect(t.panes).toEqual(['open session-favorites'])
  const ui = await ($ as any).ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: 'project  (this project)' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'elsewhere' })).toBeDefined()
  expect(dateless((await ui.find({ key: 'fav-' + ID }))?.text)).toBe('here  (this session)')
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
  expect(dateless((await ui.find({ key: 'fav-' + ID }))?.text)).toBe('here  · test note  (this session)')
})

for (const [what, title, act] of [
  ['/fav <note>', '* here', ($: any) => command($, 'fav', 'a note')],
  ['/fav in a session with no name yet', '', ($: any) => command($, 'fav', '')],
  ['/unfav', '* here', ($: any) => command($, 'unfav', '')],
  ['/unfav <number>', '* here', ($: any) => command($, 'unfav', '2')],
  ['/rename', '* here', ($: any) => command($, 'rename', 'new name')],
  ['/cd', '* here', ($: any) => command($, 'cd', '../other')],
  ['a switch to another conversation', '* here', ($: any) => $.session.load({ id: 'b' })],
] as const) {
  test(`${what} closes an open /favs pane, whose list or marks it makes stale`, async ($, on) => {
    const t = setup(on, { transcript: title && named(title), favorites: { [ID]: fav(title), b: beta } })
    await command($, 'favs', '')
    await act($)
    await t.clock.advance(200)
    expect(t.panes).toEqual(['open session-favorites', 'close session-favorites'])
  })
}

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

// On Windows the link goes in an environment variable rather than on the command line; WSL inside Windows Terminal has its WT_SESSION too, but wt.exe would start a Windows shell.
for (const [platform, argv] of [
  ['windows', ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', 'Start-Process $env:SESSION_FAVORITES_URL']],
  ['macos', ['open', FAR_LINK]],
  ['wsl', ['xdg-open', FAR_LINK]],
] as const) {
  test(`on ${platform} the link opens with ${argv[0]}`, async ($, on) => {
    const t = setup(on, { favorites: { far }, platform, inWindowsTerminal: platform === 'wsl' })
    await command($, 'favs', '1')
    expect(t.runs).toEqual([{ argv: [...argv], url: FAR_LINK }])
  })
}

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

test('/favs <number> copies the resume command for a favorite of another project when no terminal opens, and this session stays', async ($, on) => {
  const t = setup(on, { favorites: { far }, linkFails: true })
  const answer = await command($, 'favs', '1')
  expect(t.copies).toEqual(["cd '/elsewhere' && claude --resume far"])
  expect(answer.text).toBe("far is in another project, so it opens from a shell. Copied to the clipboard: cd '/elsewhere' && claude --resume far")
  await t.clock.advance(200)
  expect(t.loads).toEqual([])
  expect(t.commands).toEqual([])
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
  expect(dateless(answer.text)).toBe(['Favorite sessions:', '', 'project  (this project)  ·  /work/project', '', '- 1: here  (this session)', '', 'work  (this project)  ·  D:\\work', '', '- 2: near', '', 'Open one with /favs <number>, or filter the list with /favs <text>.'].join('\n'))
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
test('a filtered text list leaving favorites 2 and 4 of one project writes no Markdown ordered list, and keeps each favorite on its own line', async ($, on) => {
  const favorites = { [ID]: fav('* here'), a: { ...fav('* alpha', SAME + 'a.jsonl'), note: 'deploy' }, b: fav('* beta', SAME + 'b.jsonl'), c: { ...fav('* gamma', SAME + 'c.jsonl'), note: 'deploy' } }
  setup(on, { favorites, surfaces: ['vscode'] })
  const lines = dateless((await command($, 'favs', 'deploy')).text)!.split('\n')
  expect(lines.filter((l: string) => /^ {0,3}\d{1,9}[.)]( |$)/.test(l))).toEqual([])
  const alpha = lines.findIndex((l: string) => l.includes('alpha'))
  const gamma = lines.findIndex((l: string) => l.includes('gamma'))
  expect(lines[alpha]).toMatch(/(^|\D)2(\D|$)/)
  expect(lines[gamma]).toMatch(/(^|\D)4(\D|$)/)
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
test('a control character in a session name, note or folder is dropped, so the /favs pane still draws', async ($, on) => {
  const favorites = { [ID]: fav('* here'), b: { ...fav('* bad\u0007name', SAME + 'b.jsonl'), note: 'x\u001b[31my' }, far: { ...far, cwd: '/odd\u001bname' } }
  setup(on, { favorites })
  const ui = await openPane($)
  expect(dateless((await ui.find({ key: 'fav-b' }))?.text)).toBe('badname  · x[31my')
  expect(await ui.find({ type: 'Text', text: '/oddname' })).toBeDefined()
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
  expect(dateless((await ui.find({ key: 'fav-s9' }))?.text)).toBe('n09')
  expect(dateless((await ui.find({ key: 'fav-s10' }))?.text)).toBe('10: n10')
  expect(dateless((await ui.find({ key: 'fav-s12' }))?.text)).toBe('12: n12')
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

test('/favs <number> sent over Remote Control, by another plugin or by the SDK opens no window on the computer and keeps the session', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), far } })
  for (const kind of ['bridge', 'plugin', 'sdk']) await ($ as any).command.run({ command: 'favs', args: '2', origin: { kind, name: 'other' } })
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
  const t = setup(on, { transcript: named('plain chat') })
  expect((await command($, 'unfav', '')).text).toBe('This session is not a favorite.')
  expect(t.store.size).toBe(0)
})

test('the removed marker goes when its session is opened, even if the prefix was already taken off', async ($, on) => {
  const t = setup(on, { transcript: named('old chat'), favorites: { [ID]: { removed: true } as any } })
  await ($ as any).session.load({ id: ID })
  await t.clock.advance(1000)
  expect(t.renames).toEqual([])
  expect(t.store.has(ID)).toBe(false)
})


test('the Windows Terminal tab keeps cmd from running a claude.cmd in the favorite\'s folder, and escapes a ; in that folder', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), far: { path: OTHER + 'far.jsonl', title: '* far', cwd: 'D:\\a;b' } }, platform: 'windows', inWindowsTerminal: true })
  await command($, 'favs', '2')
  expect(t.runs[0]!.argv).toEqual(['wt.exe', '-w', '0', 'new-tab', '-d', 'D:\\a\\;b', 'cmd', '/d', '/c', 'set NoDefaultCurrentDirectoryInExePath=1&& claude --resume far'])
})

test('/unfav <number> names the favorites whose sessions were deleted, as /favs does', async ($, on) => {
  setup(on, { favorites: { [ID]: fav('* here'), dead: fav('* dead one', OTHER + 'dead.jsonl') }, missing: ['dead.jsonl'] })
  expect((await command($, 'unfav', '7')).text).toBe('Removed from favorites, their sessions were deleted: dead one\n\nThere is no favorite number 7. Run /favs to see the list.')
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
  expect((await ui.find({ key: 'fav-b' }))?.props.hotkey).toBe('3')
  expect((await ui.find({ key: 'fav-c' }))?.props.hotkey).toBe('4')
  await ui.input({ key: 'search', text: 'nothing like it', kind: 'change' })
  expect(await ui.find({ type: 'Text', text: 'No favorite has "nothing like it" in its name, note or folder.' })).toBeDefined()
})

for (const text of ['bet', '2026']) {
  test(`Enter on "${text}" in the /favs pane search, which is no favorite's number, opens the first favorite it shows`, async ($, on) => {
    const t = setup(on, { favorites: { [ID]: fav('* here'), a: fav('* alpha', SAME + 'a.jsonl'), b: fav('* beta 2026', SAME + 'b.jsonl') } })
    const ui = await openPane($)
    await ui.input({ key: 'search', text, kind: 'submit' })
    await t.clock.advance(200)
    expect(t.loads).toEqual(['b'])
  })
}

test('in the Desktop app, remove in the /favs pane takes two presses, which also move the focus there, then drops the favorite from the list and the store', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), b: beta }, surfaces: ['desktop'] })
  const ui = await openPane($, DESKTOP)
  await focus($, 'unfav-b')
  await ui.press({ key: 'unfav-b' })
  expect(t.store.get('b')).toEqual(beta)
  expect((await ui.find({ key: 'unfav-b' }))?.text).toBe('press again to remove')
  await focus($, 'unfav-b')
  await ui.press({ key: 'unfav-b' })
  await t.clock.advance(200)
  expect(t.store.get('b')).toEqual({ removed: true })
  expect(await ui.find({ key: 'fav-b' })).toBeUndefined()
  expect(t.toasts).toEqual(['Removed beta from favorites.'])
})

for (const [what, act] of [
  ['typing in the search', ($: any, ui: any) => ui.input({ key: 'search', text: 'b', kind: 'change' })],
  ['moving the focus to another favorite', ($: any) => focus($, 'fav-a')],
  ['a wait of eleven seconds', ($: any, ui: any, clock: any) => clock.advance(11_000)],
] as const) {
  test(`a first ask to remove a favorite is dropped by ${what}, so the next one asks again`, async ($, on) => {
    const t = setup(on, { favorites: { [ID]: fav('* here'), a: fav('* alpha', SAME + 'a.jsonl'), b: beta }, surfaces: ['desktop'] })
    const ui = await openPane($, DESKTOP)
    await focus($, 'fav-b')
    await ui.press({ key: 'unfav-b' })
    await act($, ui, t.clock)
    expect((await ui.find({ key: 'unfav-b' }))?.text).toBe('remove')
    await ui.press({ key: 'unfav-b' })
    await t.clock.advance(200)
    expect(t.store.get('b')).toEqual(beta)
  })
}

test('removing this session in the /favs pane takes its prefix off at once, and an emptied list says so', async ($, on) => {
  const t = setup(on, { transcript: named('* here'), favorites: { [ID]: fav('* here') }, surfaces: ['desktop'] })
  await command($, 'favs', '')
  const ui = await ($ as any).ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'unfav-' + ID })
  await ui.press({ key: 'unfav-' + ID })
  await t.clock.advance(200)
  expect(t.store.get(ID)).toEqual({ removed: true })
  expect(t.renames).toEqual(['here'])
  expect(await ui.find({ type: 'Text', text: 'No favorites left in this list.' })).toBeDefined()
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
  expect(dateless((await terminal.find({ key: 'fav-b' }))?.text)).toBe('beta  · Delete again to remove')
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

test('the /unfav dialog shows the folder without control characters', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), far: { path: OTHER + 'far.jsonl', title: '* far', cwd: '/odd\u0007name' } } })
  await command($, 'unfav', '2')
  expect(t.questions).toEqual(['Remove "far" (/oddname) from favorites?'])
})

test('a store key that is not a session id is skipped, so it never reaches a command line', async ($, on) => {
  setup(on, { favorites: { [ID]: fav('* here'), 'x" & calc': fav('* odd', SAME + 'odd.jsonl') }, surfaces: [] })
  expect((await command($, 'favs', '')).text).not.toContain('odd')
})

// Messages are dated by their day of January 2020, so a row reads the same whatever the day and the time zone of the test run, and on2020 writes that day as the region of the computer running the test does; the files themselves were written just now.
const noon = (day: number) => new Date(2020, 0, day, 12)
const on2020 = (day: number) => dateText(noon(day).getTime())
const said = (type: 'user' | 'assistant', day: number, content: unknown = 'text', extra: object = {}) => ({ type, isSidechain: false, timestamp: noon(day).toISOString(), message: { role: type, content, ...(type === 'assistant' ? { model: 'claude-x' } : {}) }, ...extra })
const talked = (day: number, ...after: object[]) => jsonl([said('user', day), said('assistant', day), ...after])
const custom = (name: string) => ({ type: 'custom-title', customTitle: name, sessionId: ID })
const generated = (name: string) => ({ type: 'ai-title', aiTitle: name, sessionId: ID })
// Longer than the slice of a transcript that is read first.
const LONG = { type: 'attachment', text: 'x'.repeat(70_000) }
// One favorite of this project for each transcript, named after its file.
const favoritesOf = (transcripts: Record<string, string>) => Object.fromEntries(Object.keys(transcripts).map((file) => [file.replace('.jsonl', ''), fav('* ' + file.replace('.jsonl', ''), SAME + file)]))
// The favorites in the text list, each without its number.
const listed = async ($: any) => (await command($, 'favs', '')).text.split('\n').filter((l: string) => l.startsWith('- ')).map((l: string) => l.replace(/^- \d+: /, ''))
const noted = (f: Favorite) => ({ ...f, note: 'keep' })
const far = { path: OTHER + 'far.jsonl', title: '* far', cwd: '/elsewhere' }
const beta = fav('* beta', SAME + 'b.jsonl')
const DESKTOP = { ...PANE, surface: 'desktop' } as const
// Opens a conversation in this process and lets the mod catch up with it.
const load = async ($: any, t: any, e: object = { id: ID }) => {
  await $.session.load(e)
  await t.clock.advance(1000)
}

test('a date has its day, month, full year, hour and minute as the region of the computer orders them, with no seconds and no comma', () => {
  const at = new Date(2026, 10, 23, 9, 5, 47)
  expect(dateText(at.getTime()).match(/\d+/g)!.sort()).toEqual(['05', '09', '11', '2026', '23'])
  expect(dateText(at.getTime())).toStartWith(at.toLocaleDateString(undefined, { year: 'numeric', month: '2-digit', day: '2-digit' }) + ' ')
})

test('a favorite shows after its name when its last message was said, not when its file was last written', async ($, on) => {
  const transcripts = { 'a.jsonl': talked(5, custom('* a'), { type: 'mode', mode: 'normal' }, { type: 'cost-state', cost: 1 }) }
  setup(on, { favorites: { a: noted(fav('* a', SAME + 'a.jsonl')) }, transcripts, surfaces: [] })
  expect(await listed($)).toEqual([`a  · ${on2020(5)}  · keep`])
})

test('a note Claude Code adds, a compaction summary, a slash command, its output, an error in place of an answer and a system record are no last message', async ($, on) => {
  const transcripts = {
    'note.jsonl': talked(5, said('user', 9, 'note', { isMeta: true })),
    'summary.jsonl': talked(5, said('user', 9, 'summary', { isCompactSummary: true })),
    'command.jsonl': talked(5, said('user', 9, '<command-name>/favs</command-name>')),
    'output.jsonl': talked(5, said('user', 9, '<local-command-stdout>done</local-command-stdout>')),
    'error.jsonl': talked(5, said('assistant', 9, [], { message: { model: '<synthetic>', content: [] } })),
    'system.jsonl': talked(5, { type: 'system', subtype: 'turn_duration', timestamp: noon(9).toISOString() }),
  }
  setup(on, { favorites: favoritesOf(transcripts), transcripts, surfaces: [] })
  expect((await listed($)).sort()).toEqual([`command  · ${on2020(5)}`, `error  · ${on2020(5)}`, `note  · ${on2020(5)}`, `output  · ${on2020(5)}`, `summary  · ${on2020(5)}`, `system  · ${on2020(5)}`])
})

test('one read of the end of a transcript gives /favs both the name and the date', async ($, on) => {
  const transcript = jsonl([LONG]) + talked(5, custom('* New'))
  const t = setup(on, { favorites: { a: fav('* Old', SAME + 'a.jsonl') }, transcript, surfaces: [] })
  expect(await listed($)).toEqual([`New  · ${on2020(5)}`])
  expect(t.reads).toEqual([{ offset: transcript.length - EDGE, length: EDGE }])
})

test('the last message is found in the last 256 KiB when a longer record hides it from the last 64, and past that the file time is shown', async ($, on) => {
  const transcripts = {
    'behind.jsonl': talked(5, LONG),
    'itself.jsonl': talked(4, said('assistant', 6, 'я'.repeat(50_000))),
    'beyond.jsonl': talked(5, LONG, LONG, LONG, LONG),
  }
  const ageDays = { 'beyond.jsonl': (Date.now() - noon(3).getTime()) / DAY_MS }
  setup(on, { favorites: favoritesOf(transcripts), transcripts, ageDays, settings: { cleanupPeriodDays: 100_000 }, surfaces: [] })
  expect(await listed($)).toEqual([`itself  · ${on2020(6)}`, `behind  · ${on2020(5)}`, `beyond  · ${on2020(3)}`])
})

// Names run against the dates and the files were all written at one time, so only the order by last message passes.
const DATED = {
  favorites: { [ID]: fav('* m here'), a: fav('* a older', SAME + 'a.jsonl'), z: fav('* z newer', SAME + 'z.jsonl'), k: { path: OTHER + 'k.jsonl', title: '* k stale project', cwd: '/aaa' }, y: { path: OTHER + 'y.jsonl', title: '* y fresh project', cwd: '/zzz' }, b: { path: OTHER + 'b.jsonl', title: '* b fresh project', cwd: '/zzz' } },
  transcripts: { 'sid-1.jsonl': talked(1), 'a.jsonl': talked(15), 'z.jsonl': talked(22), 'k.jsonl': talked(16), 'y.jsonl': talked(23), 'b.jsonl': talked(12) },
}
const nameIn = (id: string) => (DATED.favorites as Record<string, Favorite>)[id]!.title.slice(2)

test('/favs lists this project first with this session leading, then projects by their newest message, each project newest first', async ($, on) => {
  setup(on, { ...DATED, surfaces: [] })
  expect((await listed($)).map((l: string) => l.replace(/  .*/, ''))).toEqual([ID, 'z', 'a', 'y', 'b', 'k'].map(nameIn))
})

test('favorites with no known date stay grouped by project and go by name', async ($, on) => {
  const at = (id: string, cwd: string) => ({ path: OTHER + id + '.jsonl', title: '* ' + id, cwd })
  setup(on, { favorites: { d: at('d', '/one'), c: at('c', '/two'), b: at('b', '/one'), a: at('a', '/two') }, denied: ['.jsonl'], surfaces: [] })
  expect(await listed($)).toEqual(['b', 'd', 'a', 'c'])
})

test('the number the pane shows is the one /favs <number> opens and /unfav <number> asks about', async ($, on) => {
  const t = setup(on, { ...DATED, answer: 'Keep' })
  const ui = await openPane($)
  for (const id of ['z', 'a', 'y', 'b', 'k']) {
    const n = (await ui.find({ key: 'fav-' + id }))?.props.hotkey
    expect((await command($, 'favs', n)).text).toContain(nameIn(id))
    await command($, 'unfav', n)
    expect(t.questions.pop()).toContain('"' + nameIn(id) + '"')
  }
})

// Without y, its project's newest message is older than the other project's, so the two projects change places.
for (const text of ['', 'fresh']) {
  test(`after a removal in the pane${text ? ' /favs <text> opened' : ''} its numbers are still those /favs <number> takes`, async ($, on) => {
    const t = setup(on, { ...DATED, surfaces: ['desktop'] })
    const ui = await openPane($, DESKTOP, text)
    await ui.press({ key: 'unfav-y' })
    await ui.press({ key: 'unfav-y' })
    await t.clock.advance(200)
    for (const [n, id] of [['4', 'k'], ['5', 'b']] as const) {
      if (nameIn(id).includes(text)) expect((await ui.find({ key: 'fav-' + id }))?.props.hotkey).toBe(n)
      expect((await command($, 'favs', n)).text).toContain(nameIn(id))
    }
  })
}

test('a pane /favs <text> opened, emptied by removals, does not claim that no favorites are left at all', async ($, on) => {
  const t = setup(on, { favorites: { a: fav('* alpha x', SAME + 'a.jsonl'), b: fav('* beta x', SAME + 'b.jsonl'), c: fav('* gamma', SAME + 'c.jsonl') }, surfaces: ['desktop'] })
  const ui = await openPane($, DESKTOP, 'x')
  for (const key of ['unfav-a', 'unfav-a', 'unfav-b', 'unfav-b']) await ui.press({ key })
  await t.clock.advance(200)
  expect(t.store.get('c')).toEqual(fav('* gamma', SAME + 'c.jsonl'))
  expect(await ui.find({ type: 'Text', text: 'No favorites left in this list.' })).toBeDefined()
})

// Claude Code spares the sessions Claude Desktop wrote to last, unless a setting gives them a limit too.
const FROM = (app: string) => said('assistant', 5, 'text', { entrypoint: app })
const APPS = { 'cli.jsonl': talked(4, FROM('cli')), 'desktop.jsonl': talked(4, FROM('claude-desktop')), 'left.jsonl': talked(4, FROM('claude-desktop'), FROM('cli')), 'moved.jsonl': talked(4, FROM('cli'), FROM('claude-desktop')), 'behind.jsonl': talked(4, FROM('claude-desktop'), LONG) }
const aged = (days: number) => ({ favorites: favoritesOf(APPS), transcripts: APPS, ageDays: Object.fromEntries(Object.keys(APPS).map((file) => [file, days])), surfaces: [] })
const marked = async ($: any) => Object.fromEntries((await listed($)).map((l: string) => [l.split(' ')[0], l.match(/\((.*)\)/)?.[1]]))

test('a session Claude Desktop wrote to last gets no cleanup mark, since Claude Code keeps it at any age', async ($, on) => {
  setup(on, aged(40.5))
  const mark = 'deleted at the next cleanup'
  expect(await marked($)).toEqual({ cli: mark, left: mark, desktop: undefined, moved: undefined, behind: undefined })
})

const LIMITS: Array<[string, number, object, string, string]> = [
  ['until desktopSessionCleanupPeriodDays where that is set', 85.5, { settings: { desktopSessionCleanupPeriodDays: 90 } }, 'deleted at the next cleanup', 'cleanup in 5 days'],
  ['until cleanupPeriodDays where that is the longer one', 26.5, { settings: { desktopSessionCleanupPeriodDays: 7 } }, 'cleanup in 4 days', 'cleanup in 4 days'],
  ['until a cleanupPeriodDays from managed settings', 10.5, { settings: { cleanupPeriodDays: 14, desktopSessionCleanupPeriodDays: 90 }, policy: { cleanupPeriodDays: 14 } }, 'cleanup in 4 days', 'cleanup in 4 days'],
  ['until cleanupPeriodDays under the HIPAA data rules', 26.5, { dataRules: ['hipaa'] }, 'cleanup in 4 days', 'cleanup in 4 days'],
]
for (const [when, days, rules, cli, desktop] of LIMITS) {
  test(`a session Claude Desktop wrote to last is kept ${when}, and marked before that`, async ($, on) => {
    setup(on, { ...aged(days), ...rules })
    expect(await marked($)).toMatchObject({ cli, desktop })
  })
}

test('a favorite is marked from 7 days before the cleanup, 30 days unless set, and as next to go once its time is up', async ($, on) => {
  const favorites = { a: fav('* a', SAME + 'a.jsonl'), b: beta, c: fav('* c', SAME + 'c.jsonl'), d: fav('* d', SAME + 'd.jsonl') }
  setup(on, { favorites, surfaces: [], ageDays: { 'a.jsonl': 30.5, 'b.jsonl': 23.5, 'c.jsonl': 22.5, 'd.jsonl': 29.5 } })
  expect(await marked($)).toEqual({ a: 'deleted at the next cleanup', beta: 'cleanup in 7 days', c: undefined, d: 'cleanup in 1 day' })
})

test('a cleanupPeriodDays of 0, which Claude Code refuses, counts as unset', async ($, on) => {
  setup(on, { favorites: { b: beta }, surfaces: [], settings: { cleanupPeriodDays: 0 } })
  expect(await marked($)).toEqual({ beta: undefined })
})

test('/clear in a favorite, whose name Claude Code carries to the new session, takes the prefix off there and makes no second favorite', async ($, on) => {
  const old = noted(fav('* My chat', SAME + 'old.jsonl'))
  const t = setup(on, { transcript: named('* My chat'), favorites: { old } })
  await load($, t, { messages: [] })
  expect([...t.store]).toEqual([['old', old]])
  expect(t.renames).toEqual(['My chat'])
})

test('a conversation loaded with messages is not taken for a cleared one, so its prefix makes it a favorite', async ($, on) => {
  const t = setup(on, { transcript: named('* My chat') })
  await load($, t, { messages: [{ role: 'user', content: 'hi' }] })
  expect(t.store.get(ID)).toEqual({ path: t.path, cwd: CWD, title: '* My chat' })
  expect(t.renames).toEqual([])
})

test('/favs keeps a favorite made in another session whose transcript is not written yet', async ($, on) => {
  const fresh = { ...fav('', SAME + 'fresh.jsonl'), note: 'plan' }
  const t = setup(on, { favorites: { fresh }, missing: ['fresh.jsonl'], surfaces: [] })
  expect(await listed($)).toEqual(['fresh  · plan'])
  expect(t.store.get('fresh')).toEqual(fresh)
})

for (const [where, folder] of [['this project', SAME], ['another project', OTHER]]) {
  test(`a favorite of ${where} with no transcript on disk is not opened, and this session stays`, async ($, on) => {
    const t = setup(on, { favorites: { fresh: fav('', folder + 'fresh.jsonl') }, missing: ['fresh.jsonl'] })
    expect((await command($, 'favs', '1')).text).toContain('fresh has nothing saved on disk')
    const ui = await openPane($)
    await ui.press({ key: 'fav-fresh' })
    await t.clock.advance(200)
    expect(t.toasts).toEqual([expect.stringContaining('has nothing saved on disk')])
    expect({ loads: t.loads, runs: t.runs, commands: t.commands }).toEqual({ loads: [], runs: [], commands: [] })
  })
}

const OLD = '/old/.claude/projects/p/x.jsonl'
for (const [what, missing] of [['moved', [OLD]], ['copied, with the old one still there', []]]) {
  test(`after Claude Code's folder was ${what}, a favorite is read from the folder in use`, async ($, on) => {
    const t = setup(on, { favorites: { x: fav('* x', OLD) }, missing: missing as string[] })
    expect((await command($, 'favs', '1')).text).toBe('Opening x.')
    await t.clock.advance(200)
    expect(t.loads).toEqual(['x'])
    expect(t.store.get('x')).toEqual(fav('* x'))
  })
}

test('a favorite that is only at its stored path, outside the projects folder in use, stays in the list', async ($, on) => {
  const x = fav('* x', '/old/.claude/projects/p/x.jsonl')
  const t = setup(on, { favorites: { x }, missing: [SAME + 'x.jsonl'], surfaces: [] })
  expect((await listed($)).map(dateless)).toEqual(['x'])
  expect(t.store.get('x')).toEqual(x)
})

test('this session is listed at its current path when the stored one is gone', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here', '/x/projects/gone/sid-9.jsonl') }, missing: ['sid-9.jsonl'], surfaces: [] })
  expect((await command($, 'favs', '')).text).toContain('(this project)')
  expect(t.store.get(ID)).toEqual(fav('* here', t.path))
})

test('a refusal that only mentions ENOENT does not count as a deleted session', async ($, on) => {
  const t = setup(on, { favorites: { b: beta }, surfaces: [], over: { 'fs.stat': () => () => ({ deny: 'ENOENT is masked by policy' }) } })
  await command($, 'favs', '')
  expect(t.store.get('b')).toEqual(beta)
})

test('a second press while a favorite is still opening opens no second window', async ($, on) => {
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  const over = { 'process.run': (stub: any) => async ($: any, e: any) => (await held, stub($, e)) }
  const t = setup(on, { favorites: { far }, over })
  const ui = await openPane($)
  const presses = [ui.press({ key: 'fav-far' }), ui.press({ key: 'fav-far' })]
  await t.clock.settle()
  release()
  await Promise.all(presses)
  await t.clock.advance(200)
  expect(t.runs).toHaveLength(1)
  expect(t.commands).toEqual(['exit'])
  await ui.press({ key: 'fav-far' })
  expect(t.runs).toHaveLength(2)
})

test('a rename that waits does not land on a session that took the place of the one it was for', async ($, on) => {
  let id = ID
  const t = setup(on, { transcript: named('My chat'), over: { 'session.id': () => () => ({ value: id }) } })
  await command($, 'fav', '')
  id = 'sid-2'
  await t.clock.advance(200)
  expect(t.renames).toEqual([])
})

// What another session does to the store while this one works: change runs once, just before the first event of that name is answered.
const meanwhile = (event: string, change: () => void) => {
  let isDone = false
  const once = () => {
    if (!isDone) change()
    isDone = true
  }
  return { [event]: (stub: any) => ($: any, e: any) => (once(), stub($, e)) }
}
const noteElsewhere = (t: { store: Map<string, unknown> }, id: string) => t.store.set(id, noted(t.store.get(id) as Favorite))

test('a favorite removed in another session while /favs reads its new name stays removed', async ($, on) => {
  const t: ReturnType<typeof setup> = setup(on, { transcript: named('* new'), favorites: { b: beta }, surfaces: [], over: meanwhile('fs.read', () => t.store.set('b', { removed: true })) })
  await command($, 'favs', '')
  expect(t.store.get('b')).toEqual({ removed: true })
})

test('a note saved in another session just before /favs stores a new name is kept beside that name', async ($, on) => {
  const t: ReturnType<typeof setup> = setup(on, { transcript: named('* new'), favorites: { b: beta }, surfaces: [], over: meanwhile('store.set', () => noteElsewhere(t, 'b')) })
  await command($, 'favs', '')
  expect(t.store.get('b')).toEqual(noted(fav('* new', SAME + 'b.jsonl')))
})

test('a path another session stores while /favs reads a new name is not written back to the old one', async ($, on) => {
  const moved = noted(fav('* beta', OTHER + 'b2.jsonl'))
  const t: ReturnType<typeof setup> = setup(on, { transcript: named('* new'), favorites: { b: beta }, surfaces: [], over: meanwhile('fs.read', () => t.store.set('b', moved)) })
  await command($, 'favs', '')
  expect(t.store.get('b')).toEqual({ ...moved, title: '* new' })
})

for (const [when, event, change] of [['the prefix comes off after /clear', { messages: [] }, 'fs.read'], ['a starred session is adopted', { id: ID }, 'session.root']] as const) {
  test(`a /fav typed while ${when} keeps the favorite and its note`, async ($, on) => {
    const typed = noted(fav('* My chat', SAME + 'sid-1.jsonl'))
    const t: ReturnType<typeof setup> = setup(on, { transcript: named('* My chat'), over: meanwhile(change, () => t.store.set(ID, typed)) })
    await load($, t, event)
    expect(t.store.get(ID)).toEqual(typed)
    expect(t.renames).toEqual([])
  })
}

for (const event of ['fs.stat', 'store.delete']) {
  test(`a favorite another session moves while /favs looks for its transcript is not dropped (${event})`, async ($, on) => {
    const moved = fav('* beta', OTHER + 'b2.jsonl')
    const t: ReturnType<typeof setup> = setup(on, { favorites: { a: fav('* a', SAME + 'a.jsonl'), b: beta }, missing: ['b.jsonl'], surfaces: [], over: meanwhile(event, () => t.store.set('b', moved)) })
    expect((await command($, 'favs', '')).text).not.toContain('Removed from favorites')
    expect(t.store.get('b')).toEqual(moved)
  })
}

test('a note saved in another session while this one opens a favorite is kept', async ($, on) => {
  const t: ReturnType<typeof setup> = setup(on, { transcript: named('* new'), favorites: { [ID]: fav('* old') }, over: meanwhile('fs.read', () => noteElsewhere(t, ID)) })
  await load($, t)
  expect(t.store.get(ID)).toEqual(noted(fav('* new', t.path)))
})

test('a note saved in another session while /cd moves a favorite is kept', async ($, on) => {
  const t: ReturnType<typeof setup> = setup(on, { favorites: { [ID]: { ...fav('* chat', OTHER + 'sid-1.jsonl'), cwd: '/before' } }, over: meanwhile('session.root', () => noteElsewhere(t, ID)) })
  await command($, 'cd', '../project')
  await t.clock.advance(200)
  expect(t.store.get(ID)).toEqual(noted(fav('* chat', t.path)))
})

test('a note saved in another session while /rename runs is kept', async ($, on) => {
  const t: ReturnType<typeof setup> = setup(on, { favorites: { [ID]: fav('* old') }, over: meanwhile('command.run', () => noteElsewhere(t, ID)) })
  await command($, 'rename', 'new')
  expect(t.store.get(ID)).toEqual(noted(fav('* new')))
})

test('a favorite marked before its session had a name gets the prefix once Claude Code names it', async ($, on) => {
  const transcripts = { 'sid-1.jsonl': jsonl([{ type: 'user', message: { content: 'hi' } }]) }
  const t = setup(on, { transcripts })
  on('turn.complete', () => ({ text: '' }))
  await command($, 'fav', 'plan')
  transcripts['sid-1.jsonl'] += jsonl([generated('Fix cart')])
  await $.turn.complete({ turnId: 't1', reason: 'answer', answer: '', durationMs: 0, isAborted: false })
  await t.clock.advance(1000)
  expect(t.renames).toEqual(['* Fix cart'])
  expect(t.store.get(ID)).toEqual({ path: t.path, cwd: CWD, title: '* Fix cart', note: 'plan' })
})

test('/fav <note> keeps the stored name when the transcript cannot be read', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* My chat') }, readDenied: ['sid-1.jsonl'] })
  expect((await command($, 'fav', 'keep')).text).toBe('Added to favorites. Note: keep')
  expect(t.store.get(ID)).toEqual(noted(fav('* My chat', t.path)))
})

test('opening a favorite whose name cannot be read keeps the stored name', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* My chat') }, readDenied: ['sid-1.jsonl'] })
  await load($, t)
  expect(t.store.get(ID)).toEqual(fav('* My chat', t.path))
})

test('opening a removed session whose name cannot be read keeps the marker, so its prefix can still come off later', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: { removed: true } as any }, readDenied: ['sid-1.jsonl'] })
  await load($, t)
  expect(t.store.get(ID)).toEqual({ removed: true })
})

test('a session kept on no disk cannot become a favorite, and changes nothing in one stored under its id', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* chat') }, over: { 'session.info': () => () => ({ value: { transcriptPath: '', platform: 'linux' } }) } })
  expect((await command($, 'fav', 'note')).text).toContain('not saved to disk')
  expect(t.store.get(ID)).toEqual(fav('* chat'))
  await command($, 'cd', '../project')
  await t.clock.advance(200)
  expect(t.store.get(ID)).toEqual(fav('* chat'))
  await load($, t)
  expect(t.store.get(ID)).toEqual(fav('* chat'))
})

test('a rename another plugin runs keeps the prefix on a favorite', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* old') } })
  await ($ as any).command.run({ command: 'rename', args: 'auto name', origin: { kind: 'plugin', name: 'other' } })
  expect(t.renames).toEqual(['* auto name'])
  expect(t.store.get(ID)).toEqual(fav('* auto name'))
})

test('an empty /rename on a session that is not a favorite goes on to Claude Code, which generates a name', async ($, on) => {
  const t = setup(on, {})
  await command($, 'rename', '')
  expect(t.renames).toEqual([''])
})

test('a note of two lines shows on one, with a space between them', async ($, on) => {
  setup(on, { favorites: { b: { ...beta, note: 'first\r\nsecond' } }, surfaces: [] })
  expect((await listed($)).map(dateless)).toEqual(['beta  · first second'])
})

test('a swap that is refused is told, with the command that opens the favorite from a shell', async ($, on) => {
  const t = setup(on, { favorites: { b: beta } })
  await command($, 'favs', '1')
  await t.clock.advance(200)
  expect(t.loads).toEqual(['b'])
  expect(t.logs).toEqual(["could not open it here (Error: test). In a shell, run: cd '/work/project' && claude --resume b"])
})

test('a space after the text in the /favs pane search still finds the favorite, as /favs <text> does', async ($, on) => {
  setup(on, { favorites: { b: beta } })
  const ui = await openPane($)
  await ui.input({ key: 'search', text: 'beta ', kind: 'change' })
  expect(await ui.find({ key: 'fav-b' })).toBeDefined()
})

test('in a pane /favs <text> narrowed, a number and Enter opens the favorite with that number even when it is not shown', async ($, on) => {
  const transcripts = { 'one.jsonl': talked(9), 'two.jsonl': talked(8), 'three2.jsonl': talked(7), 'three.jsonl': talked(6) }
  const t = setup(on, { favorites: favoritesOf(transcripts), transcripts })
  const ui = await openPane($, PANE, 'three')
  await ui.input({ key: 'search', text: '2', kind: 'submit' })
  await t.clock.advance(200)
  expect(t.loads).toEqual(['two'])
})

test('Enter in the /favs pane search never picks this session: its number opens nothing, and an empty search opens the next favorite', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* 1 here'), b: fav('* beta 1', SAME + 'b.jsonl') } })
  const ui = await openPane($)
  await ui.input({ key: 'search', text: '1', kind: 'submit' })
  await t.clock.advance(200)
  expect(t.panes).toEqual(['open session-favorites'])
  await ui.input({ key: 'search', text: '', kind: 'submit' })
  await t.clock.advance(200)
  expect(t.loads).toEqual(['b'])
})

test('a removal asked again after a pause waits its full ten seconds, whichever favorite was asked about before', async ($, on) => {
  const t = setup(on, { favorites: { a: fav('* a', SAME + 'a.jsonl'), b: beta }, surfaces: ['desktop'] })
  const ui = await openPane($, DESKTOP)
  for (const before of ['b', 'a']) {
    await ui.press({ key: 'unfav-' + before })
    await focus($, 'search')
    await t.clock.advance(9000)
    await ui.press({ key: 'unfav-b' })
    await t.clock.advance(1500)
    expect((await ui.find({ key: 'unfav-b' }))?.text).toBe('press again to remove')
    await focus($, 'search')
    await t.clock.advance(20_000)
  }
})

test('a new /favs forgets the search and the removal asked in the last one', async ($, on) => {
  const t = setup(on, { favorites: { a: fav('* alpha', SAME + 'a.jsonl'), b: beta }, surfaces: ['desktop'] })
  const ui = await openPane($, DESKTOP)
  await ui.input({ key: 'search', text: 'beta', kind: 'change' })
  await ui.press({ key: 'unfav-b' })
  await command($, 'favs', '')
  await t.clock.settle()
  expect(await ui.find({ key: 'fav-a' })).toBeDefined()
  await ui.press({ key: 'unfav-b' })
  await t.clock.advance(200)
  expect(t.store.get('b')).toEqual(beta)
})

test('a removal the store refuses leaves the favorite in the pane and is told', async ($, on) => {
  const t = setup(on, { favorites: { b: beta }, surfaces: ['desktop'], over: { 'store.set': () => () => ({ deny: 'locked' }) } })
  const ui = await openPane($, DESKTOP)
  await ui.press({ key: 'unfav-b' })
  await ui.press({ key: 'unfav-b' })
  await t.clock.advance(200)
  expect(await ui.find({ key: 'fav-b' })).toBeDefined()
  expect(t.logs.join()).toContain('could not remove beta')
})

test('/unfav on a starred session the store does not list leaves the marker, so the next open does not adopt it', async ($, on) => {
  const t = setup(on, { transcript: named('* chat') })
  await command($, 'unfav', '')
  expect(t.store.get(ID)).toEqual({ removed: true })
})

test('/fav on a session that has the prefix already renames nothing', async ($, on) => {
  const t = setup(on, { transcript: named('* chat'), favorites: { [ID]: fav('* chat') } })
  await command($, 'fav', '')
  await t.clock.advance(200)
  expect(t.renames).toEqual([])
})

test('the last custom title is the name, even far from the end behind a generated one, and a line cut off mid-write is passed over', async ($, on) => {
  const transcripts = { 'a.jsonl': jsonl([custom('First'), custom('Second')]), 'b.jsonl': jsonl([custom('Typed'), LONG, generated('Generated')]), 'c.jsonl': jsonl([custom('Whole')]) + '{"type":"custom-title","custo' }
  setup(on, { favorites: favoritesOf(transcripts), transcripts, surfaces: [] })
  expect((await listed($)).map(dateless)).toEqual(['Second', 'Typed', 'Whole'])
})

test('custom-title.json wins over a generated title near the end of the transcript and loses to a custom one', async ($, on) => {
  const transcripts = { 'a.jsonl': jsonl([custom('Newer')]), 'b.jsonl': jsonl([generated('Generated')]) }
  setup(on, { favorites: favoritesOf(transcripts), transcripts, saved: 'Saved', surfaces: [] })
  expect((await listed($)).map(dateless)).toEqual(['Newer', 'Saved'])
})

test('with close_current off a Windows Terminal tab leaves this session open too', { options: { close_current: false } }, async ($, on) => {
  const t = setup(on, { favorites: { far }, platform: 'windows', inWindowsTerminal: true })
  expect((await command($, 'favs', '1')).text).toBe('Opened far in a new Windows Terminal tab.')
  await t.clock.advance(100)
  expect(t.commands).toEqual([])
})

test('launchers that cannot start at all fall through to the copied command', async ($, on) => {
  const t = setup(on, { favorites: { far }, platform: 'windows', inWindowsTerminal: true, over: { 'process.run': () => () => ({ deny: 'ENOENT' }) } })
  await command($, 'favs', '1')
  expect(t.copies).toEqual(["Set-Location -LiteralPath '/elsewhere'; claude --resume far"])
})

test('a store that takes no write still lets /favs list the favorites', async ($, on) => {
  const deny = () => () => ({ deny: 'lock timed out' })
  const t = setup(on, { transcript: named('* new'), favorites: { b: beta, gone: fav('* old', SAME + 'gone.jsonl') }, missing: ['gone.jsonl'], surfaces: [], over: { 'store.set': deny, 'store.delete': deny } })
  expect((await listed($)).map(dateless)).toEqual(['new'])
  expect(t.store.has('gone')).toBe(true)
  expect(t.logs).toEqual([expect.stringContaining('lock timed out')])
})

test('a name record that starts exactly where the slice of the transcript does is read', async ($, on) => {
  const record = jsonl([custom('New')])
  const filler = (text: string) => jsonl([{ type: 'x', text }])
  const transcript = jsonl([custom('Old'), LONG]) + record + filler('x'.repeat(EDGE - record.length - filler('').length))
  expect(transcript.slice(-EDGE).startsWith(record)).toBe(true)
  setup(on, { favorites: { b: beta }, transcript, surfaces: [] })
  expect((await listed($)).map(dateless)).toEqual(['New'])
})

test('a favorite asked once for removal stays asked while the focus is on it', async ($, on) => {
  setup(on, { favorites: { b: beta } })
  await command($, 'favs', '')
  const ui = await ($ as any).ui.mount(DESKTOP)
  await ui.press({ key: 'unfav-b' })
  await focus($, 'fav-b')
  expect((await ui.find({ key: 'unfav-b' }))?.text).toBe('press again to remove')
})
