import {
  exportContactsCsv,
  exportContactsHtml,
  exportContactsIContactCsv,
  exportContactsJson,
  exportContactsVcard,
} from '../shared/exporters'
import { sortContactsByName } from '../shared/contacts'
import { findDuplicateContact, mergeDuplicateContact } from '../shared/duplicates'
import { parseContactsImport, type ImportedContact } from '../shared/importers'
import { DAILY_EXTRACTION_LIMIT, utcDayStartIso } from '../shared/quota'
import type { Contact, ContactStatus } from '../shared/types'
import {
  allowed,
  authConfig,
  currentUser,
  logout,
  passwordLogin,
  rateLimiter,
  requestLoginLink,
  setAccountPassword,
  verifyLogin,
  verifyTurnstile,
} from './auth'
import { envValue } from './config'
import { sendQrCaptureNotificationEmail } from './email'
import { extractCard } from './extract'
import { readActivity, trackImport } from './import-activity'
import { captureContact, CaptureError, publicWebsite } from './capture'
import { accessIdentity, authenticationMode, resolveAccessUser, AccessAccountConflictError, AccessConfigurationError } from './access'
import {
  ContactConflictError,
  SlugConflictError,
  countExtractionJobsSince,
  createQrCapturedContact,
  reserveCapture,
  deleteContact,
  getContact,
  getEnabledPublicCardBySlug,
  getPublicCardByUserId,
  listContacts,
  ownsImageKey,
  saveContact,
  saveExtractionJob,
  savePublicCard,
} from './repository'
import {
  buildPublicCardVcard,
  isValidPublicSlug,
  publicCardUrl,
  sanitizeEventTag,
  validatePublicCardInput,
} from '../shared/public-cards'
import { renderCardQrSvg } from '../shared/qr'
import { renderCardNotFoundHtml, renderPublicCardHtml, renderPublicQrHtml } from './public-card-pages'

type JsonObject = Record<string, unknown>

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url)

    if (url.hostname.toLowerCase() === 'cc.csi.run') {
      return new Response(null, {
        status: 301,
        headers: {
          location: `https://card.csi.run${url.pathname}${url.search}`,
          'cache-control': 'public, max-age=3600',
        },
      })
    }

    if (!url.pathname.startsWith('/api/')) {
      try {
        const publicResponse = await routePublicCardPage(request, env, url)
        if (publicResponse) return publicResponse
        const assets = (env as unknown as { ASSETS?: Fetcher }).ASSETS
        if (assets && typeof assets.fetch === 'function') {
          return assets.fetch(request)
        }
        return new Response('Not found', { status: 404 })
      } catch (error) {
        console.error(JSON.stringify({ level: 'error', errorType: error instanceof Error ? error.name : 'UnknownError', path: url.pathname }))
        return new Response('Unable to complete this request.', { status: 500 })
      }
    }

    try {
      const response = await route(request, env, url)
      ctx.waitUntil(Promise.resolve())
      return response
    } catch (error) {
      if (error instanceof CaptureError) return json({ error: error.message }, error.status)
      if (error instanceof AccessConfigurationError) return json({ error: 'Sign-in is temporarily unavailable.' }, 503)
      if (error instanceof AccessAccountConflictError) return json({ error: 'Account access requires review.' }, 403)
      if (error instanceof ContactConflictError) return json({ error: 'Contact id is not available' }, 409)
      if (error instanceof SlugConflictError) return json({ error: error.message }, 409)
      console.error(JSON.stringify({ level: 'error', errorType: error instanceof Error ? error.name : 'UnknownError', path: url.pathname }))
      return json({ error: 'Unable to complete this request. Please try again.' }, 500)
    }
  },
} satisfies ExportedHandler<Env>

