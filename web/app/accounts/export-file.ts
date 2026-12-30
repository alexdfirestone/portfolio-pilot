import { parse } from 'csv-parse/browser/esm/sync'
import { request } from '../api'
import type { Archive } from '../../../src/household/archive'

export type ExportFile = { bytes: Uint8Array<ArrayBuffer>; headers: string[]; rows: string[][] }
const size = 1024 * 1024

export function readExport(bytes: Uint8Array<ArrayBuffer>): ExportFile {
  if (bytes.length > size * 64) throw Error('Choose a CSV under 64 MB.')
  let records: string[][]
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    records = parse(text, { skip_empty_lines: true, bom: true })
  } catch {
    throw Error('Check the CSV format and UTF-8 encoding.')
  }
  const [headers, ...rows] = records
  if (!rows.length || headers.length < 2) throw Error('Choose a CSV with headers and transactions.')
  return { bytes, headers, rows }
}

function encode(data: Uint8Array) {
  let text = ''
  for (let i = 0; i < data.length; i += 16384)
    text += String.fromCharCode(...data.subarray(i, i + 16384))
  return btoa(text)
}
export async function saveExport(file: ExportFile, progress: (value: string) => void) {
  const { bytes, rows } = file
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const digest = Array.from(hash, (n) => n.toString(16).padStart(2, '0')).join('')
  const parts = Math.ceil(bytes.length / size)
  const { id, existing } = await request<{ id: string; existing: boolean }>(
    'household/archive/start',
    { digest, parts, rows: rows.length },
  )
  if (existing) return 'Already saved'
  for (let index = 0; index < parts; index++) {
    progress('Saving ' + (index + 1) + ' / ' + parts)
    await request('household/archive/write', {
      id,
      index,
      data: encode(bytes.subarray(index * size, (index + 1) * size)),
    })
  }
  await request('household/archive/finish', { id })
  return 'Saved'
}
export async function loadExport({ id, parts }: Archive, progress: (value: string) => void) {
  const bytes = new Uint8Array(parts * size)
  let offset = 0
  for (let index = 0; index < parts; index++) {
    progress('Opening ' + (index + 1) + ' / ' + parts)
    const { data } = await request<{ data: string }>('household/archive/read', { id, index })
    const part = atob(data)
    for (let i = 0; i < part.length; i++) bytes[offset++] = part.charCodeAt(i)
  }
  return readExport(bytes.subarray(0, offset))
}
