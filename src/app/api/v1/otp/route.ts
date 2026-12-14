// ============================================================
// POST /api/v1/otp — send a WhatsApp OTP template message only.
//
// Designed for external product integrations that should ONLY be able
// to dispatch OTP verification templates (never free-form text, media,
// or marketing templates).
//
// Auth: API key with the `otp:send` scope.
//
// Body:
//   {
//     "to": "+14155550123",          // required, E.164
//     "otp": "482910",               // required, 1–32 chars (no whitespace/control chars)
//     "template_name": "otp_login",  // required, synced approved OTP template
//     "language": "en_US",           // optional, defaults to matched template's language
//     "name": "Jane Doe"             // optional, names a newly-created contact
//   }
//
// Response (201):
//   { "data": { "message_id", "whatsapp_message_id", "conversation_id",
//               "contact_id", "contact_created" } }
// ============================================================

import { after } from 'next/server';

import { requireApiKey } from '@/lib/auth/api-context';
import { ok, fail, toApiErrorResponse } from '@/lib/api/v1/respond';
import { resolveConversationByPhone } from '@/lib/whatsapp/resolve-conversation';
import {
  sendMessageToConversation,
  SendMessageError,
} from '@/lib/whatsapp/send-message';
import { resolveTemplateRow } from '@/lib/whatsapp/template-body';
import {
  extractTemplateVariables,
  extractVariableIndices,
} from '@/lib/whatsapp/template-validators';
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver';
import type { MessageTemplate } from '@/types';

const MEDIA_HEADER_TYPES = new Set(['image', 'video', 'document']);

/**
 * Validate that a synced template is suitable for OTP delivery:
 * - Must be `APPROVED` (if status is set).
 * - Either `category === 'AUTHENTICATION'`, OR a non-media template that
 *   carries a `COPY_CODE` button or a single body variable (`{{1}}`).
 *   This prevents an `otp:send` key from being used to send static
 *   marketing/promotional broadcasts.
 */
function isOtpTemplateAllowed(template: MessageTemplate): {
  allowed: boolean;
  reason?: string;
} {
  if (template.status && template.status.toUpperCase() !== 'APPROVED') {
    return {
      allowed: false,
      reason: `Template '${template.name}' is not approved (status: ${template.status})`,
    };
  }

  const isAuthCategory =
    template.category?.toUpperCase() === 'AUTHENTICATION';
  if (isAuthCategory) {
    return { allowed: true };
  }

  const headerType = template.header_type?.toLowerCase() ?? '';
  if (MEDIA_HEADER_TYPES.has(headerType)) {
    return {
      allowed: false,
      reason: `Template '${template.name}' has a media header and cannot be used with /api/v1/otp`,
    };
  }

  const bodyVars = extractTemplateVariables(template.body_text ?? '');
  const hasCopyCodeButton = (template.buttons ?? []).some(
    (btn) => btn.type === 'COPY_CODE'
  );

  if (bodyVars.length === 1 || hasCopyCodeButton) {
    return { allowed: true };
  }

  return {
    allowed: false,
    reason: `Template '${template.name}' is not an OTP template (expected AUTHENTICATION category, a single {{1}} body variable, or a COPY_CODE button)`,
  };
}

/**
 * Build structured `templateMessageParams` + positional `templateParams`
 * so the OTP code is automatically injected into the body variable (if
 * present) and any `COPY_CODE` or variable `URL` button.
 */
function buildOtpSendParams(template: MessageTemplate, otp: string) {
  const bodyVars = extractTemplateVariables(template.body_text ?? '');
  const body = bodyVars.length > 0 ? [otp] : undefined;

  const buttonParams: Record<number, string> = {};
  (template.buttons ?? []).forEach((btn, idx) => {
    if (btn.type === 'COPY_CODE') {
      buttonParams[idx] = otp;
    } else if (
      btn.type === 'URL' &&
      extractVariableIndices(btn.url).length > 0
    ) {
      buttonParams[idx] = otp;
    }
  });

  const hasButtonParams = Object.keys(buttonParams).length > 0;
  const templateMessageParams =
    body || hasButtonParams
      ? {
          ...(body ? { body } : {}),
          ...(hasButtonParams ? { buttonParams } : {}),
        }
      : undefined;

  return {
    templateParams: body ?? [],
    templateMessageParams,
  };
}

export async function POST(request: Request) {
  try {
    const ctx = await requireApiKey(request, 'otp:send');

    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body || typeof body !== 'object') {
      return fail('bad_request', 'Request body must be a JSON object', 400);
    }

    const to = typeof body.to === 'string' ? body.to.trim() : '';
    if (!to) {
      return fail('bad_request', "'to' is required", 400);
    }

    const rawOtp =
      typeof body.otp === 'string'
        ? body.otp.trim()
        : typeof body.otp === 'number' && Number.isFinite(body.otp)
          ? String(body.otp)
          : '';
    if (!rawOtp) {
      return fail('bad_request', "'otp' is required", 400);
    }
    if (rawOtp.length > 32 || /[\s\x00-\x1f\x7f]/.test(rawOtp)) {
      return fail(
        'bad_request',
        "'otp' must be 1–32 characters with no whitespace or control characters",
        400
      );
    }

    const templateName =
      typeof body.template_name === 'string' ? body.template_name.trim() : '';
    if (!templateName) {
      return fail('bad_request', "'template_name' is required", 400);
    }

    const language =
      typeof body.language === 'string' && body.language.trim()
        ? body.language.trim()
        : null;

    // Resolve and validate the OTP template BEFORE creating a contact/conversation.
    const resolvedTemplate = await resolveTemplateRow(
      ctx.supabase,
      ctx.accountId,
      templateName,
      language
    );
    if (resolvedTemplate.malformed) {
      return fail(
        'template_malformed',
        'Template row is malformed locally — run "Sync from Meta" in Settings to repair it.',
        500
      );
    }
    if (!resolvedTemplate.row) {
      return fail(
        'not_found',
        `Template '${templateName}' not found. Sync your approved OTP template from Meta first.`,
        404
      );
    }

    const check = isOtpTemplateAllowed(resolvedTemplate.row);
    if (!check.allowed) {
      return fail('bad_request', check.reason!, 400);
    }

    const resolved = await resolveConversationByPhone(
      ctx.supabase,
      ctx.accountId,
      to,
      typeof body.name === 'string' ? body.name : null
    );

    if (resolved.conversationCreated) {
      after(() =>
        dispatchWebhookEvent(
          ctx.supabase,
          ctx.accountId,
          'conversation.created',
          {
            conversation_id: resolved.conversationId,
            contact_id: resolved.contactId,
          }
        )
      );
    }

    const { templateParams, templateMessageParams } = buildOtpSendParams(
      resolvedTemplate.row,
      rawOtp
    );

    const result = await sendMessageToConversation(
      ctx.supabase,
      ctx.accountId,
      {
        conversationId: resolved.conversationId,
        messageType: 'template',
        templateName: resolvedTemplate.row.name,
        templateLanguage: resolvedTemplate.language,
        templateParams,
        templateMessageParams,
      }
    );

    return ok(
      {
        message_id: result.messageId,
        whatsapp_message_id: result.whatsappMessageId,
        conversation_id: resolved.conversationId,
        contact_id: resolved.contactId,
        contact_created: resolved.contactCreated,
      },
      201
    );
  } catch (err) {
    if (err instanceof SendMessageError) {
      return fail(err.code, err.message, err.status);
    }
    return toApiErrorResponse(err);
  }
}