async function route(request: Request, env: Env, url: URL): Promise<Response> {
  const publicConnectMatch = url.pathname.match(/^\/api\/public\/cards\/([^/]+)\/connect$/)
  if (publicConnectMatch && request.method === 'POST') {
    return handlePublicCardConnect(request, env, url, decodeURIComponent(publicConnectMatch[1]))
  }

  const mode = authenticationMode(env)
  let accessUser = null
  if (mode === 'access') {
    const identity = await accessIdentity(request, env)
    if (!identity) return json({ error: 'Sign in to continue.', loginUrl: '/cdn-cgi/access/login' }, 401)
    if (request.method === 'POST' && url.pathname === '/api/auth/logout') {
      const response = logout()
      return new Response(JSON.stringify({ logoutUrl: '/cdn-cgi/access/logout' }), {
        headers: response.headers,
      })
    }
    accessUser = await resolveAccessUser(env.DB, identity)
    if (['/api/auth/request-link', '/api/auth/password-login', '/api/auth/verify', '/api/auth/set-password'].includes(url.pathname)) {
      return json({ error: 'Use Access to sign in.' }, 410)
    }
    if (request.method === 'GET' && url.pathname === '/api/auth/config') {
      return json({ mode: 'access', loginUrl: '/cdn-cgi/access/login', logoutUrl: '/cdn-cgi/access/logout' })
    }
  }
  if (request.method === 'GET' && url.pathname === '/api/health') {
    return json({ ok: true, extractor: env.AI_EXTRACTOR })
  }

  if (request.method === 'GET' && url.pathname === '/api/auth/config') {
    return authConfig(env)
  }

  if (request.method === 'POST' && url.pathname === '/api/auth/request-link') {
    return requestLoginLink(request, env, url)
  }

  if (request.method === 'POST' && url.pathname === '/api/auth/password-login') {
    return passwordLogin(request, env)
  }

  if (request.method === 'GET' && url.pathname === '/api/auth/verify') {
    return verifyLogin(env, url)
  }

  if (request.method === 'POST' && url.pathname === '/api/auth/logout') {
    return logout()
  }

  const user = accessUser ?? await currentUser(request, env)
  if (!user) {
    return json({ error: 'Sign in to continue.' }, 401)
  }

  if (request.method === 'GET' && url.pathname === '/api/me') {
    return json({ email: user.email, id: user.id })
  }

  if (url.pathname === '/api/my-card') {
    if (request.method === 'GET') {
      const card = await getPublicCardByUserId(env.DB, user.id)
      return json({ card, origin: canonicalOrigin(env, url) })
    }
    if (request.method === 'PUT') {
      const payload: unknown = await request.json().catch(() => null)
      const validated = validatePublicCardInput(payload)
      if (!validated.ok) return json({ error: validated.error }, 400)
      const card = await savePublicCard(env.DB, user.id, validated.data, user.email)
      return json({ card, origin: canonicalOrigin(env, url) })
    }
  }

  if (request.method === 'POST' && url.pathname === '/api/auth/set-password') {
    return setAccountPassword(request, env, user)
  }

  if (request.method === 'GET' && url.pathname === '/api/contacts') {
    return json({ contacts: sortContactsByName(await listContacts(env.DB, user.id)) })
  }

  if (request.method === 'GET' && url.pathname === '/api/import-activity') {
    return json(await readActivity(env.DB, user.id))
  }

  if (request.method === 'POST' && url.pathname === '/api/contacts') {
    const contact = contactFromJson(await request.json())
    if (contact.sourceImageKey && !(await ownsImageKey(env.DB, user.id, contact.sourceImageKey))) {
      return json({ error: 'Image not found' }, 404)
    }
    return json({ contact: await saveContact(env.DB, contact, user.id) }, 201)
  }

  if (request.method === 'POST' && url.pathname === '/api/contact-drafts') {
    if (!request.headers.get('content-type')?.includes('application/json')) return json({ error: 'Expected JSON.' }, 415)
    if (Number(request.headers.get('content-length')) > 64000) return json({ error: 'Paste a shorter excerpt.' }, 413)
    const payload: unknown = await request.json().catch(() => null)
    const input = isObject(payload) ? text(payload.input) : ''
    if (!input || input.length > 12000) return json({ error: 'Enter between 1 and 12,000 characters.' }, 400)
    if (!(await allowed(rateLimiter(env, 'RL_UPLOAD'), user.id)) || !(await reserveCapture(env.DB, user.id))) {
      return json({ error: 'Capture limit reached. Try again later.' }, 429)
    }
    const contact = await trackImport(env.DB, user.id, publicWebsite(input)?.hostname || 'Pasted text', async () => ({
      value: await captureContact(input, env), detail: 'Contact detected for review',
    }))
    return json({ contact })
  }

  const contactMatch = url.pathname.match(/^\/api\/contacts\/([^/]+)$/)
  if (contactMatch) {
    const id = decodeURIComponent(contactMatch[1])
    if (request.method === 'GET') {
      const contact = await getContact(env.DB, id, user.id)
      return contact ? json({ contact }) : json({ error: 'Contact not found' }, 404)
    }
    if (request.method === 'PUT') {
      const existing = await getContact(env.DB, id, user.id)
      if (!existing) return json({ error: 'Contact not found' }, 404)
      const next = contactFromJson(await request.json(), existing, id)
      if (next.sourceImageKey && !(await ownsImageKey(env.DB, user.id, next.sourceImageKey))) {
        return json({ error: 'Image not found' }, 404)
      }
      return json({ contact: await saveContact(env.DB, next, user.id) })
    }
    if (request.method === 'DELETE') {
      const existing = await getContact(env.DB, id, user.id)
      if (!existing) return json({ deleted: false }, 404)
      const ownedImage = existing?.sourceImageKey ? await ownsImageKey(env.DB, user.id, existing.sourceImageKey) : false
      const deleted = await deleteContact(env.DB, id, user.id)
      if (deleted && existing?.sourceImageKey && ownedImage) {
        await env.CARD_IMAGES.delete(existing.sourceImageKey)
      }
      return json({ deleted })
    }
  }

  if (request.method === 'POST' && url.pathname === '/api/cards/upload') {
    return uploadCard(request, env, user.id)
  }

  if (request.method === 'POST' && url.pathname === '/api/contacts/import') {
    return importContacts(request, env, user.id)
  }

  const imageMatch = url.pathname.match(/^\/api\/images\/(.+)$/)
  if (request.method === 'GET' && imageMatch) {
    return getImage(env, decodeURIComponent(imageMatch[1]), user.id)
  }

  if (request.method === 'GET' && url.pathname === '/api/export.csv') {
    return download(exportContactsCsv(sortContactsByName(await listContacts(env.DB, user.id))), 'text/csv; charset=utf-8', 'cardcap-contacts.csv')
  }

  if (request.method === 'GET' && url.pathname === '/api/export.vcf') {
    return download(exportContactsVcard(sortContactsByName(await listContacts(env.DB, user.id))), 'text/vcard; charset=utf-8', 'cardcap-contacts.vcf')
  }

  if (request.method === 'GET' && url.pathname === '/api/export.json') {
    return download(exportContactsJson(sortContactsByName(await listContacts(env.DB, user.id))), 'application/json; charset=utf-8', 'cardcap-contacts.json')
  }

  if (request.method === 'GET' && url.pathname === '/api/export.icontact.csv') {
    return download(
      exportContactsIContactCsv(sortContactsByName(await listContacts(env.DB, user.id))),
      'text/csv; charset=utf-8',
      'cardcap-icontact.csv',
    )
  }

  if (request.method === 'GET' && url.pathname === '/api/export.html') {
    return download(exportContactsHtml(sortContactsByName(await listContacts(env.DB, user.id))), 'text/html; charset=utf-8', 'cardcap-contacts.html')
  }

  return json({ error: 'Route not found' }, 404)
}

