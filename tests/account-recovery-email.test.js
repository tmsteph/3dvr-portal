import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, unlink } from 'node:fs/promises';
import { createAccountRecoveryEmailHandler, createUnifiedEmailHandler } from '../api/calendar/reminder-email.js';

const baseConfig = {
  GMAIL_USER: 'bot@example.com',
  GMAIL_APP_PASSWORD: 'app_password',
  ACCOUNT_RECOVERY_TEAM_EMAILS: 'admin1@example.com,admin2@example.com',
  PORTAL_PUBLIC_ORIGIN: 'https://portal.3dvr.tech',
  FREE_SITES_DATA_DIR: '/tmp/3dvr-free-sites-test',
  AGENT_OPERATOR_EMAIL_TOKEN: 'operator-secret'
};

function createMailTransport() {
  return {
    sendMail: mock.fn(async () => ({ ok: true }))
  };
}

function createMockRes() {
  return {
    statusCode: 200,
    body: undefined,
    headers: {},
    ended: false,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    end(payload) {
      this.ended = true;
      if (payload !== undefined) this.body = payload;
      return this;
    },
    setHeader(key, value) {
      this.headers[key] = value;
    }
  };
}

describe('account recovery email api', () => {
  it('responds with diagnostics on GET', async () => {
    const handler = createAccountRecoveryEmailHandler({
      config: baseConfig,
      mailTransport: createMailTransport()
    });

    const req = { method: 'GET', body: {} };
    const res = createMockRes();

    await handler(req, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, {
      mailConfigured: true,
      teamRecipientsConfigured: true
    });
  });

  it('rejects invalid recovery emails', async () => {
    const handler = createAccountRecoveryEmailHandler({
      config: baseConfig,
      mailTransport: createMailTransport()
    });

    const req = {
      method: 'POST',
      body: {
        mode: 'lookup',
        email: 'invalid'
      }
    };
    const res = createMockRes();

    await handler(req, res);

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.error, 'A valid recovery email is required.');
  });

  it('requires alias details for lookup emails', async () => {
    const mail = createMailTransport();
    const handler = createAccountRecoveryEmailHandler({
      config: baseConfig,
      mailTransport: mail
    });

    const req = {
      method: 'POST',
      body: {
        mode: 'lookup',
        email: 'user@example.com'
      }
    };
    const res = createMockRes();

    await handler(req, res);

    assert.equal(res.statusCode, 400);
    assert.equal(mail.sendMail.mock.calls.length, 0);
  });

  it('sends lookup emails with alias details', async () => {
    const mail = createMailTransport();
    const handler = createAccountRecoveryEmailHandler({
      config: baseConfig,
      mailTransport: mail
    });

    const req = {
      method: 'POST',
      body: {
        mode: 'lookup',
        email: 'user@example.com',
        alias: 'Pilot@3dvr',
        aliases: ['Pilot@3dvr', 'pilot.backup@3dvr']
      }
    };
    const res = createMockRes();

    await handler(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(mail.sendMail.mock.calls.length, 1);
    assert.equal(mail.sendMail.mock.calls[0].arguments[0].to, 'user@example.com');
    assert.equal(res.body.mode, 'lookup');
    assert.equal(res.body.alias, 'Pilot@3dvr');
  });

  it('uses the canonical portal origin for lookup links when origin env vars are missing', async () => {
    const mail = createMailTransport();
    const { PORTAL_PUBLIC_ORIGIN, ...configWithoutOrigin } = baseConfig;
    const handler = createAccountRecoveryEmailHandler({
      config: configWithoutOrigin,
      mailTransport: mail
    });

    const res = createMockRes();
    await handler({
      method: 'POST',
      body: {
        mode: 'lookup',
        email: 'user@example.com',
        alias: 'Pilot@3dvr',
        aliases: ['Pilot@3dvr']
      }
    }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(mail.sendMail.mock.calls.length, 1);
    const html = mail.sendMail.mock.calls[0].arguments[0].html;
    assert.match(html, /https:\/\/portal\.3dvr\.tech\/sign-in\.html/);
    assert.match(html, /https:\/\/portal\.3dvr\.tech\/password-reset\.html/);
    assert.doesNotMatch(html, /vercel\.app/);
  });

  it('ignores a vercel.app origin env value for reset links', async () => {
    const mail = createMailTransport();
    const handler = createAccountRecoveryEmailHandler({
      config: {
        ...baseConfig,
        PORTAL_PUBLIC_ORIGIN: 'https://3dvr-portal.vercel.app/'
      },
      mailTransport: mail
    });

    const res = createMockRes();
    await handler({
      method: 'POST',
      body: {
        mode: 'admin-reset-request',
        email: 'member@example.com',
        alias: 'member@3dvr'
      }
    }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(mail.sendMail.mock.calls.length, 2);
    const ackHtml = mail.sendMail.mock.calls[1].arguments[0].html;
    assert.match(ackHtml, /https:\/\/portal\.3dvr\.tech\/password-reset\.html/);
    assert.doesNotMatch(ackHtml, /vercel\.app/);
  });

  it('sends and confirms recovery email verification codes', async () => {
    const mail = createMailTransport();
    const handler = createAccountRecoveryEmailHandler({
      config: {
        ...baseConfig,
        ACCOUNT_RECOVERY_VERIFICATION_SECRET: 'verification-secret'
      },
      mailTransport: mail
    });

    const sendReq = {
      method: 'POST',
      body: {
        mode: 'recovery-verification',
        email: 'User@example.com'
      }
    };
    const sendRes = createMockRes();

    await handler(sendReq, sendRes);

    assert.equal(sendRes.statusCode, 200);
    assert.equal(sendRes.body.mode, 'recovery-verification');
    assert.equal(sendRes.body.email, 'user@example.com');
    assert.match(sendRes.body.verificationId, /\./);
    assert.equal(mail.sendMail.mock.calls.length, 1);

    const sentHtml = mail.sendMail.mock.calls[0].arguments[0].html;
    const code = sentHtml.match(/([0-9]{6})/)?.[1];
    assert.match(code, /^[0-9]{6}$/);

    const confirmReq = {
      method: 'POST',
      body: {
        mode: 'confirm-recovery-email',
        email: 'user@example.com',
        code,
        verificationId: sendRes.body.verificationId
      }
    };
    const confirmRes = createMockRes();

    await handler(confirmReq, confirmRes);

    assert.equal(confirmRes.statusCode, 200);
    assert.deepEqual(confirmRes.body, {
      success: true,
      mode: 'confirm-recovery-email',
      email: 'user@example.com'
    });
  });

  it('rejects invalid recovery email verification codes', async () => {
    const mail = createMailTransport();
    const handler = createAccountRecoveryEmailHandler({
      config: {
        ...baseConfig,
        ACCOUNT_RECOVERY_VERIFICATION_SECRET: 'verification-secret'
      },
      mailTransport: mail
    });

    const sendRes = createMockRes();
    await handler({
      method: 'POST',
      body: {
        mode: 'recovery-verification',
        email: 'user@example.com'
      }
    }, sendRes);

    const confirmRes = createMockRes();
    await handler({
      method: 'POST',
      body: {
        mode: 'confirm-recovery-email',
        email: 'user@example.com',
        code: '000000',
        verificationId: sendRes.body.verificationId
      }
    }, confirmRes);

    assert.equal(confirmRes.statusCode, 400);
    assert.equal(confirmRes.body.error, 'Recovery email verification failed or expired.');
  });

  it('sends admin-reset-request notifications to team and requester', async () => {
    const mail = createMailTransport();
    const handler = createAccountRecoveryEmailHandler({
      config: baseConfig,
      mailTransport: mail
    });

    const req = {
      method: 'POST',
      body: {
        mode: 'admin-reset-request',
        email: 'member@example.com',
        alias: 'member@3dvr',
        requestedUsername: 'member-next'
      }
    };
    const res = createMockRes();

    await handler(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.mode, 'admin-reset-request');
    assert.equal(mail.sendMail.mock.calls.length, 2);

    const teamEmail = mail.sendMail.mock.calls[0].arguments[0];
    assert.deepEqual(teamEmail.to, ['admin1@example.com', 'admin2@example.com']);

    const requesterEmail = mail.sendMail.mock.calls[1].arguments[0];
    assert.equal(requesterEmail.to, 'member@example.com');
  });

  it('validates admin-reset-issued payloads', async () => {
    const mail = createMailTransport();
    const handler = createAccountRecoveryEmailHandler({
      config: baseConfig,
      mailTransport: mail
    });

    const req = {
      method: 'POST',
      body: {
        mode: 'admin-reset-issued',
        email: 'member@example.com',
        alias: 'member@3dvr',
        username: 'member-next',
        temporaryPassword: '123'
      }
    };
    const res = createMockRes();

    await handler(req, res);

    assert.equal(res.statusCode, 400);
    assert.equal(mail.sendMail.mock.calls.length, 0);
  });

  it('sends admin-reset-issued emails', async () => {
    const mail = createMailTransport();
    const handler = createAccountRecoveryEmailHandler({
      config: baseConfig,
      mailTransport: mail
    });

    const req = {
      method: 'POST',
      body: {
        mode: 'admin-reset-issued',
        email: 'member@example.com',
        alias: 'member@3dvr',
        username: 'member-next',
        temporaryPassword: 'Temp#1234',
        issuedBy: 'admin@3dvr'
      }
    };
    const res = createMockRes();

    await handler(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(mail.sendMail.mock.calls.length, 1);
    assert.equal(mail.sendMail.mock.calls[0].arguments[0].to, 'member@example.com');
  });

  it('rate limits recovery code emails per recipient', async () => {
    const mail = createMailTransport();
    const handler = createAccountRecoveryEmailHandler({
      config: baseConfig,
      mailTransport: mail
    });

    let lastRes;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      lastRes = createMockRes();
      await handler({
        method: 'POST',
        socket: { remoteAddress: '203.0.113.10' },
        body: { mode: 'recovery-verification', email: 'member@example.com' }
      }, lastRes);
    }

    assert.equal(lastRes.statusCode, 429);
    assert.equal(lastRes.body.code, 'rate_limited');
    assert.ok(Number(lastRes.headers['Retry-After']) > 0);
    assert.equal(mail.sendMail.mock.calls.length, 5);
  });

  it('rate limits verification code guesses', async () => {
    const mail = createMailTransport();
    const handler = createAccountRecoveryEmailHandler({
      config: baseConfig,
      mailTransport: mail
    });

    const sendRes = createMockRes();
    await handler({
      method: 'POST',
      socket: { remoteAddress: '203.0.113.11' },
      body: { mode: 'recovery-verification', email: 'member@example.com' }
    }, sendRes);
    assert.equal(sendRes.statusCode, 200);

    let lastRes;
    for (let attempt = 0; attempt < 11; attempt += 1) {
      lastRes = createMockRes();
      await handler({
        method: 'POST',
        socket: { remoteAddress: '203.0.113.11' },
        body: {
          mode: 'confirm-recovery-email',
          email: 'member@example.com',
          code: '000000',
          verificationId: sendRes.body.verificationId
        }
      }, lastRes);
    }

    assert.equal(lastRes.statusCode, 429);
    assert.equal(lastRes.body.code, 'rate_limited');
  });

  it('returns service-unavailable details when transport config is missing', async () => {
    const handler = createAccountRecoveryEmailHandler({
      config: {
        ...baseConfig,
        GMAIL_USER: '',
        GMAIL_APP_PASSWORD: ''
      }
    });

    const req = {
      method: 'POST',
      body: {
        mode: 'lookup',
        email: 'member@example.com',
        alias: 'member@3dvr'
      }
    };
    const res = createMockRes();

    await handler(req, res);

    assert.equal(res.statusCode, 503);
    assert.equal(res.body.code, 'email_transport_unavailable');
    assert.equal(res.body.mailConfigured, false);
    assert.equal(res.body.teamRecipientsConfigured, true);
    assert.match(res.body.error, /not configured on this deployment/i);
  });

  it('publishes a public free-site request instantly and emails the live link', async () => {
    const mail = createMailTransport();
    const handler = createUnifiedEmailHandler({
      config: baseConfig,
      mailTransport: mail
    });

    const req = {
      method: 'POST',
      headers: {},
      body: {
        mode: 'free-site-request',
        name: 'Rosa Garden Care',
        email: 'rosa@example.com',
        offer: 'I want customers to see my gardening services and email for a quote.',
        website: ''
      }
    };
    const res = createMockRes();

    await handler(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.mode, 'free-site-request');
    assert.equal(res.body.confirmationSent, true);
    assert.equal(mail.sendMail.mock.calls.length, 2);

    const intake = mail.sendMail.mock.calls[0].arguments[0];
    assert.deepEqual(intake.to, ['bot@example.com']);
    assert.equal(intake.replyTo, 'rosa@example.com');
    assert.equal(intake.subject, 'Instant free site live — Rosa Garden Care');
    assert.match(intake.text, /Name\/business: Rosa Garden Care/);
    assert.match(intake.text, /Best email for the live link: rosa@example\.com/);
    assert.match(intake.text, /Instant free site published: https:\/\/portal\.3dvr\.tech\/sites\/rosa-garden-care\//);

    const confirmation = mail.sendMail.mock.calls[1].arguments[0];
    assert.equal(confirmation.to, 'rosa@example.com');
    assert.equal(confirmation.replyTo, 'bot@example.com');
    assert.equal(confirmation.subject, 'Your free 3DVR page is live');
    assert.match(confirmation.text, /your free one-page website is live here: https:\/\/portal\.3dvr\.tech\/sites\/rosa-garden-care\//);
    assert.match(confirmation.text, /rosa-garden-care\.3dvr\.tech instead, that comes with the \$5\/mo membership/);
    assert.equal(res.body.published, true); assert.equal(res.body.slug, 'rosa-garden-care');
  });

  it('rejects invalid free-site request fields before sending mail', async () => {
    const mail = createMailTransport();
    const handler = createUnifiedEmailHandler({
      config: baseConfig,
      mailTransport: mail
    });
    const req = {
      method: 'POST',
      headers: {},
      body: {
        mode: 'free-site-request',
        name: 'Test',
        email: 'not-an-email',
        offer: 'A useful site.'
      }
    };
    const res = createMockRes();

    await handler(req, res);

    assert.equal(res.statusCode, 400);
    assert.equal(mail.sendMail.mock.calls.length, 0);
  });

  it('blocks email-only descriptions and excessive requests before either email', async () => {
    const mail = createMailTransport();
    const audit = mock.fn();
    const handler = createUnifiedEmailHandler({
      config: baseConfig,
      mailTransport: mail,
      freeSite: { audit }
    });
    const submit = async (email, offer, ip) => {
      const res = createMockRes();
      await handler({
        method: 'POST',
        socket: { remoteAddress: ip },
        headers: { 'user-agent': 'Free Site Test Browser' },
        body: { mode: 'free-site-request', name: 'Garden Care', email, offer }
      }, res);
      return res;
    };

    const spam = await submit('requester@example.com', 'requester@example.com', '192.0.2.1');
    assert.equal(spam.statusCode, 400);
    assert.equal(mail.sendMail.mock.calls.length, 0);
    const [decision, fingerprint] = audit.mock.calls[0].arguments;
    assert.equal(decision, 'email-only-description');
    assert.match(fingerprint.browser, /^[a-f0-9]{20}$/);

    const offer = 'Garden maintenance and native plants.';
    assert.equal((await submit('requester.name@gmail.com', offer, '192.0.2.2')).statusCode, 200);
    assert.equal((await submit('requestername+garden@googlemail.com', offer, '192.0.2.3')).statusCode, 200);
    assert.equal((await submit('requestername@gmail.com', offer, '192.0.2.4')).statusCode, 429);
    assert.equal(mail.sendMail.mock.calls.length, 4);
    const queued = audit.mock.calls[1].arguments[1];
    assert.equal(queued.browser, fingerprint.browser);
    assert.notEqual(queued.network, fingerprint.network);

    for (let index = 0; index < 7; index += 1) {
      assert.equal((await submit('requester@example.com', 'requester@example.com', '192.0.2.1')).statusCode, 400);
    }
    assert.equal((await submit('other@example.com', offer, '192.0.2.1')).statusCode, 429);
    assert.equal(mail.sendMail.mock.calls.length, 4);
  });

  it('rejects operator alerts without the shared token', async () => {
    const mail = createMailTransport();
    const handler = createUnifiedEmailHandler({
      config: baseConfig,
      mailTransport: mail
    });

    const req = {
      method: 'POST',
      headers: {},
      body: {
        mode: 'operator-alert',
        to: 'thomas@example.com',
        subject: 'Need input',
        summary: 'Review the new leads.'
      }
    };
    const res = createMockRes();

    await handler(req, res);

    assert.equal(res.statusCode, 401);
    assert.equal(mail.sendMail.mock.calls.length, 0);
  });

  it('sends operator alerts through the unified mail route', async () => {
    const mail = createMailTransport();
    const handler = createUnifiedEmailHandler({
      config: { ...baseConfig, OPERATOR_EMAIL_TO: 'thomas@example.com' },
      mailTransport: mail
    });

    const req = {
      method: 'POST',
      headers: {
        authorization: 'Bearer operator-secret'
      },
      body: {
        mode: 'operator-alert',
        to: ['thomas@example.com'],
        subject: '[3dvr-agent] action needed',
        summary: 'New leads are ready for review.',
        actionItems: ['Review/send new outreach', 'Check contacted lead follow-ups'],
        commands: ['ask-next', 'ask-send --enrich --mark "Lead Name"'],
        metadata: {
          runId: '2026-04-23T01-02-03Z',
          counts: 'new=5, contacted=2'
        }
      }
    };
    const res = createMockRes();

    await handler(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.mode, 'operator-alert');
    assert.equal(mail.sendMail.mock.calls.length, 1);
    const sent = mail.sendMail.mock.calls[0].arguments[0];
    assert.deepEqual(sent.to, ['thomas@example.com']);
    assert.equal(sent.subject, '[3dvr-agent] action needed');
    assert.match(sent.html, /3DVR operator alert/i);
    assert.match(sent.text, /New leads are ready for review/i);
  });

  it('keeps operator alerts to configured owner recipients even with a valid token', async () => {
    const mail = createMailTransport();
    const handler = createUnifiedEmailHandler({
      config: { ...baseConfig, OPERATOR_EMAIL_TO: 'thomas@example.com' },
      mailTransport: mail
    });

    for (const to of [
      ['prospect@example.com'],
      ['thomas@example.com', 'prospect@example.com']
    ]) {
      const res = createMockRes();
      await handler({
        method: 'POST',
        headers: { authorization: 'Bearer operator-secret' },
        body: { mode: 'operator-alert', to, subject: 'New lead',
          summary: 'Bypass attempt', approved: true }
      }, res);
      assert.equal(res.statusCode, 403);
      assert.equal(res.body.code, 'operator_alert_recipient_not_allowed');
    }
    assert.equal(mail.sendMail.mock.calls.length, 0,
      'a token must not authorize arbitrary external recipients');
  });

  it('fails closed when no owner recipient is configured for operator alerts', async () => {
    const mail = createMailTransport();
    const handler = createUnifiedEmailHandler({
      config: { ...baseConfig, GMAIL_USER: '' },
      mailTransport: mail
    });
    const res = createMockRes();
    await handler({
      method: 'POST', headers: { authorization: 'Bearer operator-secret' },
      body: { mode: 'operator-alert', to: 'prospect@example.com',
        subject: 'Lead', summary: 'Test' }
    }, res);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.code, 'operator_alert_recipients_unconfigured');
    assert.equal(mail.sendMail.mock.calls.length, 0);
  });

  it('rejects lead outreach without the shared token', async () => {
    const mail = createMailTransport();
    const handler = createUnifiedEmailHandler({
      config: baseConfig,
      mailTransport: mail
    });

    const req = {
      method: 'POST',
      headers: {},
      body: {
        mode: 'lead-outreach',
        to: 'tmsteph1290@gmail.com',
        subject: 'Quick idea for your site',
        text: 'I noticed one small customer-flow issue worth tightening.'
      }
    };
    const res = createMockRes();

    await handler(req, res);

    assert.equal(res.statusCode, 401);
    assert.equal(mail.sendMail.mock.calls.length, 0);
  });

  it('recognizes a rotated operator token but still blocks unapproved outreach', async () => {
    const tokenFile = `/tmp/3dvr-operator-token-${process.pid}.txt`;
    await writeFile(tokenFile, 'file-backed-secret\n', { mode: 0o600 });
    const mail = createMailTransport();
    const config = {
      ...baseConfig,
      AGENT_OPERATOR_EMAIL_TOKEN: 'stale-env-secret',
      AGENT_OPERATOR_EMAIL_TOKEN_FILE: tokenFile
    };
    const handler = createUnifiedEmailHandler({ config, mailTransport: mail });

    try {
      const req = {
        method: 'POST',
        headers: { authorization: 'Bearer file-backed-secret' },
        body: {
          mode: 'lead-outreach',
          to: ['tmsteph1290@gmail.com'],
          subject: 'Relay token file test',
          text: 'Verify the local token-file fallback.'
        }
      };
      const res = createMockRes();

      await handler(req, res);

      assert.equal(res.statusCode, 403, 'valid token reached the approval gate');
      assert.equal(res.body.code, 'human_approval_receipt_required');
      assert.equal(mail.sendMail.mock.calls.length, 0);
    } finally {
      await unlink(tokenFile).catch(() => {});
    }
  });

  it('rejects unapproved lead outreach despite valid token and reply headers', async () => {
    const mail = createMailTransport();
    const handler = createUnifiedEmailHandler({
      config: baseConfig,
      mailTransport: mail
    });

    const req = {
      method: 'POST',
      headers: {
        authorization: 'Bearer operator-secret'
      },
      body: {
        mode: 'lead-outreach',
        to: ['tmsteph1290@gmail.com'],
        subject: 'Re: Quick idea for your site',
        headline: 'Quick note from 3dvr.tech',
        text: 'I noticed one small customer-flow issue worth tightening.\n\nThomas\n3dvr.tech\n\nBusiness offer from 3dvr.tech.\nPostal address: 123 Main St, San Diego, CA 92101\nTo opt out, reply stop.',
        senderName: 'Thomas at 3dvr.tech',
        senderEmail: '3dvr.tech@gmail.com',
        inReplyTo: '<reply-message@example.com>',
        references: '<thread-root@example.com> <reply-message@example.com>',
        idempotencyKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
      }
    };
    const res = createMockRes();

    await handler(req, res);

    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, 'human_approval_receipt_required');
    assert.equal(mail.sendMail.mock.calls.length, 0);
  });
});
