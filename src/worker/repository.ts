import type { Contact, ContactStatus } from '../shared/types'
import { normalizeContactTextFields } from '../shared/contact-normalization'
import { DAILY_EXTRACTION_LIMIT, utcDayStartIso } from '../shared/quota'
import { parseLinksJson, type PublicCard, type PublicCardInput } from '../shared/public-cards'

const LOCAL_USER_ID = 'local-user'

type ContactRow = {
  id: string
  user_id: string
  name: string
  company: string
  role: string
  email: string
  phones_json: string
  website: string
  address: string
  tags_json: string
  notes: string
  next_step: string
  status: string
  source_image_key: string
  capture_source: string
  extraction_confidence: number
  needs_review: number
  created_at: string
  updated_at: string
}

type TableInfoRow = {
  name: string
}

export type UserAuth = {
  id: string
  email: string
  passwordHash: string
}

export type ContactWrite = Omit<Contact, 'sourceImageUrl'>

export async function ensureSchema(db: D1Database): Promise<void> {
  await db
    .batch([
      db.prepare(
        `CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          email TEXT NOT NULL,
          name TEXT NOT NULL,
          auth_provider TEXT NOT NULL DEFAULT 'local',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )`,
      ),
      db.prepare(
        `CREATE TABLE IF NOT EXISTS user_passwords (
          user_id TEXT PRIMARY KEY,
          password_hash TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (user_id) REFERENCES users(id)
        )`,
      ),
      db.prepare(
        `CREATE TABLE IF NOT EXISTS contacts (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          name TEXT NOT NULL DEFAULT '',
          company TEXT NOT NULL DEFAULT '',
          role TEXT NOT NULL DEFAULT '',
          email TEXT NOT NULL DEFAULT '',
          phones_json TEXT NOT NULL DEFAULT '[]',
          website TEXT NOT NULL DEFAULT '',
          address TEXT NOT NULL DEFAULT '',
          tags_json TEXT NOT NULL DEFAULT '[]',
          notes TEXT NOT NULL DEFAULT '',
          next_step TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'New',
          source_image_key TEXT NOT NULL DEFAULT '',
          extraction_confidence REAL NOT NULL DEFAULT 0,
          needs_review INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )`,
      ),
      db.prepare(
        `CREATE TABLE IF NOT EXISTS extraction_jobs (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          contact_id TEXT NOT NULL,
          source_image_key TEXT NOT NULL,
          status TEXT NOT NULL,
          error TEXT NOT NULL DEFAULT '',
          raw_extraction_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )`,
      ),
      db.prepare(
        `CREATE TABLE IF NOT EXISTS contact_sources (
          contact_id TEXT PRIMARY KEY REFERENCES contacts(id) ON DELETE CASCADE, capture_source TEXT NOT NULL
        )`,
      ),
      db.prepare(
        `CREATE TABLE IF NOT EXISTS capture_usage (
          user_id TEXT NOT NULL, day TEXT NOT NULL, attempts INTEGER NOT NULL, PRIMARY KEY (user_id, day)
        )`,
      ),
      db.prepare(
        `CREATE TABLE IF NOT EXISTS import_activity (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), label TEXT NOT NULL,
          state TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', started_at TEXT NOT NULL
        )`,
      ),
      db.prepare('CREATE INDEX IF NOT EXISTS idx_import_activity_user_time ON import_activity(user_id, started_at DESC)'),
      db.prepare(
        `CREATE TABLE IF NOT EXISTS login_tokens (
          token_hash TEXT PRIMARY KEY,
          email TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          used_at TEXT NOT NULL DEFAULT ''
        )`,
      ),
      db.prepare(
        `CREATE TABLE IF NOT EXISTS public_cards (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          slug TEXT NOT NULL UNIQUE,
          enabled INTEGER NOT NULL DEFAULT 1,
          display_name TEXT NOT NULL DEFAULT '',
          tagline TEXT NOT NULL DEFAULT '',
          location TEXT NOT NULL DEFAULT '',
          public_email TEXT NOT NULL DEFAULT '',
          public_phone TEXT NOT NULL DEFAULT '',
          links_json TEXT NOT NULL DEFAULT '[]',
          notify_on_capture INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )`,
      ),
      db.prepare('CREATE UNIQUE INDEX IF NOT EXISTS idx_public_cards_slug_lower ON public_cards(lower(slug))'),
    ])
    .catch((error: unknown) => {
      throw new Error(`Failed to ensure D1 schema: ${String(error)}`)
    })

  await addColumnIfMissing(db, 'contacts', 'needs_review', 'INTEGER NOT NULL DEFAULT 0')
  await db
    .prepare(
      `UPDATE contacts
       SET needs_review = 1
       WHERE needs_review = 0
         AND (
           lower(next_step) LIKE '%review%'
           OR (name = '' AND company = '')
           OR (status = 'Follow up' AND extraction_confidence < 0.9)
         )`,
    )
    .run()

  const now = new Date().toISOString()
  await ensureUser(db, LOCAL_USER_ID, 'local@cardcap.dev', 'Local User', 'local', now)
}