async function uploadCard(request: Request, env: Env, userId: string): Promise<Response> {
  if (!(await allowed(rateLimiter(env, 'RL_UPLOAD'), userId))) {
    return json({ error: 'Slow down a moment — too many uploads at once.' }, 429)
  }
  const usedToday = await countExtractionJobsSince(env.DB, userId, utcDayStartIso())
  if (usedToday >= DAILY_EXTRACTION_LIMIT) {
    return json(
      { error: `Daily limit of ${DAILY_EXTRACTION_LIMIT} cards reached — resets tonight (UTC). Email cody@copperstateit.com if you need more.` },
      429,
    )
  }
  const form = await request.formData()
  const file = form.get('file')
  if (!(file instanceof File)) {
    return json({ error: 'file is required' }, 400)
  }
  if (!file.type.startsWith('image/')) {
    return json({ error: 'file must be an image' }, 400)
  }

  return trackImport(env.DB, userId, file.name || 'Business card', () => processCard(file, env, userId))
}

async function processCard(file: File, env: Env, userId: string) {
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  const bytes = await file.arrayBuffer()
  const key = `cards/${id}-${safeFileName(file.name || 'card.jpeg')}`
  await env.CARD_IMAGES.put(key, bytes, {
    httpMetadata: { contentType: file.type || 'image/jpeg' },
    customMetadata: { originalName: file.name || 'card.jpeg' },
  })

  let extraction: Awaited<ReturnType<typeof extractCard>>
  try {
    extraction = await extractCard({
      fileName: file.name || 'card.jpeg',
      bytes,
      contentType: file.type || 'image/jpeg',
      env,
    })
  } catch {
    await env.CARD_IMAGES.delete(key)
    throw new CaptureError('Unable to extract this card. Please try again.', 502)
  }

  const contact: Contact = {
    id,
    name: extraction.draft.name,
    company: extraction.draft.company,
    role: extraction.draft.role,
    email: extraction.draft.email,
    phones: extraction.draft.phones,
    website: extraction.draft.website,
    address: extraction.draft.address,
    tags: extraction.draft.tags,
    notes: extraction.draft.notes,
    nextStep: 'Review extracted card',
    status: 'Follow up',
    sourceImageKey: key,
    sourceImageUrl: `/api/images/${encodeURIComponent(key)}`,
    extractionConfidence: extraction.draft.confidence,
    needsReview: true,
    createdAt: now,
    updatedAt: now,
  }

  const duplicate = findDuplicateContact(contact, await listContacts(env.DB, userId))
  const contactToSave = duplicate
    ? {
        ...mergeDuplicateContact(duplicate.contact, contact),
        needsReview: duplicate.contact.needsReview,
        nextStep: duplicate.contact.nextStep,
        status: duplicate.contact.status,
      }
    : contact
  const saved = await saveContact(env.DB, withoutImageUrl(contactToSave), userId)

  if (duplicate && duplicate.contact.sourceImageKey && duplicate.contact.sourceImageKey !== key) {
    await env.CARD_IMAGES.delete(key)
  }

  await saveExtractionJob(
    env.DB,
    {
      id: crypto.randomUUID(),
      contactId: saved.id,
      sourceImageKey: saved.sourceImageKey || key,
      status: duplicate ? 'duplicate' : extraction.mode === 'cloudflare' ? 'extracted' : 'mocked',
      rawExtractionJson: JSON.stringify(extraction.raw),
    },
    userId,
  )

  const value = json(
    {
      contact: saved,
      extractionMode: extraction.mode,
      duplicate: duplicate ? { id: duplicate.contact.id, reasons: duplicate.reasons } : null,
    },
    duplicate ? 200 : 201,
  )
  return { value, detail: duplicate ? 'Duplicate merged' : 'Card added for review' }
}

