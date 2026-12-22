# Private preview for $0 per month

**Decision: keep the working app local.** For an invited walkthrough, use only the self-contained synthetic sample, first as a local file. A separately approved private host could serve the same bytes. No hosted system, account change or publishing step is part of this build.

## Try the sample now

From a clean checkout with Node 24, locked dependencies and Chromium already installed, run:

```sh
npm run preview:sample
npm run preview:check
```

Open the printed `dist/sample-…/index.html` in a browser. Try Craigslist to see missing fields. Compare OfferUp and Facebook folder limits, mark the sample posted on two sites, mark it sold and clear the reminders individually. Reset or reload to discard the session. Use [the full local walkthrough](isolated-walkthrough.md) for actual editor, authentication, database and file behavior.

[The generator](../scripts/private-preview/build.tsx) renders a fixed imaginary pedal through the application's marketplace formatters. Only selected visible fields, photo limits and local review messages are included. The three manual notes and sale are simulated in memory. No account, upload, app endpoint, external library, persistent storage or analytics is needed in the browser. The security policy permits only the embedded script and styles by hash. A [Chromium check](../e2e/private-preview.spec.ts) runs offline at two widths and checks identical output, all five destinations, keyboard interaction, sale reminders, reset, reload and unexpected traffic. It also runs in the normal browser suite.

Each build prints SHA-256 digests for exactly two files in a new directory. Keep the generated output out of Git and the app's public folder. The second file, [`_headers`](https://developers.cloudflare.com/workers/static-assets/headers/), asks a future static host to prohibit framing, avoid caching and suppress referrers. None of these headers is access control. Repository code and sample text are public. Only the proposed hosted endpoint would be private.

## Cost and eligibility review

Provider documentation reviewed December 2026. Account-specific availability, current balances and terms at activation need a fresh check. No paid plan, trial, card, custom domain purchase, usage billing or automatic upgrade is acceptable. If a free path is unavailable or terms change, use the local file.

| Component | Published free allowance and relevant restriction | Choice |
| --- | --- | --- |
| Cloudflare Workers Free | [Static requests](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) are free and unlimited. [Free limits](https://developers.cloudflare.com/workers/platform/limits/) include 20,000 assets per version and 25 MiB each. Code execution has a separate 100,000 requests/day ceiling and fails over quota. | Use static assets only on the included workers.dev address. No Worker script, function, build service or paid binding. |
| Cloudflare Zero Trust Free | [Free plan](https://www.cloudflare.com/plans/zero-trust-services/) for small teams, [up to 50 included users](https://developers.cloudflare.com/changelog/post/2026-11-25-activate-pay-as-you-go-cli-mcp/). [Worker access protection](https://developers.cloudflare.com/workers/configuration/cloudflare-access/) can cover production and preview together. | One owner by exact email. Use only a dedicated Free account. Do not use subscription activation tools that require billing details. |
| Vercel Hobby | [Terms](https://vercel.com/legal/terms) and [pricing](https://vercel.com/pricing) restrict Hobby to personal, noncommercial use. [Monthly limits](https://vercel.com/docs/plans/hobby) include 100 GB transfer, 10 GB origin transfer, 1M CDN requests, 4 active CPU hours and 360 GB-hours of memory. [Standard protection](https://vercel.com/docs/deployment-protection) excludes production domains. | Do not assume an app supporting sales qualifies. Skip Vercel for this preview, even if a personal demonstration would qualify. |
| Vercel Blob Hobby | [1 GB storage, 10 GB transfer, 10,000 simple and 2,000 advanced operations](https://vercel.com/docs/vercel-blob/usage-and-pricing). Exceeding a limit can block access for 30 days. | No store. A lockout would put real photos and cleanup at risk. |
| Neon Free | [Per project](https://neon.com/pricing) 1 GB database storage, 100 compute-unit hours monthly and 5 GB outbound transfer. | No cloud database. These allowances alone do not guarantee uptime, recovery or sufficient headroom for a persistent app. |
| GitHub | [Standard hosted checks in a public repository](https://docs.github.com/en/billing/concepts/product-billing/github-actions) are free. Larger runners are billed. | Keep the current validation workflow. No hosting integration, Pages changes or new GitHub sign-in configuration. |

## Proposed owner-only hosting procedure

**Requires separate approval before account setup or upload.** The target is a demonstration only. If a requirement cannot be proven, leave the preview offline.

1. Verify a separate Free account in the dashboard with no payment method, paid subscriptions, upgrades, add-ons, domain orders or linked repositories. Confirm Workers Free and Zero Trust Free are available for the intended use at $0. If asked to add billing details, stop.
2. Before uploading sample content, configure [protection for all Workers](https://developers.cloudflare.com/workers/configuration/cloudflare-access/) on this otherwise empty account, including both production and preview. Use an [Allow rule](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/) for one exact owner email via [one-time PIN](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/). No broad email domain, bypass or shared link. Keep alternate and [preview URLs](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/) off. Disable script injection and analytics. The host will process sign-in and access metadata.
3. If authorized, use an empty placeholder with a harmless unique marker to verify protection first. Check all generated addresses, direct paths and alternate aliases. Anonymous and unrelated users must never receive the marker. Confirm owner sign-in and denial after logout. If any address is public, disable the route with protection still in place and stop.
4. Review the tested revision, both output digests and the exact two-file directory. Transfer only that directory as static assets. Never transfer the checkout, parent dist folder, real photos, environment, app server or test build. No Git-connected deployments.
5. Repeat access checks including direct asset paths, sign-out and a fresh browser. Verify private/no-store, no framing, HTTPS, correct content and no injected scripts or external application requests. Confirm the dashboard still shows only free products. Keep a sanitized record of date, revision, hashes, access checks and teardown owner. Keep access limited to the owner until new reviewers are separately approved.
6. When finished or if pricing changes, disable the route before removing protection. Confirm all addresses are inaccessible. An authorized viewer can save a copy, so only synthetic data belongs here.

## What remains for a working hosted application

The sample cannot establish owner isolation on a hosted app, recovery of private photos or credentials, or a successful marketplace operation. Keep the [release gates](release-operations.md) for the full app. An isolated identity allowlist, secure callbacks, private storage and key recovery, log review, a restore test, enforceable zero spending and a reliable way to stop writes before limits are separate requirements. If any requires payment, retain local operation.
