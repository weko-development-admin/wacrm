import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { hasMinRole, type AccountRole } from '@/lib/auth/roles'
import type { SupabaseClient } from '@supabase/supabase-js'
import { requireApiKey } from '@/lib/auth/api-context'
import { toApiErrorResponse } from '@/lib/api/v1/respond'
import { getT } from '@/lib/i18n/translate'
import { parseMediaObject } from '@/lib/storage/media-ref'
import {
  accountOwnsMedia,
  adminMediaAccessDeps,
  UI_MEDIA_URL_TTL_SECONDS,
} from '@/lib/storage/media-access'

const t = getT('Api')

const REDIRECT_CACHE_SECONDS = Math.floor(UI_MEDIA_URL_TTL_SECONDS / 3)

function notFound(): NextResponse {
  return NextResponse.json({ error: t('media.notFound') }, { status: 404 })
}

async function callerContext(
  request: Request,
): Promise<
  | {
      accountId: string
      userId?: string
      role?: AccountRole
      supabase?: SupabaseClient
    }
  | { response: NextResponse }
> {
  if (request.headers.get('authorization')) {
    try {
      const ctx = await requireApiKey(request, 'messages:read')
      return { accountId: ctx.accountId }
    } catch (err) {
      return { response: toApiErrorResponse(err) }
    }
  }
  try {
    const ctx = await getCurrentAccount()
    return {
      accountId: ctx.accountId,
      userId: ctx.userId,
      role: ctx.role,
      supabase: ctx.supabase,
    }
  } catch (err) {
    return { response: toErrorResponse(err) }
  }
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ bucket: string; path: string[] }> },
) {
  const { bucket, path } = await params

  const caller = await callerContext(request)
  if ('response' in caller) return caller.response

  const ref = parseMediaObject(bucket, path ?? [])
  if (!ref) return notFound()

  if (!(await accountOwnsMedia(ref.owner, caller.accountId, adminMediaAccessDeps))) {
    return notFound()
  }

  // Non-admin session users (agents/viewers) may only read chat-media
  // attachments belonging to conversations they can access (or files they
  // uploaded themselves before the message row was persisted).
  if (
    ref.bucket === 'chat-media' &&
    caller.supabase &&
    caller.role &&
    !hasMinRole(caller.role, 'admin') &&
    !(ref.owner.kind === 'user' && ref.owner.id === caller.userId)
  ) {
    const { data: msg } = await caller.supabase
      .from('messages')
      .select('id')
      .eq('media_url', `/api/media/${ref.bucket}/${ref.path}`)
      .limit(1)
      .maybeSingle()
    if (!msg) return notFound()
  }

  const signed = await adminMediaAccessDeps.signObject(
    ref.bucket,
    ref.path,
    UI_MEDIA_URL_TTL_SECONDS,
  )
  if (!signed) return notFound()

  const response = NextResponse.redirect(signed, 302)
  response.headers.set('Cache-Control', `private, max-age=${REDIRECT_CACHE_SECONDS}`)
  response.headers.set('Referrer-Policy', 'no-referrer')
  return response
}
