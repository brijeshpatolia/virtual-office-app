// A failed Drizzle query carries its values (chat text, emails, session tokens) in its message, its stack and its
// `params`. In production they must not reach the log or an alert mail.
interface QueryError extends Error {
  query: string
  params: unknown
}

const isQueryError = (error: Error): error is QueryError => 'query' in error && 'params' in error

// The same error without the values: the SQL text, the database's reason and the stack frames stay.
export function withoutQueryValues(value: unknown): unknown {
  if (!(value instanceof Error)) return value
  if (isQueryError(value)) return copyOf(value, 'QueryError', `${value.query} (${reasonOf(value.cause)})`)
  const cause = withoutQueryValues(value.cause)
  return cause === value.cause ? value : copyOf(value, value.name, value.message, cause)
}

function reasonOf(cause: unknown): string {
  if (!(cause instanceof Error)) return 'no reason given'
  return 'code' in cause ? `${cause.message}, code ${String(cause.code)}` : cause.message
}

function copyOf(error: Error, name: string, message: string, cause?: unknown): Error {
  const copy = new Error(message, cause === undefined ? undefined : { cause })
  copy.name = name
  const frames = (error.stack ?? '').split('\n').filter((line) => /^\s+at /.test(line))
  copy.stack = [`${name}: ${message}`, ...frames].join('\n')
  return copy
}

// Puts withoutQueryValues in front of console.error. Returns the undo.
export function hideQueryValuesInLogs(): () => void {
  const original = console.error
  console.error = (...args: unknown[]) => original(...args.map(withoutQueryValues))
  return () => {
    console.error = original
  }
}