async function importContacts(request: Request, env: Env, userId: string): Promise<Response> {
  const form = await request.formData()
  const file = form.get('file')
  if (!(file instanceof File)) {
    return json({ error: 'file is required' }, 400)
  }

  return trackImport(env.DB, userId, file.name || 'Contacts file', () => processImportFile(file, env, userId))
}

async function processImportFile(file: File, env: Env, userId: string) {
  const parsed = parseContactsImport(file.name || 'contacts.csv', await file.text())
  const now = new Date().toISOString()
  const knownContacts = await listContacts(env.DB, userId)
  const savedContacts: Contact[] = []
  let created = 0
  let merged = 0

  for (const imported of parsed.contacts) {
    const candidate = contactFromImported(imported, now)
    const duplicate = findDuplicateContact(candidate, [...knownContacts, ...savedContacts])
    if (duplicate) {
      const saved = await saveContact(env.DB, withoutImageUrl(mergeDuplicateContact(duplicate.contact, candidate)), userId)
      savedContacts.push(saved)
      merged += 1
      continue
    }

    const saved = await saveContact(env.DB, withoutImageUrl(candidate), userId)
    savedContacts.push(saved)
    created += 1
  }

  const value = json({
    format: parsed.format,
    imported: parsed.contacts.length,
    created,
    merged,
    skipped: Math.max(0, parsed.contacts.length - created - merged),
    contacts: sortContactsByName(savedContacts),
  })
  return { value, detail: `${created} new, ${merged} merged` }
}

async function getImage(env: Env, key: string, userId: string): Promise<Response> {
  if (!(await ownsImageKey(env.DB, userId, key))) return new Response('Not found', { status: 404 })
  const object = await env.CARD_IMAGES.get(key)
  if (!object) return new Response('Not found', { status: 404 })

  const headers = new Headers()
  object.writeHttpMetadata(headers)
  headers.set('etag', object.httpEtag)
  headers.set('cache-control', 'private, no-store')
  headers.set('x-content-type-options', 'nosniff')
  headers.set('content-security-policy', "default-src 'none'; sandbox")
  return new Response(object.body, { headers })
}

