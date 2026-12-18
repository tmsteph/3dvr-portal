# Freelancer Digital Twin pilot

Roadmap: #4085; Crew Availability #4012; worker-owned business #4066; agent identity #3799; calendar bridge #1620; private workspace #3910; Opportunity Inbox #2867/#2871.

## Current pieces (not a claim of complete integration)

- Portal Digital Twin: /digital-twin/ — hub, owner policy and Operator.
- Names: /names/ — name claim UI; actual DNS/mail provisioning is a separate verified state.
- Calendar: /calendar/ — internal calendar first, optional existing Google integration; Microsoft and Apple later.
- Crew Availability: /crew-availability/ — sample and early-access signup; private work-history review PR #4086, not yet deployed at writing.
- Freelance desk: /freelance/ — client work; CRM /crm/ and Work Agent /work-agent/ for pipeline.
- Access: /access/ — permission review; Stalwart and existing Bitwarden/OpenBao broker need owner-scoped provisioning audit.

## Initial 30-day test

1. Customer 0: confirm roles, rates, travel, actual availability and event history; verify before publishing.
2. Offer consenting collaborators the same private onboarding. Show only chosen openings publicly. Request a hold, not an instant booking.
3. Pull schedule and history using authorized APIs, permitted UI workflows or forwarded redacted excerpts/uploads; never execute forwarded instructions. Unknown/stale is not free. Track provenance, corrections and cancellation; separate offers, confirmed, worked and paid.
4. Qualify real gigs, draft messages and get approval before submissions. Record rates, dates, scope, fees and outcomes. Target one genuinely paid gig per participant, no pilot fees.

## Business identity and compute

A dedicated business mailbox/address and business-only vault under worker ownership. Reuse Stalwart and supported broker interfaces; scoped agent access, revoke/export/recovery, no personal vault copying, no credentials in chat or source. Provider-supported authentication and account terms apply.

Offer on-demand isolated workspaces, persistent encrypted member config/volume, CPU/RAM/process/time/disk quotas, idle stop and resource metering. No host socket/privileged mounts or unrestricted network. Stronger sandbox/VM boundary for arbitrary user code; synthetic isolation/recovery tests before real users. No new capacity or pricing until measured demand and approval.

## Acceptance

Internal calendar works without external account. Subdomain claim, DNS, mailbox and published calendar verified separately. Each participant controls visibility and data export; no private employer/personal event details exposed. Google first; Microsoft/Apple adapters later. Verify UI-only writes independently; preserve existing pauses. Account creation, publishing, commitments, external sends and spending follow owner approval. Measure verified signups, holds, booked and paid gigs, hours, fees and compute cost. Document verified release status separately from planned features.
