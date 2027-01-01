import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';

const passwordResetUrl = new URL('../password-reset.html', import.meta.url);

async function fileExists(path) {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch (error) {
    return false;
  }
}

describe('password reset page', () => {
  it('checks recovery email diagnostics before enabling email actions', async () => {
    assert.equal(await fileExists(passwordResetUrl), true, 'password-reset.html should exist');

    const html = await readFile(passwordResetUrl, 'utf8');
    assert.match(html, /id="email-config-note"/);
    assert.match(html, /async function loadRecoveryEmailDiagnostics\(\)/);
    assert.match(html, /method: 'GET'/);
    assert.match(html, /applyRecoveryEmailDiagnostics\(body\)/);
    assert.match(html, /loadRecoveryEmailDiagnostics\(\);/);
  });

  it('explains when preview email actions are unavailable', async () => {
    const html = await readFile(passwordResetUrl, 'utf8');
    assert.match(html, /Email alias details unavailable here/);
    assert.match(html, /Admin reset email unavailable here/);
    assert.match(html, /Admin reset routing unavailable here/);
    assert.match(html, /recovery emails are not configured here yet/i);
  });

  it('returns users to the canonical sign-in route after recovery', async () => {
    const html = await readFile(passwordResetUrl, 'utf8');
    assert.match(html, /href="\/sign-in\.html"/);
    assert.doesNotMatch(html, /href="\/auth\/sign-in\.html"/);
  });

  it('offers self-service recovery with no admin wait and no loop', async () => {
    const html = await readFile(passwordResetUrl, 'utf8');
    // Step 1: email a verification code to the address the user controls.
    assert.match(html, /id="send-code-button"/);
    assert.match(html, /mode: 'recovery-verification'/);
    // Step 2: confirm the code, then create a fresh alias with a password
    // the user sets themselves. No temporary password is emailed.
    assert.match(html, /id="recovery-code"/);
    assert.match(html, /id="new-username"/);
    assert.match(html, /id="new-password"/);
    assert.match(html, /id="complete-recovery-button"/);
    assert.match(html, /mode: 'confirm-recovery-email'/);
    assert.match(html, /creationUser\.create\(alias, password/);
    // The verified email is linked to the new alias so the next recovery
    // is a lookup, not a dead end, even when the old alias was unknown.
    assert.match(html, /recoveryEmail: email/);
    assert.match(html, /recoveryEmailVerifiedAt: now/);
    assert.match(html, /syncRecoveryEmailIndex/);
    assert.match(html, /source: 'self-service-recovery'/);
    // Existing metadata is never taken over.
    assert.match(html, /existingProfile/);
    // Success hands the user to sign-in with their username ready.
    assert.match(html, /\/sign-in\.html\?username=/);
    assert.match(html, /No waiting for an admin/);
  });
});