export function localUserId(): string {
  return LOCAL_USER_ID
}

export async function listContacts(db: D1Database, userId = LOCAL_USER_ID): Promise<Contact[]> {
  await ensureSchema(db)
  const result = await db
    .prepare('SELECT * FROM contacts LEFT JOIN contact_sources ON contact_id = id WHERE user_id = ? ORDER BY updated_at DESC')
    .bind(userId)
    .all<ContactRow>()
  return (result.results || []).map(rowToContact)
}

export async function getContact(db: D1Database, id: string, userId = LOCAL_USER_ID): Promise<Contact | null> {
  await ensureSchema(db)
  const row = await db
    .prepare('SELECT * FROM contacts LEFT JOIN contact_sources ON contact_id = id WHERE id = ? AND user_id = ?')
    .bind(id, userId)
    .first<ContactRow>()
  return row ? rowToContact(row) : null
}

export class ContactConflictError extends Error {
  constructor() {
    super('Contact id is not available')
    this.name = 'ContactConflictError'
  }
}

export async function ownsImageKey(db: D1Database, userId: string, key: string): Promise<boolean> {
  await ensureSchema(db)
  const row = await db
    .prepare('SELECT 1 AS found FROM extraction_jobs WHERE user_id = ? AND source_image_key = ? LIMIT 1')
    .bind(userId, key)
    .first<{ found: number }>()
  return Boolean(row)
}

export async function saveContact(db: D1Database, contact: ContactWrite, userId = LOCAL_USER_ID): Promise<Contact> {
  await ensureSchema(db)
  await ensureUser(db, userId)
  const normalizedContact = normalizeContactTextFields(contact)
  const write = db
    .prepare(
      `INSERT INTO contacts (
        id, user_id, name, company, role, email, phones_json, website, address,
        tags_json, notes, next_step, status, source_image_key,
        extraction_confidence, needs_review, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        company = excluded.company,
        role = excluded.role,
        email = excluded.email,
        phones_json = excluded.phones_json,
        website = excluded.website,
        address = excluded.address,
        tags_json = excluded.tags_json,
        notes = excluded.notes,
        next_step = excluded.next_step,
        status = excluded.status,
        source_image_key = excluded.source_image_key,
        extraction_confidence = excluded.extraction_confidence,
        needs_review = excluded.needs_review,
        updated_at = excluded.updated_at
      WHERE contacts.user_id = excluded.user_id`,
    )
    .bind(
      normalizedContact.id,
      userId,
      normalizedContact.name,
      normalizedContact.company,
      normalizedContact.role,
      normalizedContact.email,
      JSON.stringify(normalizedContact.phones),
      normalizedContact.website,
      normalizedContact.address,
      JSON.stringify(normalizedContact.tags),
      normalizedContact.notes,
      normalizedContact.nextStep,
      normalizedContact.status,
      normalizedContact.sourceImageKey,
      normalizedContact.extractionConfidence,
      normalizedContact.needsReview ? 1 : 0,
      normalizedContact.createdAt,
      normalizedContact.updatedAt,
    )
  const source = normalizedContact.source
  const result = source ? (await db.batch([
    write,
    db.prepare(`INSERT INTO contact_sources(contact_id, capture_source)
      SELECT id, ? FROM contacts WHERE id = ? AND user_id = ?
      ON CONFLICT(contact_id) DO UPDATE SET capture_source = excluded.capture_source`)
      .bind(JSON.stringify(source), normalizedContact.id, userId),
  ]))[0] : await write.run()
  if (result.meta.changes === 0) throw new ContactConflictError()
  return { ...normalizedContact, sourceImageUrl: imageUrl(normalizedContact.sourceImageKey) }
}

