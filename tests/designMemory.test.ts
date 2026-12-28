import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as actions from '../server/canvas/actions.ts'
import { store } from '../server/canvas/store.ts'
import { db } from '../server/db/index.ts'
import * as persist from '../server/db/persist.ts'
import { transaction } from '../server/db/writes/journal.ts'
import { NotSaved } from '../server/db/writes/notSaved.ts'
import type { ServerMessage } from '../shared/types.ts'
import { stubEnv, unstubAllEnvs } from './envStub.ts'

/* Decisions and suggested rules against an embedded Postgres. Only the distiller's model is stood in for. */
vi.mock('../server/db/index.ts', async () => {
  const { migratedPglite } = await import('./support/pgliteSnapshot.ts')
  const { drizzle } = await import('drizzle-orm/pglite')
  const schema = await import('../server/db/schema.ts')
  return { db: drizzle(await migratedPglite(), { schema }) }
})
const model = vi.hoisted(() => vi.fn<(request: { tools?: unknown }) => Promise<unknown>>())
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = { create: model }
  },
}))

const ada = actions.resolveActor({ name: 'Ada', kind: 'user' })
const claude = actions.resolveActor({ name: 'Claude', kind: 'agent' })
const room: ServerMessage[] = []
const told = () => room.map((message) => message.type).filter((type) => /decision|proposal/.test(type))
let canvasId: string

beforeEach(async () => {
  actions.wire(
    (id, message) => id === canvasId && room.push(message),
    () => {},
  )
  canvasId = (await transaction(async () => store.createCanvas('Memory'))).id
  room.length = 0
})
afterEach(() => {
  vi.restoreAllMocks()
  unstubAllEnvs()
})

async function decide(text: string): Promise<string> {
  const decision = await transaction(() => actions.recordChatDecision(canvasId, text, claude))
  if (!decision || decision === 'disabled') throw new Error(`not recorded: ${text}`)
  return decision.id
}
const suggest = (rule: string, basedOn: string[]) =>
  actions.addProposal(canvasId, { guideName: 'buttons', rule, rationale: 'Said so', basedOn })
const texts = async () => (await persist.readDecisions(canvasId)).map((decision) => decision.text)
const statuses = async () =>
  Object.fromEntries((await persist.readProposals(canvasId)).map((proposal) => [proposal.rule, proposal.status]))

it('records a decision once, and forgets it when it is deleted', async () => {
  const id = await decide('Keep corners  round')
  expect(await actions.recordChatDecision(canvasId, 'Keep corners round', claude)).toBeNull()
  expect(await persist.readDecisions(canvasId)).toMatchObject([
    { id, text: 'Keep corners round', source: 'chat', from: 'Claude', agentName: 'Claude' },
  ])
  expect(await actions.deleteDecision('another-canvas', id, ada)).toBe(false)
  expect(await actions.deleteDecision(canvasId, id, ada)).toBe(true)
  expect(await actions.deleteDecision(canvasId, id, ada)).toBe(false)
  expect(await texts()).toEqual([])
  await actions.setDecisionSummary(canvasId, id, 'Prefer round shapes')
  expect(told()).toEqual(['decision', 'decision:deleted'])
})

it('dismisses the pending suggestions that quote a deleted decision, and only those', async () => {
  const [round, green] = [await decide('Round'), await decide('Green')]
  await suggest('- Round and green', [round, green])
  await suggest('- Green', [green])
  const accepted = await suggest('- Round', [round])
  await transaction(() => actions.resolveProposal(canvasId, accepted!.id, true, ada))
  await actions.deleteDecision(canvasId, round, ada)
  expect(await statuses()).toEqual({ '- Round and green': 'dismissed', '- Green': 'pending', '- Round': 'accepted' })
  expect(room.at(-1)).toMatchObject({ type: 'proposal', proposal: { status: 'dismissed', resolvedBy: 'Ada' } })
})

it('tells nobody of a deletion that Postgres did not take', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const id = await decide('Round')
  vi.spyOn(db, 'transaction').mockRejectedValueOnce(new Error('database unavailable'))
  await expect(actions.deleteDecision(canvasId, id, ada)).rejects.toThrow(NotSaved)
  expect(await texts()).toEqual(['Round'])
  expect(told()).toEqual(['decision'])
})

it('stores no suggestion from a decision that was deleted meanwhile, and uses none up', async () => {
  const [round, green] = [await decide('Round'), await decide('Green')]
  await actions.deleteDecision(canvasId, round, ada)
  expect(await suggest('- Round and green', [round, green])).toBeUndefined()
  expect(await persist.readProposals(canvasId)).toEqual([])
  expect((await persist.readDecisions(canvasId))[0]?.distilledAt).toBeUndefined()
  await suggest('- Green', [green])
  expect((await persist.readDecisions(canvasId))[0]?.distilledAt).toBeGreaterThan(0)
})

it('adds an accepted rule to its guide once, although two people accept it at the same moment', async () => {
  const suggestion = await suggest('- Round', [await decide('Round')])
  const accept = () => transaction(() => actions.resolveProposal(canvasId, suggestion!.id, true, ada))
  await Promise.all([accept(), accept()])
  await accept()
  expect(store.getGuidelines(canvasId).map((guide) => guide.markdown)).toEqual(['# Buttons\n\n- Round'])
  expect(await statuses()).toEqual({ '- Round': 'accepted' })
})

it('distills a decision into a summary and a suggestion, unless it is deleted while the model is at work', async () => {
  stubEnv('ANTHROPIC_API_KEY', 'test')
  vi.spyOn(console, 'log').mockImplementation(() => {})
  let deleteFirst = false
  model.mockImplementation(async ({ tools }) => {
    if (!tools) return { content: [{ type: 'text', text: 'Prefer round corners.' }] }
    if (deleteFirst)
      for (const { id } of await persist.readDecisions(canvasId)) await actions.deleteDecision(canvasId, id, ada)
    const input = { has_rule: true, guide_name: 'Buttons', rule: '- Round corners', rationale: 'Asked for' }
    return { content: [{ type: 'tool_use', input }] }
  })
  await decide('Round the corners')
  await expect.poll(statuses).toEqual({ '- Round corners': 'pending' })
  expect(await persist.readDecisions(canvasId)).toMatchObject([
    { summary: 'Prefer round corners', distilledAt: expect.any(Number) as number },
  ])
  expect(told()).toEqual(['decision', 'decision', 'proposal'])

  canvasId = (await transaction(async () => store.createCanvas('Second'))).id
  deleteFirst = true
  await decide('Round the corners')
  const storing = vi.spyOn(persist, 'insertProposal')
  await expect.poll(() => storing.mock.settledResults).toEqual([{ type: 'fulfilled', value: false }])
  expect(await texts()).toEqual([])
  expect(await persist.readProposals(canvasId)).toEqual([])
})
