export async function sendLoginEmail(env: Env, to: string, link: string): Promise<void> {
  const { messageId } = await env.EMAIL.send({
    from: { name: 'CardCap', email: env.SENDER_EMAIL },
    to,
    subject: 'Your CardCap sign-in link',
    text: `Sign in to CardCap:\n\n${link}\n\nThis link works once and expires in 15 minutes. If you did not request it, ignore this email.`,
    html: `<p>Sign in to CardCap:</p><p><a href="${link}">Open CardCap</a></p><p>This link works once and expires in 15 minutes. If you did not request it, ignore this email.</p>`,
  })
  console.info(JSON.stringify({ event: 'login_email_accepted', messageId }))
}

export async function sendQrCaptureNotificationEmail(
  env: Env,
  to: string,
  input: {
    cardSlug: string
    name: string
    company: string
    email: string
    phone: string
    notes: string
    src: string
    origin: string
  },
): Promise<void> {
  if (!env.EMAIL || typeof env.EMAIL.send !== 'function' || !env.SENDER_EMAIL || !to) return
  const lines = [
    `New QR card swap on ${input.origin}/${input.cardSlug}`,
    '',
    `Name: ${input.name}`,
    ...(input.company ? [`Company: ${input.company}`] : []),
    ...(input.email ? [`Email: ${input.email}`] : []),
    ...(input.phone ? [`Phone: ${input.phone}`] : []),
    ...(input.src ? [`Event / Source: ${input.src}`] : []),
    ...(input.notes ? [`Note: ${input.notes}`] : []),
    '',
    `Open CardCap: ${input.origin}/`,
  ]
  const htmlRows = [
    `<p><strong>${escapeHtml(input.name)}</strong> shared their info via your digital card (<code>/${escapeHtml(input.cardSlug)}</code>).</p>`,
    '<ul>',
    ...(input.company ? [`<li><strong>Company:</strong> ${escapeHtml(input.company)}</li>`] : []),
    ...(input.email ? [`<li><strong>Email:</strong> ${escapeHtml(input.email)}</li>`] : []),
    ...(input.phone ? [`<li><strong>Phone:</strong> ${escapeHtml(input.phone)}</li>`] : []),
    ...(input.src ? [`<li><strong>Source tag:</strong> ${escapeHtml(input.src)}</li>`] : []),
    ...(input.notes ? [`<li><strong>Note:</strong> ${escapeHtml(input.notes)}</li>`] : []),
    '</ul>',
    `<p><a href="${escapeHtml(input.origin)}/">View in CardCap</a></p>`,
  ].join('')

  const { messageId } = await env.EMAIL.send({
    from: { name: 'CardCap', email: env.SENDER_EMAIL },
    to,
    subject: `New QR swap: ${input.name}${input.company ? ` (${input.company})` : ''}`,
    text: lines.join('\n'),
    html: htmlRows,
  })
  console.info(JSON.stringify({ event: 'qr_capture_email_accepted', messageId, slug: input.cardSlug }))
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => {
    const map: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }
    return map[ch] || ch
  })
}