export async function deleteContact(db: D1Database, id: string, userId = LOCAL_USER_ID): Promise<boolean> {
  await ensureSchema(db)
  const result = await db
    .batch([
      db.prepare('DELETE FROM extraction_jobs WHERE contact_id = ? AND user_id = ?').bind(id, userId),
      db.prepare('DELETE FROM contacts WHERE id = ? AND user_id = ?').bind(id, userId),
    ])
    .then((results) => results[1])
  return result.meta.changes > 0
}

export async function saveExtractionJob(
  db: D1Database,
  input: {
    id: string
    contactId: string
    sourceImageKey: string
    status: string
    error?: string
    rawExtractionJson: string
  },
  userId = LOCAL_USER_ID,
): Promise<void> {
  await ensureSchema(db)
  const now = new Date().toISOString()
  await ensureUser(db, userId, undefined, undefined, undefined, now)
  await db
    .prepare(
      `INSERT INTO extraction_jobs (
        id, user_id, contact_id, source_image_key, status, error, raw_extraction_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      input.id,
      userId,
      input.contactId,
      input.sourceImageKey,
      input.status,
      input.error || '',
      input.rawExtractionJson,
      now,
      now,
    )
    .run()
}

export function rowToContact(row: ContactRow): Contact {
  const captureInfo = parseCaptureSource(row.capture_source)
  return normalizeContactTextFields({
    id: row.id,
    name: row.name,
    company: row.company,
    role: row.role,
    email: row.email,
    phones: readJsonArray(row.phones_json),
    website: row.website,
    address: row.address,
    tags: readJsonArray(row.tags_json),
    notes: row.notes,
    nextStep: row.next_step,
    status: status(row.status),
    sourceImageKey: row.source_image_key,
    sourceImageUrl: imageUrl(row.source_image_key),
    ...captureInfo,
    extractionConfidence: row.extraction_confidence,
    needsReview: Boolean(row.needs_review),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  })
}

function parseCaptureSource(raw: string | null | undefined): { source?: Contact['source']; captureSource?: string } {
  if (!raw) return {}
  if (raw === 'qr_card') return { captureSource: 'qr_card' }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { source: parsed as Contact['source'] }
    }
  } catch {
    // Plain-string capture source marker (e.g. qr_card)
  }
  return { captureSource: raw }
}

async function addColumnIfMissing(db: D1Database, tableName: string, columnName: string, definition: string): Promise<void> {
  const info = await db.prepare(`PRAGMA table_info(${tableName})`).all<TableInfoRow>()
  const hasColumn = (info.results || []).some((row) => row.name === columnName)
  if (!hasColumn) {
    await db.prepare(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`).run()
  }
}

