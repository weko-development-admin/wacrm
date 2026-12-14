import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  afterCallbacks: [] as Array<() => unknown>,
  requireApiKey: vi.fn(),
  resolveTemplateRow: vi.fn(),
  resolveConversationByPhone: vi.fn(),
  sendMessageToConversation: vi.fn(),
  dispatchWebhookEvent: vi.fn(),
  supabase: { __client: true },
}));

vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (callback: () => unknown) => {
    mocks.afterCallbacks.push(callback);
  },
}));

vi.mock('@/lib/auth/api-context', () => ({
  requireApiKey: mocks.requireApiKey,
}));

vi.mock('@/lib/whatsapp/template-body', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/whatsapp/template-body')>()),
  resolveTemplateRow: mocks.resolveTemplateRow,
}));

vi.mock('@/lib/whatsapp/resolve-conversation', () => ({
  resolveConversationByPhone: mocks.resolveConversationByPhone,
}));

vi.mock('@/lib/whatsapp/send-message', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/whatsapp/send-message')>()),
  sendMessageToConversation: mocks.sendMessageToConversation,
}));

vi.mock('@/lib/webhooks/deliver', () => ({
  dispatchWebhookEvent: mocks.dispatchWebhookEvent,
}));

import { SendMessageError } from '@/lib/whatsapp/send-message';
import { POST } from './route';

function makeRequest(body: unknown) {
  return new Request('https://x.test/api/v1/otp', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  mocks.afterCallbacks = [];
  mocks.requireApiKey.mockReset();
  mocks.resolveTemplateRow.mockReset();
  mocks.resolveConversationByPhone.mockReset();
  mocks.sendMessageToConversation.mockReset();
  mocks.dispatchWebhookEvent.mockReset();

  mocks.requireApiKey.mockResolvedValue({
    supabase: mocks.supabase,
    accountId: 'account-1',
  });
  mocks.resolveConversationByPhone.mockResolvedValue({
    conversationId: 'cv1',
    contactId: 'c1',
    contactCreated: false,
    conversationCreated: false,
  });
  mocks.sendMessageToConversation.mockResolvedValue({
    messageId: 'm1',
    whatsappMessageId: 'wamid.otp1',
  });
});

