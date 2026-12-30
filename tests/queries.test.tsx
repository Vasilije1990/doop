// @vitest-environment happy-dom
import { useQuery } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('../src/lib/api', () => ({ call: mocks.call }))
import { routeQuery, useQueriesOf } from '../src/lib/queries'
import { withQueries } from './support/queries'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it("drops one account's answers when another's session takes over", async () => {
  function Keys({ userId }: { userId: string }) {
    useQueriesOf(userId)
    return <p>{useQuery(routeQuery('GET /api/agent-keys')).data?.map((key) => key.name) ?? 'loading'}</p>
  }
  const host = document.createElement('div')
  const root = createRoot(host)
  const app = withQueries(<Keys userId="ada" />)
  const as = (userId: string) => ({ ...app, props: { ...app.props, children: <Keys userId={userId} /> } })

  mocks.call.mockResolvedValue([{ name: 'key of ada' }])
  await act(async () => root.render(app))
  expect(host.textContent).toBe('key of ada')

  let answer: (keys: { name: string }[]) => void = () => {}
  mocks.call.mockReturnValue(new Promise((resolve) => (answer = resolve)))
  await act(async () => root.render(as('grace')))
  expect(host.textContent).toBe('loading')
  await act(async () => answer([{ name: 'key of grace' }]))
  expect(host.textContent).toBe('key of grace')
  act(() => root.unmount())
})
