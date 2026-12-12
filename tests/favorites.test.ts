import { expect, mock, test } from 'claude-code/testing'

const ID = 'sid-1'
const CWD = '/work/project'

type Favorite = { path: string; title: string; cwd: string }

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

// The kit types a command run with the origin and presentation the engine stamps, which a test has no use for.
const command = ($: any, name: string, args: string) => $.command.run({ command: name, args })

// Stubs every Claude Code answer the mod needs and records what the mod did.
const DAY_MS = 24 * 60 * 60 * 1000

// ageDays gives a file's age by its file name; cleanupDays is what cleanupPeriodDays reads as (unset when undefined).
// linkFails makes every link the mod opens fail, as with no handler registered; platform is what session.info reports.
function setup(on: any, opts: { transcript?: string; favorites?: Record<string, Favorite>; missing?: string[]; surfaces?: string[]; saved?: string; ageDays?: Record<string, number>; cleanupDays?: number; linkFails?: boolean; platform?: string; inWindowsTerminal?: boolean; tabFails?: boolean }) {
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
  on('session.cwd', () => ({ value: CWD }))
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
  on('fs.stat', ($: any, e: any) => (opts.missing?.some((m) => e.path.endsWith(m)) ? { deny: 'ENOENT' } : { value: { kind: 'file', size: bytes.length, mtimeMs: Date.now() - ageOf(e.path) * DAY_MS, isLink: false } }))
  // settings.read answers with the merged settings object, and the API picks the key out of it.
  on('settings.read', () => ({ value: opts.cleanupDays === undefined ? {} : { cleanupPeriodDays: opts.cleanupDays } }))
  // Every transcript has the same bytes; custom-title.json exists only when opts.saved names it.
  const reads: Array<{ offset: number; length: number }> = []
  on('fs.read', ($: any, e: any) => {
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
  on('env.get', ($: any, e: any) => ({ value: e.name === 'WT_SESSION' && opts.inWindowsTerminal ? 'b6f3' : undefined }))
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
    copies.push(e.text)
    return { value: { isCopied: true } }
  })
  const panes: string[] = []
  const toasts: string[] = []
  on('ui.open', ($: any, e: any) => {
    panes.push('open ' + e.id)
    return { value: { isPlaced: true } }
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
  return { path, store, renames, commands, loads, copies, panes, toasts, logs, reads, runs, clock }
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
  expect(t.store.has(ID)).toBe(false)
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
  expect(answer.text).toBe(['Favorite sessions:', '', 'project  (this project)  ·  /work/project', '', '1. c', '2. here  (this session)', '', 'elsewhere  ·  /elsewhere', '', '3. far', '', 'Get the command that opens one in a terminal with /favs <number>, or filter the list with /favs <text>.'].join('\n'))
  expect(t.loads).toEqual([])
})

test('/fav <note> saves a note that /favs shows, and a later /fav with no text keeps it', async ($, on) => {
  const t = setup(on, { transcript: named('Billing fixes'), surfaces: [] })
  expect((await command($, 'fav', 'release checklist')).text).toBe('Added to favorites. Note: release checklist')
  expect(t.store.get(ID)).toEqual({ path: t.path, cwd: CWD, title: '* Billing fixes', note: 'release checklist' })
  await command($, 'fav', '')
  expect(t.store.get(ID)).toEqual({ path: t.path, cwd: CWD, title: '* Billing fixes', note: 'release checklist' })
  expect((await command($, 'favs', '')).text).toContain('1. Billing fixes  · release checklist  (this session)')
})

test('/favs <text> filters by name, note or folder and keeps the full-list numbers', async ($, on) => {
  const favorites = { [ID]: fav('* here'), a: { ...fav('* alpha', SAME + 'a.jsonl'), note: 'deploy notes' }, b: fav('* beta', SAME + 'b.jsonl'), c: { path: OTHER + 'c.jsonl', title: '* gamma', cwd: '/deploy/tools' } }
  setup(on, { favorites, surfaces: [] })
  const answer = await command($, 'favs', 'DEPLOY')
  expect(answer.text).toContain('1. alpha  · deploy notes')
  expect(answer.text).toContain('tools  ·  /deploy/tools\n\n4. gamma')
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
  expect(answer.text).toContain('1. fine\n')
  expect(answer.text).toContain('3. soon  (cleanup in 4 days)')
  expect(answer.text).toContain('send a message in it to keep it longer')
  expect(t.store.has('soon')).toBe(true)
})

test('with cleanupPeriodDays unset /favs counts 30 days, and a list with nothing close gives no warning', async ($, on) => {
  setup(on, { favorites: { [ID]: fav('* here'), old: fav('* old', SAME + 'old.jsonl') }, surfaces: [], ageDays: { 'old.jsonl': 29.5 } })
  const answer = await command($, 'favs', '')
  expect(answer.text).toContain('1. here  (this session)')
  expect(answer.text).toContain('2. old  (cleanup in 1 day)')
})

test('/unfav <number> removes another favorite without opening or renaming it', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), other: fav('* there', SAME + 'o.jsonl') } })
  const answer = await command($, 'unfav', '2')
  expect(answer.text).toContain('Removed there from favorites')
  expect(t.store.has('other')).toBe(false)
  expect(t.store.has(ID)).toBe(true)
  await t.clock.advance(200)
  expect(t.renames).toEqual([])
  expect((await command($, 'unfav', '9')).text).toContain('There is no favorite number 9')
})

test('/unfav with the number of this session removes it and drops its prefix', async ($, on) => {
  const t = setup(on, { transcript: named('* here'), favorites: { [ID]: fav('* here') } })
  await command($, 'unfav', '1')
  expect(t.store.has(ID)).toBe(false)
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
  expect(answer.text).toContain('1. New name')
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
  expect(await ui.find({ type: 'Text', text: '1: here  (this session)' })).toBeDefined()
  expect(await ui.find({ key: 'fav-' + ID })).toBeUndefined()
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
  expect(await ui.find({ type: 'Text', text: /^\d: here {2}· test note {2}\(this session\)$/ })).toBeDefined()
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
  expect(t.runs).toEqual([{ argv: ['wt.exe', '-w', '0', 'new-tab', '-d', 'D:\\other project', 'claude', '--resume', 'far'], url: '' }])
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
  expect(t.runs[0]!.argv).toEqual(['wt.exe', '-w', '0', 'new-tab', 'claude', '--resume', 'far'])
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
  expect(t.copies).toEqual(['cd "/elsewhere" && claude --resume far'])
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
  expect(t.copies).toEqual(['cd "/elsewhere" && claude --resume far'])
  expect(answer.text).toBe('far is in another project, so it opens from a shell. Copied to the clipboard: cd "/elsewhere" && claude --resume far')
  await t.clock.advance(200)
  expect(t.loads).toEqual([])
})

test('in the Desktop app /favs puts the list in the conversation and opens no pane, because only the app can switch sessions there', async ($, on) => {
  const t = setup(on, { favorites: { [ID]: fav('* here'), local: { path: SAME + 'near.jsonl', title: '* near', cwd: 'D:\\work' } }, surfaces: ['desktop'] })
  const answer = await command($, 'favs', '')
  expect(answer.text).toBe(['Favorite sessions:', '', 'project  (this project)  ·  /work/project', '', '1. here  (this session)', '', 'work  (this project)  ·  D:\\work', '', '2. near', '', 'Open one with /favs <number>, or filter the list with /favs <text>.'].join('\n'))
  expect(t.panes).toEqual([])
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
  expect(t.copies).toEqual(['cd "/work/project" && claude --resume other'])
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
