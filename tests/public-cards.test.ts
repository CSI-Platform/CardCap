import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import worker from '../src/worker/index'
import { createSessionCookieValue } from '../src/worker/session'
import { listContacts } from '../src/worker/repository'
import { validateSlug } from '../src/shared/public-cards'

const SECRET = 'test-session-secret-at-least-32-bytes'
const OWNER_ID = 'email:cody@copperstateit.com'
const OTHER_ID = 'email:other@example.invalid'

function d1MemoryDatabase(): D1Database {
  const sqlite = new DatabaseSync(':memory:')
  return {
    prepare(sql: string) {
      let args: unknown[] = []
      const statement = {
        bind(...values: unknown[]) {
          args = values
          return statement
        },
        async run() {
          const result = sqlite.prepare(sql).run(...(args as []))
          return { meta: { changes: Number(result.changes) } }
        },
        async all() {
          return { results: sqlite.prepare(sql).all(...(args as [])) }
        },
        async first() {
          return sqlite.prepare(sql).get(...(args as [])) ?? null
        },
      }
      return statement
    },
    async batch(statements: Array<{ run(): Promise<unknown> }>) {
      const results = []
      for (const statement of statements) results.push(await statement.run())
      return results
    },
  } as unknown as D1Database
}

function makeEnv(
  db: D1Database,
  options?: { emailShouldThrow?: boolean; rateLimitAllow?: boolean },
) {
  const sentEmails: Array<Record<string, unknown>> = []
  const env = {
    SESSION_SECRET: SECRET,
    PUBLIC_ORIGIN: 'https://card.csi.run',
    SENDER_EMAIL: 'cardcap@notify.copperstateit.com',
    TURNSTILE_SITE_KEY: '0x4AAAAAADix1GoVxjHxnCXP',
    DB: db,
    ASSETS: {
      async fetch(req: Request) {
        return new Response(`SPA:${new URL(req.url).pathname}`, { status: 200 })
      },
    },
    EMAIL: {
      async send(payload: Record<string, unknown>) {
        if (options?.emailShouldThrow) throw new Error('SMTP unavailable')
        sentEmails.push(payload)
        return { messageId: 'msg-123' }
      },
    },
    RL_CARD_CONNECT: {
      async limit() {
        return { success: options?.rateLimitAllow ?? true }
      },
    },
  } as unknown as Env
  return { env, sentEmails }
}

async function handle(request: Request, env: Env): Promise<Response> {
  return worker.fetch(
    request as unknown as Parameters<typeof worker.fetch>[0],
    env,
    { waitUntil() {} } as unknown as ExecutionContext,
  )
}

async function authedRequest(url: string, userId: string, init?: RequestInit): Promise<Request> {
  const cookie = await createSessionCookieValue(userId, SECRET)
  const headers = new Headers(init?.headers)
  headers.set('Cookie', `cardcap_session=${encodeURIComponent(cookie)}`)
  return new Request(url, { ...init, headers })
}

describe('domain redirect and reserved slugs', () => {
  it('301-redirects cc.csi.run to card.csi.run preserving path and query', async () => {
    const db = d1MemoryDatabase()
    const { env } = makeEnv(db)
    const res = await handle(new Request('https://cc.csi.run/cody?src=workuity'), env)
    expect(res.status).toBe(301)
    expect(res.headers.get('location')).toBe('https://card.csi.run/cody?src=workuity')
  })

  it('blocks reserved slugs and invalid slug shapes', () => {
    for (const bad of ['api', 'login', 'logout', 'settings', 'contacts', 'card', 'qr', 'assets', 'health', 'favicon.ico', 'robots.txt', 'a', '-cody', 'cody-']) {
      expect(validateSlug(bad).ok).toBe(false)
    }
    expect(validateSlug('cody')).toEqual({ ok: true, slug: 'cody' })
    expect(validateSlug('cody-lecates')).toEqual({ ok: true, slug: 'cody-lecates' })
  })

  it('routes reserved paths and root to static assets SPA instead of public cards', async () => {
    const db = d1MemoryDatabase()
    const { env } = makeEnv(db)
    const rootRes = await handle(new Request('https://card.csi.run/'), env)
    expect(rootRes.status).toBe(200)
    expect(await rootRes.text()).toBe('SPA:/')

    const settingsRes = await handle(new Request('https://card.csi.run/settings'), env)
    expect(settingsRes.status).toBe(200)
    expect(await settingsRes.text()).toBe('SPA:/settings')
  })
})

