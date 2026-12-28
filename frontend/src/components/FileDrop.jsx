import { useState } from 'react'
import { Meter } from './ui'

export const formatSize = (bytes) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`

/** Returns a plain-English problem, or null if the file is fine. */
export function checkFile(file, accept, maxMb) {
  const ext = file.name.includes('.') ? file.name.slice(file.name.lastIndexOf('.')).toLowerCase() : ''
  if (!accept.includes(ext)) return `This file type (${ext || 'unknown'}) is not supported. Please use ${accept.join(', ')}.`
  if (file.size > maxMb * 1024 * 1024) return `This file is larger than ${maxMb} MB. Please upload a smaller one.`
  return null
}

/**
 * Drag & drop box with three looks:
 *   idle      -> dashed box "Drag & Drop … here, or browse files"
 *   uploading -> progress bar
 *   done      -> light-blue card with ✓, file name, size and a Replace link
 */
export function FileDrop({ title, accept, maxMb = 2, status, progress = 0, file, doneLabel, doneDetail, error, onFile }) {
  const [dragging, setDragging] = useState(false)
  const input = (
    <input
      type="file"
      accept={accept.join(',')}
      className="sr-only"
      onChange={(e) => {
        onFile(e.target.files[0])
        e.target.value = ''
      }}
    />
  )

  return (
    <div>
      {status === 'done' ? (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-brand-200 bg-brand-50 px-4 py-3" role="status">
          <div className="flex min-w-0 items-center gap-3">
            <span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand-600 text-sm text-white">✓</span>
            <div className="min-w-0">
              <div className="text-sm font-medium text-brand-900">{doneLabel}</div>
              <div className="truncate text-xs text-brand-800">
                {file?.name} · {file && formatSize(file.size)}
                {doneDetail && <> · {doneDetail}</>}
              </div>
            </div>
          </div>
          <label className="shrink-0 cursor-pointer rounded-md px-2 py-1 text-sm font-medium text-brand-700 hover:bg-white">
            Replace
            {input}
          </label>
        </div>
      ) : status === 'uploading' ? (
        <div className="rounded-xl border border-brand-200 bg-white px-4 py-5" role="status" aria-live="polite">
          <div className="mb-2 flex justify-between text-sm text-slate-700">
            <span className="flex items-center gap-2">
              <span className="h-4 w-4 animate-spin rounded-full border-2 border-brand-200 border-t-brand-600" aria-hidden="true" />
              Uploading {file?.name}…
            </span>
            <span className="tabular-nums">{progress}%</span>
          </div>
          <Meter value={progress} label={`Uploading ${file?.name ?? 'file'}`} />
        </div>
      ) : (
        <label
          onDragOver={(e) => {
            e.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault()
            setDragging(false)
            onFile(e.dataTransfer.files[0])
          }}
          className={`block cursor-pointer rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors focus-within:outline-2 focus-within:outline-brand-500 ${dragging ? 'border-brand-500 bg-brand-50' : 'border-brand-200 bg-brand-25 hover:bg-brand-50'}`}
        >
          <div className="text-base text-slate-800">{title}</div>
          <div className="mt-1 text-sm text-slate-500">
            or <span className="font-medium text-brand-700 underline">browse files</span> from your device
          </div>
          <div className="mt-2 text-xs text-slate-400">{accept.join('  ')} · up to {maxMb} MB</div>
          {input}
        </label>
      )}
      {error && <p className="mt-2 text-sm text-red-700" role="alert">{error}</p>}
    </div>
  )
}
