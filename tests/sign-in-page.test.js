import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';

const signInUrl = new URL('../sign-in.html', import.meta.url);

async function fileExists(path) {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch (error) {
    return false;
  }
}

describe('sign-in page', () => {
  it('preserves safe redirect targets after account creation', async () => {
    assert.equal(await fileExists(signInUrl), true, 'sign-in.html should exist');

    const html = await readFile(signInUrl, 'utf8');
    assert.match(html, /sanitizeRedirectDestination/);
    assert.match(html, /const postSignInDestination = resolvePostSignInDestination\(\);/);
    assert.match(html, /window\.location\.href = postSignInDestination;/);
  });

  it('adds billing-specific sign-in guidance when users arrive from the billing center', async () => {
    const html = await readFile(signInUrl, 'utf8');
    assert.match(html, /id="redirect-context"/);
    assert.match(html, /Create your portal account to continue/);
    assert.match(html, /Continue to billing/);
    assert.match(html, /Billing needs an account so Stripe stays linked to one portal identity/);
    assert.match(html, /embedded:\s*'\$200 Embedded Plan'/);
  });

  it('shows visible progress while password sign-in or account creation is running', async () => {
    const html = await readFile(signInUrl, 'utf8');
    assert.match(html, /id="auth-status"/);
    assert.match(html, /function setAuthStatus\(/);
    assert.match(html, /function setAuthBusy\(/);
    assert.match(html, /Connecting to secure account storage/);
    assert.match(html, /Account created\. Signing you in/);
    assert.match(html, /Signed in\. Opening the portal/);
    assert.match(html, /\.primary-button\[disabled\]/);
  });

  it('persists the current portal pub when billing sign-in completes', async () => {
    const html = await readFile(signInUrl, 'utf8');
    assert.match(html, /localStorage\.setItem\('userPubKey', userPub\)/);
  });

  it('links directly to the canonical password reset route', async () => {
    const html = await readFile(signInUrl, 'utf8');
    assert.match(html, /href="\/password-reset\.html"/);
    assert.doesNotMatch(html, /href="\/auth\/recovery\.html"/);
  });

  it('keeps OAuth wiring available but hides unfinished provider buttons', async () => {
    const html = await readFile(signInUrl, 'utf8');
    assert.match(html, /<script src="oauth\.js"><\/script>/);
    assert.match(html, /class="oauth-panel"[^>]*hidden/);
    assert.match(html, /id="oauth-google"/);
    assert.match(html, /id="oauth-microsoft"/);
    assert.match(html, /id="oauth-apple"/);
    assert.match(html, /function finishOAuthLogin\(result = \{\}\)/);
    assert.match(html, /PortalOAuth\.writeAuthSession/);
    assert.match(html, /PortalOAuth\.storeConnectionFromResult/);
    assert.match(html, /PortalOAuth\.begin\(provider,/);
    assert.ok(
      html.indexOf('id="auth-submit"') < html.indexOf('class="oauth-panel"'),
      'password submit should appear before the OAuth panel'
    );
  });

  it('collects an optional verified recovery email at signup', async () => {
    const html = await readFile(signInUrl, 'utf8');
    // Recovery email is collected only in create mode, verified by an
    // emailed code before the account is created, and then recorded.
    assert.match(html, /id="signup-recovery-field" hidden/);
    assert.match(html, /id="signup-recovery-email"/);
    assert.match(html, /id="send-signup-recovery-code"/);
    assert.match(html, /id="signup-recovery-code"/);
    assert.match(html, /mode: 'recovery-verification'/);
    assert.match(html, /mode: 'confirm-recovery-email'/);
    assert.match(html, /verifiedRecoveryEmail = await verifySignupRecoveryEmail\(\)/);
    assert.match(html, /finishLogin\(username, alias, password, verifiedRecoveryEmail, \{ isNewAccount: creating \}\)/);
    assert.match(html, /recoveryEmailVerifiedAt/);
    assert.match(html, /href="\/password-reset\.html"/);
    // Recovery hands people back with their username prefilled.
    assert.match(html, /get\('username'\)/);
  });

  it('refuses to fake a sign-in when the Gun service is unavailable', async () => {
    const html = await readFile(signInUrl, 'utf8');
    assert.doesNotMatch(html, /Signed in locally/);
    assert.match(html, /Could not reach the sign-in service/);
  });

  it('explains guest account upgrades and keeps guest progress', async () => {
    const html = await readFile(signInUrl, 'utf8');
    assert.match(html, /function isGuestUpgradeContext\(\)/);
    assert.match(html, /params\.get\('upgrade'\) === 'guest'/);
    assert.doesNotMatch(html, /localStorage\.getItem\('guest'\) === 'true';/);
    assert.match(html, /Save your guest progress/);
    assert.match(html, /Create account and keep progress/);
    assert.match(html, /migrateGuestProgress\(\{ isNewAccount, alias, userPubKey: userPub \}\)/);
    assert.match(html, /function migrateGuestNotes\(guestProfile\)/);
    assert.match(html, /guestProfile\.get\('notes'\)/);
    assert.match(html, /user\.get\('notes'\)/);
    assert.match(html, /Stay in guest mode/);
  });

  it('runs the guest data fast path only for newly created accounts', async () => {
    const html = await readFile(signInUrl, 'utf8');
    assert.match(html, /finishLogin\(username, alias, password, verifiedRecoveryEmail, \{ isNewAccount: true \}\)/);
    assert.match(html, /finishLogin\(username, alias, password, verifiedRecoveryEmail, \{ isNewAccount: false \}\)/);
    assert.match(html, /function migrateNewGuestAccountData\(guestProfile, \{ guestId, alias \}\)/);
    assert.match(html, /guestProfile\.get\('contacts'\)/);
    assert.match(html, /user\.get\('contacts'\)/);
    assert.match(html, /pocketWorkstation'\)\.get\('users'\)/);
    assert.match(html, /guestAccountMigrations/);
    assert.match(html, /guestIdentityLinks/);
  });

  it('honors returnTo and allowlisted app origins after sign-in', async () => {
    const html = await readFile(signInUrl, 'utf8');
    assert.match(html, /params\.get\('redirect'\) \|\| params\.get\('next'\) \|\| params\.get\('returnTo'\)/);
    assert.match(html, /ALLOWED_POST_SIGN_IN_ORIGINS/);
    assert.match(html, /'https:\/\/portal\.3dvr\.tech'/);
    assert.match(html, /'https:\/\/helm\.3dvr\.tech'/);
    assert.match(html, /'https:\/\/operator\.3dvr\.tech'/);
    assert.match(html, /'https:\/\/girl\.3dvr\.tech'/);
    assert.match(html, /ALLOWED_POST_SIGN_IN_ORIGINS\.has\(resolved\.origin\)/);
  });
});
