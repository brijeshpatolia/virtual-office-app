import { describe, expect, it } from 'vitest'
import { DEFAULT_MEDIA_PREFS, loadMediaPrefs, readMediaPrefs, saveMediaPrefs } from './mediaPrefs.ts'

describe('media prefs', () => {
  it('starts with both devices on', () => {
    expect(readMediaPrefs(null)).toEqual(DEFAULT_MEDIA_PREFS)
  })

  it('reads back what was saved', () => {
    const prefs = { on: { microphone: true, camera: false }, deviceId: { microphone: 'mic-2', camera: '' } }
    expect(readMediaPrefs(JSON.stringify(prefs))).toEqual(prefs)
  })

  it.each(['', 'not json', '7', '[]', '{"on":{"camera":"no"},"deviceId":{"camera":5}}'])('takes the defaults for %j', (text) => {
    expect(readMediaPrefs(text)).toEqual(DEFAULT_MEDIA_PREFS)
  })

  it('works without localStorage', () => {
    expect(loadMediaPrefs()).toEqual(DEFAULT_MEDIA_PREFS)
    expect(() => saveMediaPrefs(DEFAULT_MEDIA_PREFS)).not.toThrow()
  })
})
