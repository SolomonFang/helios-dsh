import { describe, expect, it } from 'vitest'
import { RUN_RECORD, runRecordOf } from '../src/records.js'

describe('runRecordOf', () => {
  it('returns the payload only for the Helios record type', () => {
    const data = { version: 1, id: 'run-1' }
    expect(runRecordOf({ type: RUN_RECORD, data })).toBe(data)
    expect(runRecordOf({ type: 'user/message', data })).toBeUndefined()
    expect(runRecordOf({ type: RUN_RECORD, data: undefined })).toBeUndefined()
    expect(runRecordOf(null)).toBeUndefined()
    expect(runRecordOf(undefined)).toBeUndefined()
  })
})