function contactFromJson(payload: unknown, existing?: Contact, forcedId?: string): Omit<Contact, 'sourceImageUrl'> {
  const input = isObject(payload) && isObject(payload.contact) ? payload.contact : payload
  const value = isObject(input) ? input : {}
  const now = new Date().toISOString()
  const createdAt = text(value.createdAt) || existing?.createdAt || now
  const source = isObject(value.source) ? value.source : null
  return {
    id: forcedId || text(value.id) || existing?.id || crypto.randomUUID(),
    name: text(value.name),
    company: text(value.company),
    role: text(value.role),
    email: text(value.email),
    phones: stringArray(value.phones),
    website: text(value.website),
    address: text(value.address),
    tags: stringArray(value.tags),
    notes: text(value.notes),
    nextStep: text(value.nextStep),
    status: contactStatus(text(value.status)),
    sourceImageKey: text(value.sourceImageKey) || existing?.sourceImageKey || '',
    source: source ? {
      text: text(source.text).slice(0, 12000),
      url: publicWebsite(text(source.url))?.href || '',
      checkedAt: Number.isFinite(Date.parse(text(source.checkedAt))) ? new Date(text(source.checkedAt)).toISOString() : now,
    } : existing?.source,
    captureSource: existing?.captureSource,
    extractionConfidence: number(value.extractionConfidence, existing?.extractionConfidence || 0),
    needsReview: boolean(value.needsReview, existing?.needsReview || false),
    createdAt,
    updatedAt: now,
  }
}

function withoutImageUrl(contact: Contact): Omit<Contact, 'sourceImageUrl'> {
  return {
    id: contact.id,
    name: contact.name,
    company: contact.company,
    role: contact.role,
    email: contact.email,
    phones: contact.phones,
    website: contact.website,
    address: contact.address,
    tags: contact.tags,
    notes: contact.notes,
    nextStep: contact.nextStep,
    status: contact.status,
    sourceImageKey: contact.sourceImageKey,
    source: contact.source,
    captureSource: contact.captureSource,
    extractionConfidence: contact.extractionConfidence,
    needsReview: contact.needsReview,
    createdAt: contact.createdAt,
    updatedAt: contact.updatedAt,
  }
}

function contactFromImported(imported: ImportedContact, now: string): Contact {
  return {
    id: crypto.randomUUID(),
    name: imported.name,
    company: imported.company,
    role: imported.role,
    email: imported.email,
    phones: imported.phones,
    website: imported.website,
    address: imported.address,
    tags: imported.tags,
    notes: imported.notes,
    nextStep: imported.nextStep,
    status: imported.status,
    sourceImageKey: '',
    sourceImageUrl: '',
    extractionConfidence: 1,
    needsReview: false,
    createdAt: now,
    updatedAt: now,
  }
}

function json(body: JsonObject, status = 200): Response {
  return Response.json(body, {
    status,
    headers: {
      'cache-control': 'no-store',
    },
  })
}

function download(body: string, contentType: string, filename: string): Response {
  return new Response(body, {
    headers: {
      'content-type': contentType,
      'content-disposition': `attachment; filename="${filename}"`,
      'cache-control': 'no-store',
    },
  })
}

function safeFileName(name: string): string {
  return name.replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'card.jpeg'
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map(text).filter(Boolean) : []
}

function number(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function boolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function contactStatus(value: string): ContactStatus {
  if (value === 'Follow up' || value === 'Active' || value === 'Archived') return value
  return 'New'
}

function canonicalOrigin(env: Env, url: URL): string {
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  return (local ? url.origin : envValue(env, 'PUBLIC_ORIGIN') || url.origin).replace(/\/+$/, '')
}

function htmlResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'strict-origin-when-cross-origin',
    },
  })
}

