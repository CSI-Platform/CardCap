export type PublicCardLink = {
  label: string
  url: string
}

export type PublicCard = {
  userId: string
  slug: string
  enabled: boolean
  displayName: string
  tagline: string
  location: string
  publicEmail: string
  publicPhone: string
  links: PublicCardLink[]
  notifyOnCapture: boolean
  createdAt: string
  updatedAt: string
}

export type PublicCardInput = {
  slug: string
  enabled: boolean
  displayName: string
  tagline: string
  location: string
  publicEmail: string
  publicPhone: string
  links: PublicCardLink[]
  notifyOnCapture: boolean
}

export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])$/

export const RESERVED_SLUGS = new Set([
  'api',
  'auth',
  'login',
  'logout',
  'signin',
  'signout',
  'signup',
  'register',
  'app',
  'dashboard',
  'settings',
  'account',
  'profile',
  'contacts',
  'contact',
  'card',
  'cards',
  'my-card',
  'qr',
  'assets',
  'static',
  'brand',
  'fonts',
  'public',
  'health',
  'status',
  'admin',
  'root',
  'system',
  'support',
  'help',
  'about',
  'privacy',
  'terms',
  'legal',
  'cdn-cgi',
  'well-known',
  'favicon',
  'favicon.ico',
  'favicon.svg',
  'icons.svg',
  'robots.txt',
  'sitemap.xml',
  'manifest.json',
  'index.html',
  'sw.js',
  'export',
  'import',
  'upload',
  'images',
  'vcf',
])

export function normalizeSlug(value: string): string {
  return value.trim().toLowerCase()
}

export function validateSlug(value: string): { ok: true; slug: string } | { ok: false; error: string } {
  const slug = normalizeSlug(value)
  if (!slug) {
    return { ok: false, error: 'Choose a URL slug (2-32 lowercase letters, numbers, or hyphens).' }
  }
  if (!SLUG_PATTERN.test(slug)) {
    return { ok: false, error: 'Slug must be 2-32 characters using lowercase letters, numbers, and hyphens (cannot start or end with a hyphen).' }
  }
  if (RESERVED_SLUGS.has(slug)) {
    return { ok: false, error: `The slug "${slug}" is reserved. Please choose another.` }
  }
  return { ok: true, slug }
}

export function isValidPublicSlug(value: string): boolean {
  const slug = normalizeSlug(value)
  return SLUG_PATTERN.test(slug) && !RESERVED_SLUGS.has(slug)
}

export function sanitizeEventTag(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
}

export function publicCardUrl(origin: string, slug: string, src?: string): string {
  const cleanOrigin = origin.replace(/\/+$/, '')
  const cleanSlug = normalizeSlug(slug)
  const cleanSrc = src ? sanitizeEventTag(src) : ''
  const base = `${cleanOrigin}/${encodeURIComponent(cleanSlug)}`
  return cleanSrc ? `${base}?src=${encodeURIComponent(cleanSrc)}` : base
}

export function sanitizeLinkUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (!parsed.hostname || !parsed.hostname.includes('.')) return null
    return parsed.toString()
  } catch {
    return null
  }
}

export function parseLinksJson(raw: string): PublicCardLink[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const links: PublicCardLink[] = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const record = item as Record<string, unknown>
      const label = typeof record.label === 'string' ? record.label.trim().slice(0, 60) : ''
      const url = typeof record.url === 'string' ? sanitizeLinkUrl(record.url) : null
      if (label && url) links.push({ label, url })
      if (links.length >= 12) break
    }
    return links
  } catch {
    return []
  }
}

export function validatePublicCardInput(payload: unknown): { ok: true; data: PublicCardInput } | { ok: false; error: string } {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, error: 'Invalid card payload.' }
  }
  const value = payload as Record<string, unknown>
  const slugResult = validateSlug(typeof value.slug === 'string' ? value.slug : '')
  if (!slugResult.ok) return slugResult

  const displayName = typeof value.displayName === 'string' ? value.displayName.trim().slice(0, 80) : ''
  if (!displayName) {
    return { ok: false, error: 'Display name is required.' }
  }

  const tagline = typeof value.tagline === 'string' ? value.tagline.trim().slice(0, 160) : ''
  const location = typeof value.location === 'string' ? value.location.trim().slice(0, 100) : ''
  const publicEmail = typeof value.publicEmail === 'string' ? value.publicEmail.trim().slice(0, 254) : ''
  const publicPhone = typeof value.publicPhone === 'string' ? value.publicPhone.trim().slice(0, 40) : ''

  if (publicEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(publicEmail)) {
    return { ok: false, error: 'Enter a valid public email address or leave it blank.' }
  }

  const rawLinks = Array.isArray(value.links) ? value.links : []
  const links: PublicCardLink[] = []
  for (const item of rawLinks) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const record = item as Record<string, unknown>
    const label = typeof record.label === 'string' ? record.label.trim().slice(0, 60) : ''
    const rawUrl = typeof record.url === 'string' ? record.url.trim() : ''
    if (!label && !rawUrl) continue
    if (!label) return { ok: false, error: 'Each link needs a label.' }
    const url = sanitizeLinkUrl(rawUrl)
    if (!url) return { ok: false, error: `Enter a valid http(s) URL for "${label}".` }
    links.push({ label, url })
    if (links.length >= 12) break
  }

  const enabled = typeof value.enabled === 'boolean' ? value.enabled : true
  const notifyOnCapture = typeof value.notifyOnCapture === 'boolean' ? value.notifyOnCapture : true

  return {
    ok: true,
    data: {
      slug: slugResult.slug,
      enabled,
      displayName,
      tagline,
      location,
      publicEmail,
      publicPhone,
      links,
      notifyOnCapture,
    },
  }
}

function escapeVcard(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;')
}

export function buildPublicCardVcard(card: PublicCard, origin: string): string {
  const fullName = card.displayName.trim() || card.slug
  const parts = fullName.split(/\s+/).filter(Boolean)
  const firstName = parts[0] || fullName
  const lastName = parts.length > 1 ? parts.slice(1).join(' ') : ''
  const cardUrl = publicCardUrl(origin, card.slug)

  const lines = [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `N:${escapeVcard(lastName)};${escapeVcard(firstName)};;;`,
    `FN:${escapeVcard(fullName)}`,
  ]
  if (card.tagline) lines.push(`TITLE:${escapeVcard(card.tagline)}`)
  if (card.publicPhone) lines.push(`TEL;TYPE=CELL,VOICE:${escapeVcard(card.publicPhone)}`)
  if (card.publicEmail) lines.push(`EMAIL;TYPE=INTERNET,WORK:${escapeVcard(card.publicEmail)}`)
  if (card.location) lines.push(`ADR;TYPE=WORK:;;;${escapeVcard(card.location)};;;`)

  lines.push(`item1.URL:${escapeVcard(cardUrl)}`)
  lines.push('item1.X-ABLabel:Digital Card')

  card.links.forEach((link, index) => {
    const idx = index + 2
    lines.push(`item${idx}.URL:${escapeVcard(link.url)}`)
    lines.push(`item${idx}.X-ABLabel:${escapeVcard(link.label)}`)
  })

  if (card.tagline) {
    lines.push(`NOTE:${escapeVcard(`${card.tagline}\n${cardUrl}`)}`)
  } else {
    lines.push(`NOTE:${escapeVcard(cardUrl)}`)
  }

  lines.push('END:VCARD')
  return `${lines.join('\r\n')}\r\n`
}
