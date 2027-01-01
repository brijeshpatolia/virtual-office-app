import { describe, expect, it } from 'vitest'
import { mediaRoomName, officeRoomName, parseRoomName, zoneRoomName } from '../../src/media/roomNames.ts'

const ORG = 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z'
const OFFICE = 'Zy9xWv8uTs7rQp6oNm5lKj4iHg3fEd2c'

describe('LiveKit room names', () => {
  it('names the office room and the zone rooms and reads them back', () => {
    expect(officeRoomName(ORG, OFFICE)).toBe(`o_${ORG}.f_${OFFICE}`)
    expect(zoneRoomName(ORG, OFFICE, 'meeting-room')).toBe(`o_${ORG}.f_${OFFICE}.z_meeting-room`)
    expect(parseRoomName(zoneRoomName(ORG, OFFICE, 'meeting-room'))).toEqual({ orgId: ORG, officeId: OFFICE, zoneId: 'meeting-room' })
    expect(parseRoomName(mediaRoomName({ orgId: ORG, officeId: OFFICE, zoneId: null }))).toEqual({ orgId: ORG, officeId: OFFICE, zoneId: null })
  })

  it('refuses ids that could change the meaning of a name', () => {
    expect(() => officeRoomName('a.f_b', OFFICE)).toThrow()
    expect(() => zoneRoomName(ORG, OFFICE, 'x.z_y')).toThrow()
    expect(() => officeRoomName('', OFFICE)).toThrow()
  })

  it('ignores names this server did not build', () => {
    for (const name of ['', 'lobby', `o_${ORG}`, `o_${ORG}.f_${OFFICE}.z_`, `o_${ORG}.f_${OFFICE}.x_y`, `o_${ORG}.f_${OFFICE}.z_a.z_b`]) {
      expect(parseRoomName(name)).toBeNull()
    }
  })
})
