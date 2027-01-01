import { describe, expect, it } from 'vitest'
import { zoneLabel, zoneToastText } from './zoneToast.ts'

describe('zoneLabel', () => {
  it('turns zone ids into labels', () => {
    expect(zoneLabel('meeting-room')).toBe('Meeting room')
    expect(zoneLabel('pod-a')).toBe('Pod A')
    expect(zoneLabel('lobby')).toBe('Lobby')
    expect(zoneLabel('private_office')).toBe('Private office')
  })
})

describe('zoneToastText', () => {
  it('announces a new zone', () => {
    expect(zoneToastText('lobby', 'meeting-room')).toBe('Entered Meeting room')
    expect(zoneToastText('open-plan', 'pod-a')).toBe('Entered Pod A')
    expect(zoneToastText('pod-a', 'open-plan')).toBe('Entered Open plan')
  })

  it('says nothing for the same zone or no zone', () => {
    expect(zoneToastText('pod-a', 'pod-a')).toBeNull()
    expect(zoneToastText('lobby', '')).toBeNull()
  })
})