describe('public virtual business cards and lead capture', () => {
  it('supports saving a card, rendering card/vcf/qr, and capturing leads into CardCap contacts', async () => {
    const db = d1MemoryDatabase()
    const { env, sentEmails } = makeEnv(db)

    // Save card as Cody
    const saveRes = await handle(
      await authedRequest('https://card.csi.run/api/my-card', OWNER_ID, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          slug: 'cody',
          enabled: true,
          displayName: 'Cody LeCates',
          tagline: 'Idea to Live App in 60 Mins',
          location: 'Chandler, AZ',
          publicEmail: 'cody@copperstateit.com',
          publicPhone: '',
          links: [{ label: 'Portfolio', url: 'https://csi.run' }],
          notifyOnCapture: true,
        }),
      }),
      env,
    )
    expect(saveRes.status).toBe(200)

    // Another user cannot claim the same slug
    const conflictRes = await handle(
      await authedRequest('https://card.csi.run/api/my-card', OTHER_ID, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          slug: 'cody',
          enabled: true,
          displayName: 'Someone Else',
          tagline: '',
          location: '',
          publicEmail: '',
          publicPhone: '',
          links: [],
          notifyOnCapture: false,
        }),
      }),
      env,
    )
    expect(conflictRes.status).toBe(409)

    // Public card HTML
    const cardRes = await handle(new Request('https://card.csi.run/cody?src=workuity'), env)
    expect(cardRes.status).toBe(200)
    const cardHtml = await cardRes.text()
    expect(cardHtml).toContain('Cody LeCates')
    expect(cardHtml).toContain('/cody/contact.vcf')
    expect(cardHtml).toContain('workuity')

    // Uppercase slug normalizes via 301
    const upperRes = await handle(new Request('https://card.csi.run/Cody?src=workuity'), env)
    expect(upperRes.status).toBe(301)
    expect(upperRes.headers.get('location')).toBe('https://card.csi.run/cody?src=workuity')

    // vCard download
    const vcfRes = await handle(new Request('https://card.csi.run/cody/contact.vcf'), env)
    expect(vcfRes.status).toBe(200)
    expect(vcfRes.headers.get('content-type')).toContain('text/vcard')
    const vcf = await vcfRes.text()
    expect(vcf).toContain('BEGIN:VCARD')
    expect(vcf).toContain('FN:Cody LeCates')
    expect(vcf).toContain('https://csi.run/')

    // Full-screen QR page and SVG
    const qrRes = await handle(new Request('https://card.csi.run/cody/qr?src=workuity'), env)
    expect(qrRes.status).toBe(200)
    expect(await qrRes.text()).toContain('<svg')

    const svgRes = await handle(new Request('https://card.csi.run/cody/qr.svg?src=workuity'), env)
    expect(svgRes.status).toBe(200)
    expect(svgRes.headers.get('content-type')).toContain('image/svg+xml')

    // Honeypot silently succeeds without inserting a contact
    const botRes = await handle(
      new Request('https://card.csi.run/api/public/cards/cody/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Bot',
          email: 'bot@spam.invalid',
          website_url: 'https://spam.invalid',
        }),
      }),
      env,
    )
    expect(botRes.status).toBe(200)
    expect(await listContacts(db, OWNER_ID)).toHaveLength(0)

    // Real Swap Info submission
    const connectRes = await handle(
      new Request('https://card.csi.run/api/public/cards/cody/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'CF-Connecting-IP': '203.0.113.10' },
        body: JSON.stringify({
          name: 'Alex Rivera',
          email: 'alex@example.com',
          phone: '480-555-0142',
          company: 'Desert Labs',
          note: 'Met at Workuity',
          src: 'Workuity',
        }),
      }),
      env,
    )
    expect(connectRes.status).toBe(201)
    expect(sentEmails).toHaveLength(1)

    const contacts = await listContacts(db, OWNER_ID)
    expect(contacts).toHaveLength(1)
    expect(contacts[0]).toMatchObject({
      name: 'Alex Rivera',
      company: 'Desert Labs',
      email: 'alex@example.com',
      phones: ['480-555-0142'],
      tags: ['qr-card', 'workuity'],
      status: 'New',
      extractionConfidence: 1,
      needsReview: false,
      captureSource: 'qr_card',
    })
  })

  it('fails open when notification email fails so contact capture still succeeds', async () => {
    const db = d1MemoryDatabase()
    const { env } = makeEnv(db, { emailShouldThrow: true })

    await handle(
      await authedRequest('https://card.csi.run/api/my-card', OWNER_ID, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          slug: 'cody',
          enabled: true,
          displayName: 'Cody LeCates',
          tagline: '',
          location: '',
          publicEmail: 'cody@copperstateit.com',
          publicPhone: '',
          links: [],
          notifyOnCapture: true,
        }),
      }),
      env,
    )

    const res = await handle(
      new Request('https://card.csi.run/api/public/cards/cody/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Jordan Lee', phone: '602-555-0199' }),
      }),
      env,
    )
    expect(res.status).toBe(201)
    expect(await listContacts(db, OWNER_ID)).toHaveLength(1)
  })
})