async function routePublicCardPage(request: Request, env: Env, url: URL): Promise<Response | null> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null

  const match = url.pathname.match(/^\/([A-Za-z0-9][A-Za-z0-9-]{0,30}[A-Za-z0-9])(?:\/(contact\.vcf|qr\.svg|qr))?\/?$/)
  if (!match) return null

  const rawSlug = match[1]
  const subroute = match[2] || ''
  const lowerSlug = rawSlug.toLowerCase()
  if (!isValidPublicSlug(lowerSlug)) return null

  if (rawSlug !== lowerSlug) {
    const normalizedPath = subroute ? `/${lowerSlug}/${subroute}` : `/${lowerSlug}`
    return new Response(null, {
      status: 301,
      headers: {
        location: `${url.origin}${normalizedPath}${url.search}`,
        'cache-control': 'public, max-age=3600',
      },
    })
  }

  const origin = canonicalOrigin(env, url)
  const record = await getEnabledPublicCardBySlug(env.DB, lowerSlug)
  if (!record) {
    if (subroute === 'contact.vcf' || subroute === 'qr.svg') {
      return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } })
    }
    return htmlResponse(renderCardNotFoundHtml(origin), 404)
  }

  const { card } = record
  if (subroute === 'contact.vcf') {
    const vcard = buildPublicCardVcard(card, origin)
    return new Response(vcard, {
      headers: {
        'content-type': 'text/vcard; charset=utf-8',
        'content-disposition': `attachment; filename="${card.slug}.vcf"`,
        'cache-control': 'public, max-age=300',
        'x-content-type-options': 'nosniff',
      },
    })
  }

  const src = sanitizeEventTag(url.searchParams.get('src') || '')
  if (subroute === 'qr.svg') {
    const svg = renderCardQrSvg(publicCardUrl(origin, card.slug, src))
    return new Response(svg, {
      headers: {
        'content-type': 'image/svg+xml; charset=utf-8',
        'cache-control': 'public, max-age=300',
        'x-content-type-options': 'nosniff',
      },
    })
  }

  if (subroute === 'qr') {
    return htmlResponse(renderPublicQrHtml(card, { origin, src }), 200)
  }

  const turnstileSiteKey = envValue(env, 'TURNSTILE_SITE_KEY')
  return htmlResponse(renderPublicCardHtml(card, { origin, src, turnstileSiteKey }), 200)
}

async function handlePublicCardConnect(request: Request, env: Env, url: URL, rawSlug: string): Promise<Response> {
  const slug = rawSlug.trim().toLowerCase()
  if (!isValidPublicSlug(slug)) {
    return json({ error: 'Card not found.' }, 404)
  }

  if (Number(request.headers.get('content-length')) > 32000) {
    return json({ error: 'Submission is too large.' }, 413)
  }

  const ip = request.headers.get('CF-Connecting-IP') || 'unknown'
  const limiter = rateLimiter(env, 'RL_CARD_CONNECT')
  const ipAllowed = await allowed(limiter, ip)
  const slugAllowed = await allowed(limiter, `${ip}:${slug}`)
  if (!ipAllowed || !slugAllowed) {
    return json({ error: 'Too many submissions — please wait a minute.' }, 429)
  }

  const payload: unknown = await request.json().catch(() => null)
  if (!isObject(payload)) {
    return json({ error: 'Invalid request payload.' }, 400)
  }

  const honeypot = text(payload.website_url) || text(payload.honeypot)
  if (honeypot) {
    return json({ ok: true })
  }

  const name = text(payload.name).slice(0, 120)
  const email = text(payload.email).toLowerCase().slice(0, 254)
  const phone = text(payload.phone).slice(0, 40)
  const company = text(payload.company).slice(0, 120)
  const notes = text(payload.note ?? payload.notes).slice(0, 2000)
  const src = sanitizeEventTag(text(payload.src))
  const turnstileToken = typeof payload.turnstileToken === 'string' ? payload.turnstileToken : ''

  if (!name) {
    return json({ error: 'Please enter your name.' }, 400)
  }
  if (!email && !phone) {
    return json({ error: 'Please enter an email address or phone number.' }, 400)
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json({ error: 'Please enter a valid email address.' }, 400)
  }

  if (!(await verifyTurnstile(env, turnstileToken, ip === 'unknown' ? '' : ip))) {
    return json({ error: 'Verification failed — please try again.' }, 400)
  }

  const record = await getEnabledPublicCardBySlug(env.DB, slug)
  if (!record) {
    return json({ error: 'Card not found.' }, 404)
  }

  const contact = await createQrCapturedContact(env.DB, record.card.userId, {
    name,
    company,
    email,
    phone,
    notes,
    src,
  })

  if (record.card.notifyOnCapture) {
    const notifyTo = record.ownerEmail || record.card.publicEmail
    if (notifyTo) {
      try {
        await sendQrCaptureNotificationEmail(env, notifyTo, {
          cardSlug: record.card.slug,
          name: contact.name,
          company: contact.company,
          email: contact.email,
          phone: contact.phones[0] || '',
          notes: contact.notes,
          src,
          origin: canonicalOrigin(env, url),
        })
      } catch (error) {
        console.error(
          JSON.stringify({
            level: 'error',
            event: 'qr_capture_email_failed',
            slug: record.card.slug,
            errorType: error instanceof Error ? error.name : 'UnknownError',
          }),
        )
      }
    }
  }

  return json({ ok: true, id: contact.id }, 201)
}
