import { describe, expect, it } from 'vitest'
import { connectionIdOf, connectionOf } from './connection'

describe('Search Console connection ids', () => {
  it('names the Google grant of one member, and reads back', () => {
    expect(connectionIdOf('u-anna')).toBe('google:u-anna')
    expect(connectionOf('google:u-anna')).toEqual({ provider: 'google', ownerId: 'u-anna' })
    // An owner id may itself hold a colon.
    expect(connectionOf(connectionIdOf('a:b'))).toEqual({ provider: 'google', ownerId: 'a:b' })
  })
  it('refuses what is not google:<owner id>', () => {
    for (const bad of ['', 'u-anna', 'microsoft:u-anna', 'google:', 'google: '])
      expect(() => connectionOf(bad)).toThrow(/is not google:<owner id>/)
    expect(() => connectionIdOf(' ')).toThrow(/needs the member/)
  })
})
