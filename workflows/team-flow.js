export const meta = {
  name: 'team-flow',
  description: 'Runs an agentic-team book until it needs the user or is idle',
  phases: [{ title: 'Team' }],
  whenToUse: 'Only when the agentic-team-flow skill launches it with the args that skill builds. A request to start or resume a team flow loads that skill first, never this.',
}

const MAX_RUNNING = 5
const MAX_GIT_MANAGER = 1
const MAX_AGENTS = 200
const MAX_CALLS_PER_ID = 2
const STALL_MS = 660_000
const REASON_MAX_CHARS = 200

const PHASE = 'Team'
const AGENT_NAMESPACE = 'agentic-team:'
const GIT_MANAGER = 'git-manager'
const USER = 'user'
const IDLE = 'idle'
const CHECK_OK = 'ok'
const EMPTY_NEXT = '(no lines)'
const ARG_KEYS = ['book', 'root', 'branch', 'skill', 'next']

const MARK = /^mark (\d+):([0-9a-f]{16})$/
const STAGE = /^stage (research|(?:design|build|audit)-[1-9]\d*)$/
const LINE = /^(WO|Q)-(\d+) → ([a-z-]+) · (.+?)(?: · model (sonnet|opus|fable))?(?: · effort (low|medium|high|xhigh|max))?(?: · resume: (.+))?$/
const RESUME = /^Q-\d+ answered by DEC-\d+(, Q-\d+ answered by DEC-\d+)*$/
const REPLY = /^(WO-\d+ done → (WO-\d+(, WO-\d+)*|none)|WO-\d+ QUESTION Q-\d+(, Q-\d+)*|Q-\d+ (answered DEC|escalated Q)-\d+)$/
const REPLY_ID = /^(?:WO|Q)-\d+/
const PLACEHOLDER = /\{[^{}\n]+\}/g

const RESULT = {
  type: 'object',
  properties: {
    reply: { type: 'string', description: 'Your final reply: one line per WO or Q id you were given, nothing else.' },
    check: { type: 'string', description: 'Everything the book.ts check command printed when you ran it at finish.' },
    next: {
      type: 'string',
      description:
        'Every line that book.ts next --mark printed when you ran it after the check, starting with its mark line. The printed output, never the command itself.',
    },
  },
  required: ['reply', 'check', 'next'],
}

const DISPATCH = `Role {role}. Read {skill}/references/protocol.md first, then roles.md §{role}.
{ids} in {book}{ · resume: …}. Project {root} · branch {branch} · mark {N:HEX}.
Final reply: exactly one line \`WO-n done → WO-m\` (or \`WO-n QUESTION Q-m\`). Nothing else.`
const CONSULT_REPLY = 'Final reply: exactly one line `Q-n answered DEC-m` or `Q-n escalated Q-k`. Nothing else.'
const RUN_RULES = "First run `node {skill}/scripts/book.ts check {book} --since {N:HEX}`; not ok → change nothing and return. At finish run that check again, then `node {skill}/scripts/book.ts next {book} --mark`. Return reply = your final reply (one line per id); check = what the check printed at finish; next = every line the next command printed, starting with its `mark N:HEX` line: its output, never the command itself."

const nonEmptyLines = text => String(text).split('\n').map(line => line.trim()).filter(Boolean)
const isQuestion = item => item.id.startsWith('Q-')
const lineKey = item => `${item.id} ${item.resume ?? ''}`
const idsOf = batch => batch.items.map(item => item.id)
const callsOf = (calls, id) => calls[id] ?? 0
const clipped = text => String(text).slice(0, REASON_MAX_CHARS)
const failure = error => ({ failed: clipped(error) })

function parseLine(line) {
  const match = LINE.exec(line)
  if (match === null) return null
  const [, kind, number, role, , model, effort, resume] = match
  if (resume !== undefined && !RESUME.test(resume)) return null
  return {
    id: `${kind}-${number}`,
    role,
    model: model ?? null,
    effort: effort ?? null,
    resume: resume ?? null,
  }
}

function parseNext(text) {
  const lines = nonEmptyLines(text)
  const mark = MARK.exec(lines[0] ?? '')
  const [stageLine = EMPTY_NEXT, ...body] = mark === null ? lines : lines.slice(1)
  const stage = STAGE.exec(stageLine)
  const idle = body.length === 1 && body[0] === IDLE
  const parsed = idle ? [] : body.map(line => ({ line, item: parseLine(line) }))
  return {
    entries: mark === null ? null : Number(mark[1]),
    mark: mark === null ? null : `${mark[1]}:${mark[2]}`,
    stage: stage === null ? null : stage[1],
    idle,
    items: parsed.filter(row => row.item !== null).map(row => row.item),
    bad: [
      ...(stage === null ? [stageLine] : []),
      ...(body.length === 0 ? [EMPTY_NEXT] : parsed.filter(row => row.item === null).map(row => row.line)),
    ],
  }
}

function gitManagerBatch(open) {
  const work = open.filter(item => item.role === GIT_MANAGER)
  const [first] = work
  if (first === undefined) return null
  const items = isQuestion(first) ? [first] : work.filter(item => !isQuestion(item))
  return { role: GIT_MANAGER, items }
}

function pick(items, running, finished, calls) {
  const busy = new Set(running.flatMap(idsOf))
  const open = items.filter(
    item =>
      item.role !== USER &&
      !busy.has(item.id) &&
      !finished.has(lineKey(item)) &&
      callsOf(calls, item.id) < MAX_CALLS_PER_ID,
  )
  const gitManagerRunning = running.filter(batch => batch.role === GIT_MANAGER).length
  const gitManager = gitManagerRunning < MAX_GIT_MANAGER ? gitManagerBatch(open) : null
  const batches = open.flatMap(item => {
    if (item.role !== GIT_MANAGER) return [{ role: item.role, items: [item] }]
    return gitManager !== null && gitManager.items[0] === item ? [gitManager] : []
  })
  return batches.slice(0, Math.max(0, MAX_RUNNING - running.length))
}

