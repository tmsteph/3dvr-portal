# Own Your Stack: We Set It Up, You Own It

**Thomas Stephens, 3DVR — 2026-11-29**

*This paper records Thomas's direction for where a 3DVR site ends up: not locked in here, but owned by the person it belongs to. It is a direction, not a spec. Specs live in the issues linked from the repo.*

> "Eventually we could even create accounts in the background and hand them over."
>
> "GitHub and Vercel are free. Let's spread the love."

## The problem: your website lives in someone else's house

Most website builders work like storage units. You pay rent, your stuff sits in their building, and leaving means a truck and a bad weekend. The export button, if there is one, hands you a zip file nobody can actually run anywhere.

We want the opposite default. A site starts with us because starting is the hard part. It should end with you, because it was always yours.

## The ladder

Five steps. Each one is optional. Each one leaves you more in control than the one before it.

**1. One-click sample.** You tap a button and a real sample site is live on a 3DVR subdomain in seconds. Not a mockup, not a screenshot: a page on the internet with your name on it. The reaction we are designing for is simple: "Oh cool, I'd like to upgrade that, or work on it."

**2. Claim it and edit it here.** The sample becomes yours. You change the words, the pictures, the hours. It stays on our subdomain, hosted by us, free.

**3. Export it any time.** One click downloads the whole site as files you can actually use. GitHub Pages hosts static sites for free. Vercel hosts them for free. A friend with a server can host it. The export is not a punishment for leaving. It is a feature we are proud of.

**4. One-click connect.** Connect your own GitHub and Vercel from inside the Portal. We publish the site into your repo, deploy it into your Vercel project, and keep it in sync while you edit here. Your accounts, your infrastructure, our plumbing.

**5. Full handover.** At the end, everything lives in accounts you own: the code in your repo, the deployment in your Vercel, the domain in your name. 3DVR keeps nothing hostage. Paid plans exist for people who want us to keep running it for them. That is the only reason to pay: service, not ransom.

## The principle: generosity is the funnel

Free is not the teaser. Free is the product working as intended.

People stay because the thing is good and easy, not because leaving is hard. A customer who can leave any time and chooses not to is worth ten customers trapped by an export fee. And the ones who do leave take a working site with them and tell people where they got it. That is the marketing.

This is the same rule we already run the business on: nobody leaves the 3DVR system just because they cannot pay. A lapsed plan downgrades to free and keeps its place. No lock-in is that rule applied to hosting. Your site does not get deleted because a card expired, and it does not get held because you found a better tool.

## The honest constraint: we cannot be you

The brainstorm version was "create accounts in the background and hand them over." Here is the honest version.

GitHub and Vercel need a real human at account creation. Identity checks. Terms of service. A person agreeing to be responsible for the account. We cannot do that part for you, and any tool that claims it can is doing something shady with your identity.

So provisioning means something else: we prepare everything. The repo contents, the project settings, the deploy configuration, the domain records, all of it built and staged in the background. Your total work is one approval tap: connect, confirm, done. The accounts are created by you, in your name, with credentials we never see and never store.

If we hold an access token to publish on your behalf, it is scoped as small as the service allows, listed plainly in your settings, and revocable by you at any time. A token is a key you can take back. It is never a copy we keep as a way to hold the site hostage.

## Open questions

- **OAuth apps.** We need registered GitHub and Vercel integrations. What is the smallest token scope set that still lets us publish and deploy? Start from nothing, add one scope at a time, and justify each one in writing.
- **The old subdomain.** After handover, what happens to the 3DVR subdomain the site started on? Our instinct: it becomes a redirect to your real address, kept as long as you want it, so old links and printed business cards keep working.
- **Domains.** Buying a domain through 3DVR has to end the same way: registered to the user through the registrar API, transferable out without a phone call or a fee.
- **Source of truth.** After connect, is the Portal editor still the truth, or does the repo become truth and we pull from it? Probably the repo wins once you connect. It is yours.

## The handover checklist

A handover is done when all of these are true, and the user can see them:

- The site code lives in a repo in the user's own GitHub account.
- The live deployment runs in the user's own Vercel account, or wherever they chose.
- The domain, if there is one, is registered in the user's name and transferable.
- Any access 3DVR still has is listed in one place, scoped, and revocable in one click.
- The user has exported a full copy at least once, or been offered one in plain words.

If any box is unchecked, we have not handed over. We have just moved the lock.
