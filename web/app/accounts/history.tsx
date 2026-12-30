'use client'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, Download, Upload } from 'lucide-react'
import type { Archive } from '../../../src/household/archive'
import type { Member } from '../../../src/household/plaid'
import { request } from '../api'
import { loadExport, readExport, saveExport, type ExportFile } from './export-file'

function Table({ file }: { file: ExportFile }) {
  const [query, search] = useState('')
  const [page, go] = useState(0)
  const rows = useMemo(() => {
    const term = query.toLowerCase().trim()
    return term
      ? file.rows.filter((row) => row.some((cell) => cell.toLowerCase().includes(term)))
      : file.rows
  }, [query, file])
  const offset = page * 50
  return (
    <>
      <input
        className="csvSearch"
        type="search"
        placeholder="Search transactions"
        aria-label="Search transactions"
        value={query}
        onChange={(e) => {
          search(e.target.value)
          go(0)
        }}
      />
      <div className="csvTable" tabIndex={0}>
        <table>
          <thead>
            <tr>
              {file.headers.map((header, i) => (
                <th key={i}>{header}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(offset, offset + 50).map((row, i) => (
              <tr key={i}>
                {row.map((cell, j) => (
                  <td key={j}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="spread">
        <button className="manage" disabled={page === 0} onClick={() => go(page - 1)}>
          Previous
        </button>
        <small>
          {rows.length ? offset + 1 : 0}–{Math.min(offset + 50, rows.length)} of{' '}
          {rows.length.toLocaleString()}
        </small>
        <button
          className="manage"
          disabled={offset + 50 >= rows.length}
          onClick={() => go(page + 1)}
        >
          Next
        </button>
      </div>
    </>
  )
}

export default function HistoryArchive({ member }: { member: Member }) {
  const input = useRef<HTMLInputElement>(null)
  const [list, setList] = useState<Archive[]>([])
  const [file, view] = useState<ExportFile>()
  const [preview, setPreview] = useState(false)
  const [busy, wait] = useState('')
  const [error, fail] = useState('')
  const [notice, notify] = useState('')
  const load = async () => setList(await request<Archive[]>('household/archive/list', {}))
  useEffect(() => {
    load().catch((e) => fail(e.message))
  }, [])
  async function run(task: () => Promise<void>) {
    wait('Loading…')
    fail('')
    notify('')
    try {
      await task()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait('')
    }
  }
  async function choose(csv: File) {
    if (csv.size > 64 * 1024 * 1024) throw Error('Choose a CSV under 64 MB.')
    view(readExport(new Uint8Array(await csv.arrayBuffer())))
    setPreview(true)
  }
  async function save() {
    if (!file) return
    notify(await saveExport(file, wait))
    setPreview(false)
    await load()
  }
  function download() {
    if (!file) return
    const url = URL.createObjectURL(new Blob([file.bytes], { type: 'text/csv' }))
    const a = document.createElement('a')
    a.href = url
    a.download = 'origin-transactions.csv'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return (
    <section className="institution archive">
      <div className="spread">
        <h2>
          {file && (
            <button
              aria-label="Back to exports"
              disabled={!!busy}
              onClick={() => {
                view(undefined)
                fail('')
                notify('')
              }}
            >
              <ArrowLeft size={18} />
            </button>
          )}
          Origin archive
        </h2>
        <input
          type="file"
          hidden
          ref={input}
          accept=".csv,text/csv"
          onChange={(e) => {
            const csv = e.target.files?.[0]
            e.target.value = ''
            if (csv) void run(() => choose(csv))
          }}
        />
        {!file ? (
          <button className="manage" disabled={!!busy} onClick={() => input.current?.click()}>
            <Upload size={16} />
            Import CSV
          </button>
        ) : (
          !preview && (
            <button className="manage" onClick={download}>
              <Download size={16} />
              Download
            </button>
          )
        )}
      </div>
      {busy && <p role="status">{busy}</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {file ? (
        <>
          {preview && (
            <div className="spread csvConfirm">
              <span>{file.rows.length.toLocaleString()} rows · Local preview</span>
              <button disabled={!!busy} className="primary" onClick={() => void run(save)}>
                Save to household
              </button>
            </div>
          )}
          <Table file={file} />
        </>
      ) : (
        list.map((item) => (
          <button
            className="line accountRow"
            key={item.id}
            disabled={!!busy}
            onClick={() =>
              void run(async () => {
                view(await loadExport(item, wait))
                setPreview(false)
              })
            }
          >
            <span>
              {item.rows.toLocaleString()} rows
              <small>
                {item.member === member ? 'You' : 'Partner'} ·{' '}
                {new Date(item.created).toLocaleString()}
              </small>
            </span>
            <ChevronRight size={18} />
          </button>
        ))
      )}
    </section>
  )
}