describe('POST /api/v1/otp', () => {
  it('requires the otp:send scope', async () => {
    mocks.resolveTemplateRow.mockResolvedValue({
      row: {
        id: 't1',
        name: 'otp_login',
        language: 'en_US',
        category: 'AUTHENTICATION',
        status: 'APPROVED',
        body_text: 'Your code is {{1}}',
        buttons: [{ type: 'COPY_CODE', text: 'Copy code', example: '123456' }],
      },
      malformed: false,
      language: 'en_US',
    });

    const req = makeRequest({
      to: '+14155550123',
      otp: '482910',
      template_name: 'otp_login',
    });
    const res = await POST(req);
    expect(res.status).toBe(201);
    expect(mocks.requireApiKey).toHaveBeenCalledWith(req, 'otp:send');
  });

  it('injects otp into both body and COPY_CODE button params', async () => {
    mocks.resolveTemplateRow.mockResolvedValue({
      row: {
        id: 't1',
        name: 'otp_login',
        language: 'en_US',
        category: 'AUTHENTICATION',
        status: 'APPROVED',
        body_text: 'Your verification code is {{1}}',
        buttons: [{ type: 'COPY_CODE', text: 'Copy code', example: '000000' }],
      },
      malformed: false,
      language: 'en_US',
    });

    const res = await POST(
      makeRequest({
        to: '+14155550123',
        otp: '482910',
        template_name: 'otp_login',
        language: 'en_US',
      })
    );

    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.data).toEqual({
      message_id: 'm1',
      whatsapp_message_id: 'wamid.otp1',
      conversation_id: 'cv1',
      contact_id: 'c1',
      contact_created: false,
    });
    expect(mocks.sendMessageToConversation).toHaveBeenCalledWith(
      mocks.supabase,
      'account-1',
      {
        conversationId: 'cv1',
        messageType: 'template',
        templateName: 'otp_login',
        templateLanguage: 'en_US',
        templateParams: ['482910'],
        templateMessageParams: {
          body: ['482910'],
          buttonParams: { 0: '482910' },
        },
      }
    );
  });

  it('rejects missing or invalid input with 400 before touching DB', async () => {
    expect((await POST(makeRequest('not json'))).status).toBe(400);
    expect(
      (await POST(makeRequest({ otp: '123456', template_name: 'otp' }))).status
    ).toBe(400);
    expect(
      (await POST(makeRequest({ to: '+14155550123', template_name: 'otp' })))
        .status
    ).toBe(400);
    expect(
      (
        await POST(
          makeRequest({
            to: '+14155550123',
            otp: '123 456',
            template_name: 'otp',
          })
        )
      ).status
    ).toBe(400);
    expect(
      (await POST(makeRequest({ to: '+14155550123', otp: '123456' }))).status
    ).toBe(400);
    expect(mocks.resolveConversationByPhone).not.toHaveBeenCalled();
  });

  it('returns 404 when the template does not exist locally', async () => {
    mocks.resolveTemplateRow.mockResolvedValue({
      row: null,
      malformed: false,
      language: 'en_US',
    });

    const res = await POST(
      makeRequest({
        to: '+14155550123',
        otp: '482910',
        template_name: 'missing_tpl',
      })
    );
    expect(res.status).toBe(404);
    expect(mocks.resolveConversationByPhone).not.toHaveBeenCalled();
  });

  it('rejects unapproved templates with 400', async () => {
    mocks.resolveTemplateRow.mockResolvedValue({
      row: {
        id: 't1',
        name: 'otp_login',
        language: 'en_US',
        category: 'AUTHENTICATION',
        status: 'PENDING',
        body_text: 'Code {{1}}',
      },
      malformed: false,
      language: 'en_US',
    });

    const res = await POST(
      makeRequest({
        to: '+14155550123',
        otp: '482910',
        template_name: 'otp_login',
      })
    );
    expect(res.status).toBe(400);
    expect(mocks.sendMessageToConversation).not.toHaveBeenCalled();
  });

  it('rejects non-OTP marketing/media templates with 400', async () => {
    mocks.resolveTemplateRow.mockResolvedValue({
      row: {
        id: 't2',
        name: 'promo_blast',
        language: 'en_US',
        category: 'MARKETING',
        status: 'APPROVED',
        header_type: 'image',
        body_text: 'Big sale today!',
      },
      malformed: false,
      language: 'en_US',
    });

    const res = await POST(
      makeRequest({
        to: '+14155550123',
        otp: '482910',
        template_name: 'promo_blast',
      })
    );
    expect(res.status).toBe(400);
    expect(mocks.sendMessageToConversation).not.toHaveBeenCalled();
  });

  it('dispatches conversation.created webhook when a new conversation opens', async () => {
    mocks.resolveTemplateRow.mockResolvedValue({
      row: {
        id: 't1',
        name: 'otp_utility',
        language: 'en',
        category: 'UTILITY',
        status: 'APPROVED',
        body_text: 'Your OTP is {{1}}',
      },
      malformed: false,
      language: 'en',
    });
    mocks.resolveConversationByPhone.mockResolvedValue({
      conversationId: 'cv-new',
      contactId: 'c-new',
      contactCreated: true,
      conversationCreated: true,
    });

    const res = await POST(
      makeRequest({
        to: '+14155550123',
        otp: '998877',
        template_name: 'otp_utility',
        name: 'Alice',
      })
    );
    expect(res.status).toBe(201);
    expect(mocks.afterCallbacks).toHaveLength(1);
    await mocks.afterCallbacks[0]();
    expect(mocks.dispatchWebhookEvent).toHaveBeenCalledWith(
      mocks.supabase,
      'account-1',
      'conversation.created',
      { conversation_id: 'cv-new', contact_id: 'c-new' }
    );
  });

  it('maps SendMessageError to the v1 error envelope', async () => {
    mocks.resolveTemplateRow.mockResolvedValue({
      row: {
        id: 't1',
        name: 'otp_login',
        language: 'en_US',
        category: 'AUTHENTICATION',
        status: 'APPROVED',
        body_text: 'Code {{1}}',
      },
      malformed: false,
      language: 'en_US',
    });
    mocks.sendMessageToConversation.mockRejectedValue(
      new SendMessageError('meta_error', 'Meta rejected send', 502)
    );

    const res = await POST(
      makeRequest({
        to: '+14155550123',
        otp: '482910',
        template_name: 'otp_login',
      })
    );
    expect(res.status).toBe(502);
    const json = await res.json();
    expect(json.error).toEqual({
      code: 'meta_error',
      message: 'Meta rejected send',
    });
  });
});
