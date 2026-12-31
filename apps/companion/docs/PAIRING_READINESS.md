# Companion connection readiness

Related: #4241, #1491, #3613.

Goal: install Companion, grant only selected OS permissions, pair an authorized
agent, then see a verified online status with a clear next action and no shell
commands or manual secret copying. The owner can revoke each agent separately.

## What this change verifies

- **Local bridge**: one authenticated GET to the existing device-local
  /v1/health route, with bounded timeout and no proxy or redirects. A 401/403
  means the local transport responded but authorization failed, not success.
- **Direct relay poll**: the native status must show a successful poll within
  the preceding 30 seconds as of the last dashboard check. A connection
  state alone is insufficient; there is no claim that an agent can use it.
- **External agent authorization**: this dashboard does not test it. A
  separately authenticated remote device.status receipt is required.

Copy safe diagnostics from the readiness card: the output contains only
fixed status categories and a check timestamp, not the bridge token,
device ID, network endpoint, messages, or raw exception text.

System settings still require the user's OS permission decisions. The
legacy local Termux recovery command remains explicitly user-triggered,
disabled until local health succeeds, and labeled as containing a secret.
It is not a remote pairing mechanism.

## Next secure pairing slice (not implemented by this change)

1. Owner initiates pairing from Companion and chooses one existing trusted
   agent identity. Use an expiring, single-use challenge bound to the owner,
   device, and agent; show the scope before on-device confirmation.
2. Exchange a credential only over an authenticated protected channel with
   the server's broker. The agent receives its own revocable least-privilege
   credential (initially health/device.status only); it never receives the
   device's master bridge token. Do not put credentials in URLs, clipboards,
   logs, issue comments, or chat. Do not expose the loopback bridge publicly.
3. Show device-side and agent-side checks separately; retain and display only
   a timestamped receipt and redacted reason code for failures.
4. Verify using a synthetic fixture before any real device: invalid, expired,
   duplicate, wrong-agent, and out-of-scope requests fail; retries do not
   duplicate side effects; revoking one agent does not disrupt others.
5. Verify live device.status from the independent agent, then separately
   test transport loss/reconnect and reboot/unlock with owner-visible
   foreground service and Android permission/kill-switch controls. Do not
   broaden capabilities until this passes. Existing denylist, signing,
   local revocation, and consequential-action approval boundaries stay intact.

Existing relay provisioning and deployment are unchanged. No new agent
identity, token, listener, external access, device control, or server route
is granted by the readiness UI.

Follow-on product goal, separate from the pairing check: use the existing
Android Assistant role and opt-in overlay/voice entry points to route actions
through Helm to the owner's selected provider, without bypassing OS
permissions, app denylist, device-side confirmation, or revocation.
