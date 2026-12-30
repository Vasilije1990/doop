import type { UseQueryResult } from '@tanstack/react-query'
import { errorMessage } from '../lib/api'
import { ErrorFallback } from './ui/error-boundary'

/** Says that something a screen loads (src/lib/queries.ts) could not be loaded, with Retry for all of it that failed;
 *  nothing while none has. `fallback` is what it says when the server gave no reason. */
export function LoadFailed({
  queries,
  fallback,
  className,
}: {
  queries: readonly Pick<UseQueryResult, 'error' | 'refetch'>[]
  fallback: string
  className?: string
}) {
  const failed = queries.filter((query) => query.error)
  if (!failed[0]) return null
  return (
    <ErrorFallback retry={() => failed.forEach((query) => void query.refetch())} className={className}>
      {errorMessage(failed[0].error, fallback)}
    </ErrorFallback>
  )
}