function judge(batch, result, calls) {
  if (result === null || result === undefined) return { stop: 'no result (stopped or API error)' }
  if (typeof result.failed === 'string') return { stop: result.failed }
  const [checked = ''] = nonEmptyLines(result.check)
  if (checked !== CHECK_OK) return { stop: `book check: ${clipped(checked)}` }
  const replies = nonEmptyLines(result.reply)
  const repliedIds = replies.filter(line => REPLY.test(line)).map(line => REPLY_ID.exec(line)[0])
  const ids = idsOf(batch)
  const oneReplyEach =
    replies.length === ids.length &&
    ids.every(id => repliedIds.filter(replied => replied === id).length === 1)
  if (!oneReplyEach) return { stop: 'unparsed reply' }
  const own = parseNext(result.next)
  if (own.bad.length > 0) return { stop: `unparsed next: ${clipped(own.bad[0])}` }
  const stillOpen = ids.filter(id => own.items.some(item => item.id === id))
  if (stillOpen.length === 0) return { ok: true }
  if (stillOpen.some(id => callsOf(calls, id) >= MAX_CALLS_PER_ID)) return { stop: 'returned without DONE' }
  return { retry: stillOpen }
}

function promptFor(batch, run, unfinished) {
  const [roleLine, targetLine, replyLine] = DISPATCH.split('\n')
  const consult = isQuestion(batch.items[0])
  const resume = batch.items.map(item => item.resume).filter(Boolean).join(', ')
  const reminders = idsOf(batch)
    .filter(id => unfinished.has(id))
    .map(id => `Finish ${id}: DONE or Q`)
  const values = {
    '{role}': batch.role,
    '{skill}': run.skill,
    '{ids}': idsOf(batch).map(id => (consult ? `Answer ${id}` : id)).join(', '),
    '{book}': run.book,
    '{ · resume: …}': resume === '' ? '' : ` · resume: ${resume}`,
    '{root}': run.root,
    '{branch}': run.branch,
    '{N:HEX}': run.mark,
  }
  return [roleLine, targetLine, consult ? CONSULT_REPLY : replyLine, RUN_RULES, ...reminders]
    .join('\n')
    .replace(PLACEHOLDER, key => values[key] ?? key)
}

function optionsFor(batch) {
  const model = batch.items.map(item => item.model).find(Boolean)
  const effort = batch.items.map(item => item.effort).find(Boolean)
  return {
    agentType: AGENT_NAMESPACE + batch.role,
    schema: RESULT,
    label: `${batch.role} ${idsOf(batch).join(', ')}`,
    phase: PHASE,
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
    stallMs: STALL_MS,
  }
}

function spawn(batch, run, unfinished) {
  return Promise.resolve()
    .then(() => agent(promptFor(batch, run, unfinished), optionsFor(batch)).catch(failure))
    .catch(failure)
}

for (const key of ARG_KEYS) {
  if (typeof args?.[key] !== 'string' || args[key] === '') throw new Error(`args.${key} missing`)
}
let snapshot = parseNext(args.next)
if (snapshot.mark === null) throw new Error('args.next missing')

const run = { book: args.book, root: args.root, branch: args.branch, skill: args.skill, mark: snapshot.mark }
const calls = {}
const finished = new Set()
const unfinished = new Set()
const errors = snapshot.bad.length > 0 ? [`unparsed next: ${clipped(snapshot.bad[0])}`] : []
let newest = args.next
let running = []
let spawned = 0
let peak = 0
let limited = false

phase(PHASE)
while (true) {
  if (errors.length === 0 && !limited) {
    const runningBatches = running.map(slot => slot.batch)
    for (const batch of pick(snapshot.items, runningBatches, finished, calls)) {
      if (spawned === MAX_AGENTS) {
        limited = true
        break
      }
      const slot = { batch }
      slot.settled = spawn(batch, run, unfinished).then(result => ({ slot, result }))
      for (const id of idsOf(batch)) calls[id] = callsOf(calls, id) + 1
      spawned += 1
      running = [...running, slot]
      peak = Math.max(peak, running.length)
    }
  }
  if (running.length === 0) break

  const { slot, result } = await Promise.race(running.map(other => other.settled))
  running = running.filter(other => other !== slot)
  const verdict = judge(slot.batch, result, calls)
  if (verdict.stop !== undefined) {
    errors.push(`${idsOf(slot.batch).join(', ')}: ${verdict.stop}`)
    continue
  }
  const own = parseNext(result.next)
  if (own.entries !== null && own.entries >= snapshot.entries) {
    snapshot = own
    newest = result.next
  }
  const retry = new Set(verdict.retry ?? [])
  for (const item of slot.batch.items) {
    if (retry.has(item.id)) {
      unfinished.add(item.id)
    } else {
      unfinished.delete(item.id)
      finished.add(lineKey(item))
    }
  }
}

const waitsForUser = snapshot.items.some(item => item.role === USER)
const stop = errors.length > 0 ? 'error' : limited ? 'limit' : waitsForUser ? 'user' : 'idle'
const openItems = snapshot.items.map(item => `${item.id} → ${item.role}`)
const items = errors.length > 0 ? errors : openItems
log(`stop ${stop} after ${spawned} agents: ${items.join(' | ')}`)
return { stop, items, next: newest, calls, peak }
