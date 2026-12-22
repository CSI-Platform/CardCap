import { useEffect, useMemo, useRef, useState } from 'react'
import { apiGet, apiJson } from '../lib/api'
import {
  normalizeSlug,
  publicCardUrl,
  sanitizeEventTag,
  validateSlug,
  type PublicCard,
  type PublicCardInput,
  type PublicCardLink,
} from '../shared/public-cards'
import { renderCardQrSvg } from '../shared/qr'

type Props = {
  userEmail: string
  onBack: () => void
  onError: (err: unknown) => void
  onNotice: (message: string) => void
}

type MyCardResponse = {
  card: PublicCard | null
  origin: string
}

function emptyDraft(userEmail: string): PublicCardInput {
  const localPart = userEmail.split('@')[0] || ''
  const suggestedSlug = localPart.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32)
  return {
    slug: suggestedSlug.length >= 2 ? suggestedSlug : '',
    enabled: true,
    displayName: '',
    tagline: '',
    location: '',
    publicEmail: userEmail,
    publicPhone: '',
    links: [{ label: '', url: '' }],
    notifyOnCapture: true,
  }
}

export function MyCardPanel({ userEmail, onBack, onError, onNotice }: Props) {
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [origin, setOrigin] = useState(() => (typeof window !== 'undefined' ? window.location.origin : 'https://card.csi.run'))
  const [savedCard, setSavedCard] = useState<PublicCard | null>(null)
  const [form, setForm] = useState<PublicCardInput>(() => emptyDraft(userEmail))
  const [eventTag, setEventTag] = useState('')
  const [copied, setCopied] = useState(false)
  const onErrorRef = useRef(onError)
  useEffect(() => {
    onErrorRef.current = onError
  }, [onError])

  useEffect(() => {
    let cancelled = false
    async function load() {
      setLoading(true)
      try {
        const data = await apiGet<MyCardResponse>('/api/my-card')
        if (cancelled) return
        if (data.origin) setOrigin(data.origin)
        setSavedCard(data.card)
        if (data.card) {
          setForm({
            slug: data.card.slug,
            enabled: data.card.enabled,
            displayName: data.card.displayName,
            tagline: data.card.tagline,
            location: data.card.location,
            publicEmail: data.card.publicEmail,
            publicPhone: data.card.publicPhone,
            links: data.card.links.length ? data.card.links : [{ label: '', url: '' }],
            notifyOnCapture: data.card.notifyOnCapture,
          })
        } else {
          setForm(emptyDraft(userEmail))
        }
      } catch (err) {
        if (!cancelled) onErrorRef.current(err)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [userEmail])

  const cleanEventTag = useMemo(() => sanitizeEventTag(eventTag), [eventTag])
  const slugValidation = useMemo(() => validateSlug(form.slug), [form.slug])
  const activeSlug = savedCard?.slug || (slugValidation.ok ? slugValidation.slug : '')
  const liveBaseUrl = useMemo(() => (activeSlug ? publicCardUrl(origin, activeSlug) : ''), [origin, activeSlug])
  const liveTaggedUrl = useMemo(
    () => (activeSlug ? publicCardUrl(origin, activeSlug, cleanEventTag) : ''),
    [origin, activeSlug, cleanEventTag],
  )
  const qrSvg = useMemo(() => (liveTaggedUrl ? renderCardQrSvg(liveTaggedUrl, { border: 3, pixelSize: 10 }) : ''), [liveTaggedUrl])

  function updateField<K extends keyof PublicCardInput>(key: K, value: PublicCardInput[K]) {
    setForm((current) => ({ ...current, [key]: value }))
  }

  function updateLink(index: number, patch: Partial<PublicCardLink>) {
    setForm((current) => ({
      ...current,
      links: current.links.map((item, idx) => (idx === index ? { ...item, ...patch } : item)),
    }))
  }

  function addLink() {
    setForm((current) => ({
      ...current,
      links: current.links.length >= 12 ? current.links : [...current.links, { label: '', url: '' }],
    }))
  }

  function removeLink(index: number) {
    setForm((current) => {
      const next = current.links.filter((_, idx) => idx !== index)
      return { ...current, links: next.length ? next : [{ label: '', url: '' }] }
    })
  }

  function moveLink(index: number, delta: -1 | 1) {
    setForm((current) => {
      const target = index + delta
      if (target < 0 || target >= current.links.length) return current
      const next = [...current.links]
      const [moved] = next.splice(index, 1)
      next.splice(target, 0, moved)
      return { ...current, links: next }
    })
  }

  async function saveCard(event: React.FormEvent) {
    event.preventDefault()
    setSaving(true)
    onNotice('')
    try {
      const payload: PublicCardInput = {
        ...form,
        slug: normalizeSlug(form.slug),
        links: form.links.filter((link) => link.label.trim() || link.url.trim()),
      }
      const data = await apiJson<MyCardResponse>('/api/my-card', 'PUT', payload)
      if (data.origin) setOrigin(data.origin)
      if (data.card) {
        setSavedCard(data.card)
        setForm({
          slug: data.card.slug,
          enabled: data.card.enabled,
          displayName: data.card.displayName,
          tagline: data.card.tagline,
          location: data.card.location,
          publicEmail: data.card.publicEmail,
          publicPhone: data.card.publicPhone,
          links: data.card.links.length ? data.card.links : [{ label: '', url: '' }],
          notifyOnCapture: data.card.notifyOnCapture,
        })
      }
      onNotice('Digital business card saved.')
    } catch (err) {
      onError(err)
    } finally {
      setSaving(false)
    }
  }

  async function copyUrl(urlToCopy: string) {
    if (!urlToCopy) return
    try {
      await navigator.clipboard.writeText(urlToCopy)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {
      onNotice(`Link: ${urlToCopy}`)
    }
  }

  function downloadSvg() {
    if (!qrSvg || !activeSlug) return
    const blob = new Blob([qrSvg], { type: 'image/svg+xml;charset=utf-8' })
    const href = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = href
    link.download = `${activeSlug}${cleanEventTag ? `-${cleanEventTag}` : ''}-qr.svg`
    link.click()
    URL.revokeObjectURL(href)
  }

  function downloadPng() {
    if (!qrSvg || !activeSlug) return
    const blob = new Blob([qrSvg], { type: 'image/svg+xml;charset=utf-8' })
    const blobUrl = URL.createObjectURL(blob)
    const img = new Image()
    img.onload = () => {
      const width = 1200
      const height = 1480
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        URL.revokeObjectURL(blobUrl)
        return
      }
      ctx.fillStyle = '#0d1012'
      ctx.fillRect(0, 0, width, height)

      ctx.fillStyle = '#4cc3bc'
      ctx.fillRect(0, 0, width * 0.62, 12)
      ctx.fillStyle = '#c98663'
      ctx.fillRect(width * 0.62, 0, width * 0.38, 12)

      ctx.fillStyle = '#f1f3f5'
      ctx.font = '700 54px system-ui, -apple-system, sans-serif'
      ctx.textAlign = 'center'
      ctx.fillText(form.displayName.trim() || activeSlug, width / 2, 130)

      if (form.tagline.trim()) {
        ctx.fillStyle = '#939ca6'
        ctx.font = '400 28px system-ui, -apple-system, sans-serif'
        ctx.fillText(form.tagline.trim().slice(0, 56), width / 2, 182)
      }

      const cardSize = 900
      const cardX = (width - cardSize) / 2
      const cardY = 250
      ctx.fillStyle = '#ffffff'
      ctx.beginPath()
      ctx.roundRect(cardX, cardY, cardSize, cardSize, 36)
      ctx.fill()

      const pad = 44
      ctx.drawImage(img, cardX + pad, cardY + pad, cardSize - pad * 2, cardSize - pad * 2)

      ctx.fillStyle = '#4cc3bc'
      ctx.font = '600 34px ui-monospace, SFMono-Regular, Menlo, monospace'
      ctx.fillText(liveTaggedUrl.replace(/^https?:\/\//, ''), width / 2, 1255)

      ctx.fillStyle = '#8f98a2'
      ctx.font = '500 26px system-ui, -apple-system, sans-serif'
      ctx.fillText('Scan to save contact & swap info', width / 2, 1320)

      URL.revokeObjectURL(blobUrl)
      const link = document.createElement('a')
      link.download = `${activeSlug}${cleanEventTag ? `-${cleanEventTag}` : ''}-qr.png`
      link.href = canvas.toDataURL('image/png')
      link.click()
    }
    img.src = blobUrl
  }

  const hostPrefix = `${origin.replace(/^https?:\/\//, '')}/`

  if (loading) {
    return (
      <section className="my-card-shell" aria-label="My Card and QR">
        <div className="empty">Loading your digital card...</div>
      </section>
    )
  }

  return (
    <section className="my-card-shell" aria-labelledby="my-card-heading">
      <div className="my-card-header">
        <div>
          <button className="btn back-button" type="button" onClick={onBack}>
            <span aria-hidden="true">←</span>
            Back to contacts
          </button>
          <h2 id="my-card-heading">My Card &amp; QR</h2>
          <p>Share one link or QR code to let people save your contact and swap their info straight into CardCap.</p>
        </div>
        {savedCard && (
          <div className="my-card-top-actions">
            <a className="btn" href={`/${encodeURIComponent(savedCard.slug)}`} target="_blank" rel="noreferrer">
              Open live card ↗
            </a>
            <a
              className="btn primary"
              href={`/${encodeURIComponent(savedCard.slug)}/qr${cleanEventTag ? `?src=${encodeURIComponent(cleanEventTag)}` : ''}`}
              target="_blank"
              rel="noreferrer"
            >
              Full-screen QR ↗
            </a>
          </div>
        )}
      </div>

      <div className="my-card-grid">
        <form className="my-card-form" onSubmit={(event) => void saveCard(event)}>
          <div className="my-card-toggles">
            <label className="toggle-row">
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(event) => updateField('enabled', event.currentTarget.checked)}
              />
              <span>
                <strong>Card active</strong>
                <small>When off, your public card URL returns 404.</small>
              </span>
            </label>
            <label className="toggle-row">
              <input
                type="checkbox"
                checked={form.notifyOnCapture}
                onChange={(event) => updateField('notifyOnCapture', event.currentTarget.checked)}
              />
              <span>
                <strong>Email on Swap Info</strong>
                <small>Send a quick alert to {userEmail || 'your email'} when someone submits.</small>
              </span>
            </label>
          </div>

          <label>
            Card URL slug
            <div className="slug-input-group">
              <span className="slug-prefix">{hostPrefix}</span>
              <input
                value={form.slug}
                maxLength={32}
                placeholder="cody"
                onChange={(event) => updateField('slug', event.currentTarget.value.toLowerCase())}
              />
            </div>
            {form.slug && !slugValidation.ok && <small className="field-hint error">{slugValidation.error}</small>}
          </label>

          <div className="my-card-fields">
            <label>
              Display name *
              <input
                value={form.displayName}
                maxLength={80}
                placeholder="Cody LeCates"
                required
                onChange={(event) => updateField('displayName', event.currentTarget.value)}
              />
            </label>
            <label>
              Location
              <input
                value={form.location}
                maxLength={100}
                placeholder="Chandler, AZ"
                onChange={(event) => updateField('location', event.currentTarget.value)}
              />
            </label>
            <label className="wide">
              Tagline
              <input
                value={form.tagline}
                maxLength={160}
                placeholder="Idea to Live App in 60 Mins · Independent AI Builder"
                onChange={(event) => updateField('tagline', event.currentTarget.value)}
              />
            </label>
            <label>
              Public email
              <input
                type="email"
                value={form.publicEmail}
                maxLength={254}
                placeholder="you@company.com"
                onChange={(event) => updateField('publicEmail', event.currentTarget.value)}
              />
            </label>
            <label>
              Public phone
              <input
                type="tel"
                value={form.publicPhone}
                maxLength={40}
                placeholder="Optional"
                onChange={(event) => updateField('publicPhone', event.currentTarget.value)}
              />
            </label>
          </div>

          <div className="links-editor">
            <div className="links-editor-head">
              <div>
                <h3>Links</h3>
                <small>Shown as tap-to-open buttons on your card and included in your vCard.</small>
              </div>
              <button className="btn" type="button" onClick={addLink} disabled={form.links.length >= 12}>
                + Add link
              </button>
            </div>
            <div className="links-rows">
              {form.links.map((link, index) => (
                <div className="link-edit-row" key={index}>
                  <input
                    aria-label={`Link ${index + 1} label`}
                    placeholder="Label (e.g. Portfolio)"
                    value={link.label}
                    maxLength={60}
                    onChange={(event) => updateLink(index, { label: event.currentTarget.value })}
                  />
                  <input
                    aria-label={`Link ${index + 1} URL`}
                    placeholder="https://csi.run"
                    value={link.url}
                    onChange={(event) => updateLink(index, { url: event.currentTarget.value })}
                  />
                  <div className="link-row-controls">
                    <button
                      className="btn icon-btn"
                      type="button"
                      aria-label="Move link up"
                      disabled={index === 0}
                      onClick={() => moveLink(index, -1)}
                    >
                      ↑
                    </button>
                    <button
                      className="btn icon-btn"
                      type="button"
                      aria-label="Move link down"
                      disabled={index === form.links.length - 1}
                      onClick={() => moveLink(index, 1)}
                    >
                      ↓
                    </button>
                    <button
                      className="btn danger icon-btn"
                      type="button"
                      aria-label="Remove link"
                      onClick={() => removeLink(index)}
                    >
                      ×
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="my-card-save-row">
            <button
              className="btn primary"
              type="submit"
              disabled={saving || !slugValidation.ok || !form.displayName.trim()}
            >
              {saving ? 'Saving...' : 'Save card'}
            </button>
            {savedCard && liveBaseUrl && (
              <span className="save-meta">
                {savedCard.enabled ? 'Live at ' : 'Disabled ('}
                <code>{liveBaseUrl.replace(/^https?:\/\//, '')}</code>
                {savedCard.enabled ? '' : ')'}
              </span>
            )}
          </div>
        </form>

        <aside className="my-card-qr-panel" aria-label="QR Code and sharing">
          <h3>Share &amp; QR Code</h3>
          {activeSlug ? (
            <>
              <div className="qr-preview-box" dangerouslySetInnerHTML={{ __html: qrSvg }} />
              <div className="live-link-box">
                <code>{liveTaggedUrl}</code>
                <button className="btn" type="button" onClick={() => void copyUrl(liveTaggedUrl)}>
                  {copied ? 'Copied!' : 'Copy'}
                </button>
              </div>
              <label>
                Event / source tag (<code>?src=</code>)
                <input
                  value={eventTag}
                  maxLength={40}
                  placeholder="e.g. workuity, phoenix-ai"
                  onChange={(event) => setEventTag(event.currentTarget.value)}
                />
                <small className="field-hint">
                  Contacts captured from this QR are automatically tagged <code>qr-card</code>
                  {cleanEventTag ? (
                    <>
                      {' '}
                      and <code>{cleanEventTag}</code>
                    </>
                  ) : null}
                  .
                </small>
              </label>
              <div className="qr-download-actions">
                <button className="btn primary" type="button" onClick={downloadPng}>
                  Download PNG
                </button>
                <button className="btn" type="button" onClick={downloadSvg}>
                  Download SVG
                </button>
              </div>
              {savedCard && (
                <div className="qr-quick-links">
                  <a
                    href={`/${encodeURIComponent(savedCard.slug)}/qr${cleanEventTag ? `?src=${encodeURIComponent(cleanEventTag)}` : ''}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open full-screen QR ↗
                  </a>
                  <a href={`/${encodeURIComponent(savedCard.slug)}/contact.vcf`}>Download vCard (.vcf)</a>
                </div>
              )}
              {!savedCard && <p className="field-hint">Save your card first to activate this public link.</p>}
            </>
          ) : (
            <div className="empty">Enter a valid URL slug to preview your live link and QR code.</div>
          )}
        </aside>
      </div>
    </section>
  )
}