async function ensureUser(
  db: D1Database,
  userId: string,
  email = `${userId}@cardcap.local`,
  name = userId,
  authProvider = userId === LOCAL_USER_ID ? 'local' : 'beta',
  now = new Date().toISOString(),
): Promise<void> {
  await db
    .prepare(
      `INSERT OR IGNORE INTO users (id, email, name, auth_provider, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(userId, email, name, authProvider, now, now)
    .run()
}

export async function getUserByEmail(db: D1Database, email: string): Promise<UserAuth | null> {
  await ensureSchema(db)
  const row = await db
    .prepare(
      `SELECT users.id, users.email, COALESCE(user_passwords.password_hash, '') AS password_hash
       FROM users
       LEFT JOIN user_passwords ON user_passwords.user_id = users.id
       WHERE lower(users.email) = lower(?)
       LIMIT 1`,
    )
    .bind(email)
    .first<{ id: string; email: string; password_hash: string }>()
  return row ? { id: row.id, email: row.email, passwordHash: row.password_hash } : null
}

export async function setUserPasswordHash(db: D1Database, userId: string, passwordHash: string, email?: string): Promise<void> {
  await ensureSchema(db)
  const now = new Date().toISOString()
  await ensureUser(db, userId, email || emailFromUserId(userId) || `${userId}@cardcap.local`, email || userId, 'password', now)
  await db.batch([
    db.prepare('UPDATE users SET auth_provider = ?, updated_at = ? WHERE id = ?').bind('password', now, userId),
    db
      .prepare(
        `INSERT INTO user_passwords (user_id, password_hash, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           password_hash = excluded.password_hash,
           updated_at = excluded.updated_at`,
      )
      .bind(userId, passwordHash, now),
  ])
}

function readJsonArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

function status(value: string): ContactStatus {
  if (value === 'Follow up' || value === 'Active' || value === 'Archived') return value
  return 'New'
}

function imageUrl(key: string): string {
  return key ? `/api/images/${encodeURIComponent(key)}` : ''
}

export async function upsertUser(db: D1Database, userId: string, email: string, authProvider: string): Promise<void> {
  await ensureSchema(db)
  const now = new Date().toISOString()
  await ensureUser(db, userId, email, email, authProvider, now)
}

export async function magicLinkUser(db: D1Database, email: string): Promise<{ id: string; email: string } | null> {
  await ensureSchema(db)
  const normalized = email.trim().toLowerCase()
  const now = new Date().toISOString()
  // Preserve Access and older opaque owner IDs; never create a duplicate by email.
  await db.prepare(`INSERT OR IGNORE INTO users (id,email,name,auth_provider,created_at,updated_at)
    SELECT ?, ?, ?, 'magic-link', ?, ? WHERE NOT EXISTS (SELECT 1 FROM users WHERE lower(trim(email)) = ?)`)
    .bind(`email:${normalized}`, normalized, normalized, now, now, normalized).run()
  const rows = await db.prepare('SELECT id,email FROM users WHERE lower(trim(email)) = ? LIMIT 2')
    .bind(normalized).all<{ id: string; email: string }>()
  return rows.results.length === 1 ? rows.results[0] : null
}

function emailFromUserId(userId: string): string {
  return userId.startsWith('email:') ? userId.slice('email:'.length) : ''
}

export async function countExtractionJobsSince(db: D1Database, userId: string, sinceIso: string): Promise<number> {
  await ensureSchema(db)
  const row = await db
    .prepare(`SELECT COUNT(*) + COALESCE((SELECT attempts FROM capture_usage WHERE user_id = ? AND day = ?), 0)
      AS total FROM extraction_jobs WHERE user_id = ? AND created_at >= ?`)
    .bind(userId, sinceIso, userId, sinceIso)
    .first<{ total: number }>()
  return row?.total ?? 0
}

export async function reserveCapture(db: D1Database, userId: string): Promise<boolean> {
  await ensureSchema(db)
  const day = utcDayStartIso()
  const result = await db.prepare(`INSERT INTO capture_usage(user_id, day, attempts)
    SELECT ?1, ?2, 1 WHERE
      (SELECT COUNT(*) FROM extraction_jobs WHERE user_id = ?1 AND created_at >= ?2)
      + COALESCE((SELECT attempts FROM capture_usage WHERE user_id = ?1 AND day = ?2), 0) < ?3
    ON CONFLICT(user_id, day) DO UPDATE SET attempts = attempts + 1`)
    .bind(userId, day, DAILY_EXTRACTION_LIMIT).run()
  return result.meta.changes === 1
}

export async function createLoginToken(db: D1Database, tokenHash: string, email: string, expiresAt: string): Promise<void> {
  await ensureSchema(db)
  await db
    .prepare('INSERT INTO login_tokens (token_hash, email, expires_at) VALUES (?, ?, ?)')
    .bind(tokenHash, email, expiresAt)
    .run()
}

export async function consumeLoginToken(db: D1Database, tokenHash: string, now = new Date()): Promise<string | null> {
  await ensureSchema(db)
  const row = await db
    .prepare('SELECT email, expires_at, used_at FROM login_tokens WHERE token_hash = ?')
    .bind(tokenHash)
    .first<{ email: string; expires_at: string; used_at: string }>()
  if (!row || row.used_at || row.expires_at <= now.toISOString()) return null
  await db
    .prepare('UPDATE login_tokens SET used_at = ? WHERE token_hash = ?')
    .bind(now.toISOString(), tokenHash)
    .run()
  return row.email
}

type PublicCardRow = {
  user_id: string
  slug: string
  enabled: number
  display_name: string
  tagline: string
  location: string
  public_email: string
  public_phone: string
  links_json: string
  notify_on_capture: number
  created_at: string
  updated_at: string
  owner_email?: string
}

export class SlugConflictError extends Error {
  constructor() {
    super('That URL slug is already taken.')
    this.name = 'SlugConflictError'
  }
}

function rowToPublicCard(row: PublicCardRow): PublicCard {
  return {
    userId: row.user_id,
    slug: row.slug,
    enabled: Boolean(row.enabled),
    displayName: row.display_name,
    tagline: row.tagline,
    location: row.location,
    publicEmail: row.public_email,
    publicPhone: row.public_phone,
    links: parseLinksJson(row.links_json),
    notifyOnCapture: Boolean(row.notify_on_capture),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export async function getPublicCardByUserId(db: D1Database, userId: string): Promise<PublicCard | null> {
  await ensureSchema(db)
  const row = await db
    .prepare('SELECT * FROM public_cards WHERE user_id = ? LIMIT 1')
    .bind(userId)
    .first<PublicCardRow>()
  return row ? rowToPublicCard(row) : null
}

export async function getEnabledPublicCardBySlug(
  db: D1Database,
  slug: string,
): Promise<{ card: PublicCard; ownerEmail: string } | null> {
  await ensureSchema(db)
  const row = await db
    .prepare(
      `SELECT public_cards.*, COALESCE(users.email, '') AS owner_email
       FROM public_cards
       LEFT JOIN users ON users.id = public_cards.user_id
       WHERE lower(public_cards.slug) = lower(?) AND public_cards.enabled = 1
       LIMIT 1`,
    )
    .bind(slug)
    .first<PublicCardRow>()
  if (!row) return null
  return {
    card: rowToPublicCard(row),
    ownerEmail: row.owner_email || emailFromUserId(row.user_id),
  }
}

export async function savePublicCard(db: D1Database, userId: string, input: PublicCardInput, userEmail?: string): Promise<PublicCard> {
  await ensureSchema(db)
  const now = new Date().toISOString()
  await ensureUser(db, userId, userEmail || emailFromUserId(userId) || `${userId}@cardcap.local`, userEmail || userId, 'beta', now)

  const taken = await db
    .prepare('SELECT user_id FROM public_cards WHERE lower(slug) = lower(?) AND user_id != ? LIMIT 1')
    .bind(input.slug, userId)
    .first<{ user_id: string }>()
  if (taken) {
    throw new SlugConflictError()
  }

  const existing = await db
    .prepare('SELECT created_at FROM public_cards WHERE user_id = ? LIMIT 1')
    .bind(userId)
    .first<{ created_at: string }>()
  const createdAt = existing?.created_at || now

  try {
    await db
      .prepare(
        `INSERT INTO public_cards (
          user_id, slug, enabled, display_name, tagline, location,
          public_email, public_phone, links_json, notify_on_capture, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          slug = excluded.slug,
          enabled = excluded.enabled,
          display_name = excluded.display_name,
          tagline = excluded.tagline,
          location = excluded.location,
          public_email = excluded.public_email,
          public_phone = excluded.public_phone,
          links_json = excluded.links_json,
          notify_on_capture = excluded.notify_on_capture,
          updated_at = excluded.updated_at`,
      )
      .bind(
        userId,
        input.slug,
        input.enabled ? 1 : 0,
        input.displayName,
        input.tagline,
        input.location,
        input.publicEmail,
        input.publicPhone,
        JSON.stringify(input.links),
        input.notifyOnCapture ? 1 : 0,
        createdAt,
        now,
      )
      .run()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes('UNIQUE') || message.includes('unique')) {
      throw new SlugConflictError()
    }
    throw error
  }

  return {
    userId,
    slug: input.slug,
    enabled: input.enabled,
    displayName: input.displayName,
    tagline: input.tagline,
    location: input.location,
    publicEmail: input.publicEmail,
    publicPhone: input.publicPhone,
    links: input.links,
    notifyOnCapture: input.notifyOnCapture,
    createdAt,
    updatedAt: now,
  }
}

export async function createQrCapturedContact(
  db: D1Database,
  userId: string,
  input: {
    name: string
    company: string
    email: string
    phone: string
    notes: string
    src: string
  },
): Promise<Contact> {
  await ensureSchema(db)
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  const phones = input.phone ? [input.phone] : []
  const tags = Array.from(new Set(['qr-card', ...(input.src ? [input.src] : [])]))
  const normalized = normalizeContactTextFields({
    id,
    name: input.name,
    company: input.company,
    role: '',
    email: input.email,
    phones,
    website: '',
    address: '',
    tags,
    notes: input.notes,
    nextStep: '',
    status: 'New' as ContactStatus,
    sourceImageKey: '',
    sourceImageUrl: '',
    captureSource: 'qr_card',
    extractionConfidence: 1,
    needsReview: false,
    createdAt: now,
    updatedAt: now,
  })

  await db.batch([
    db
      .prepare(
        `INSERT INTO contacts (
          id, user_id, name, company, role, email, phones_json, website, address,
          tags_json, notes, next_step, status, source_image_key,
          extraction_confidence, needs_review, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        normalized.id,
        userId,
        normalized.name,
        normalized.company,
        normalized.role,
        normalized.email,
        JSON.stringify(normalized.phones),
        normalized.website,
        normalized.address,
        JSON.stringify(normalized.tags),
        normalized.notes,
        normalized.nextStep,
        normalized.status,
        normalized.sourceImageKey,
        normalized.extractionConfidence,
        0,
        normalized.createdAt,
        normalized.updatedAt,
      ),
    db
      .prepare('INSERT INTO contact_sources (contact_id, capture_source) VALUES (?, ?)')
      .bind(normalized.id, 'qr_card'),
    db
      .prepare("INSERT INTO import_activity (id, user_id, label, state, detail, started_at) VALUES (?, ?, ?, 'complete', ?, ?)")
      .bind(
        `qr-${normalized.id}`,
        userId,
        input.src ? `QR card swap (${input.src})` : 'QR card swap',
        normalized.name || normalized.email || normalized.phones[0] || 'Contact captured',
        now,
      ),
  ])

  return normalized
}
