import { createDb, forOrg } from '@vo/db'
import { inspect } from 'node:util'
import { describe, expect, it } from 'vitest'
import { withoutQueryValues } from '../../src/ops/safeLog.ts'

async function failedQuery(): Promise<unknown> {
  const { db, close } = await createDb({ PGLITE_DIR: 'memory://' })
  try {
    // No such office: the foreign key refuses the row.
    await forOrg(db, 'my-secret-company').startPresence('my-secret-office', 'my-secret-user')
    return null
  } catch (error) {
    return error
  } finally {
    await close()
  }
}

describe('withoutQueryValues', () => {
  it('keeps the SQL and the reason of a failed query, and drops its values', async () => {
    const error = await failedQuery()
    expect(inspect(error)).toContain('my-secret-office')
    const safe = inspect(withoutQueryValues(error))
    expect(safe).toContain('insert into "presence_sessions"')
    expect(safe).toContain('code 23503')
    expect(safe).toMatch(/\n\s+at /)
    expect(safe).not.toContain('my-secret')
  })

  it('also cleans a failed query inside another error, and leaves the rest alone', () => {
    const query = Object.assign(new Error('Failed query: insert\nparams: ann@example.com'), { query: 'insert', params: ['ann@example.com'] })
    const wrapped = new TypeError('Could not save', { cause: query })
    const safe = withoutQueryValues(wrapped)
    expect(inspect(safe)).toContain('Could not save')
    expect(inspect(safe)).not.toContain('ann@example.com')
    const plain = new Error('plain')
    expect(withoutQueryValues(plain)).toBe(plain)
    expect(withoutQueryValues('text')).toBe('text')
  })
})
