# ManaMatch security and reliability review — December 11, 2026

**Reviewed baseline:** ManaMatch v2.7 ZIP from the earlier ChatGPT conversation. This is a source-code assessment and offline test of a patched project; the live Netlify URL, current GitHub state, live response headers, and Netlify project account settings were not independently verified.

## Issues found and mitigations in v2.8

| Severity | Observation | v2.8 mitigation | What remains |
| --- | --- | --- | --- |
| Critical (game integrity) | `/api/guess` accepted browser-controlled `attempt=20` and revealed the answer. | A server-authenticated, AES-256-GCM-encrypted session token carries the game mode/date and accepted guesses. The server calculates attempt number and accepts distinct guesses only. | Token replay and anonymous session restarts remain possible without a durable server state and accounts. |
| High | `/api/*` had no rate limiting, permitting API spam and unnecessary Netlify function usage. | 100 requests per 60 seconds, aggregated by IP and domain, using Netlify `config.rateLimit`. | Confirm rule shows up in Netlify deploy post-processing logs; adjust based on actual usage. |
| High | Known development secret would be used if `DAILY_SECRET` was omitted. | API fails closed (503) if missing/too short/recognized placeholder. | Store a strong secret on Netlify and mark it secret. Do not rotate merely to upgrade unless compromised. |
| Medium | Security headers had no CSP or clickjacking protection. | CSP, X-Frame-Options, HSTS, COOP, permissions policy and no-sniff header. | CSP permits inline styles because the UI adjusts card preview/stat-bar positioning in JS; self-hosting the external Mana and Google fonts would further harden dependencies. |
| Medium | API parsed unbounded JSON requests (within Netlify's payload cap). | 8 KiB JSON body limit and content-type check. | Netlify platform limits/rate rules remain necessary for general DoS protection. |
| Medium (reliability) | Daily answers depend on eligible card-array order/count. A new build can change an existing daily puzzle if old cards are backfilled. | Not fully fixed; preserved existing deterministic algorithm to avoid changing users' puzzles with this upgrade alone. | A persistent immutable daily-answer ledger (for example Netlify Blobs with careful write-once semantics) is recommended. |
| Low | `/api/info` exposed a boolean secret-config status. | Removed. | Status is not itself a secret; removing it reduces extraneous deployment details. |
| Low | Local browser stats can be edited; unfinished v2.7 history is unauthenticated. | v3 session storage; old local stats migrated. | Local stats remain client-side by design and cannot be authoritative in a public leaderboard. |

## Steps to deploy safely

1. Back up or commit your **current** GitHub code before replacing anything. Compare with the files inside the v2.8 ZIP; this ZIP was built from the last copy in the conversation and may not include any later edits you made directly in GitHub.
2. Preserve your existing Netlify `DAILY_SECRET` if it is 32+ characters/bytes and has not leaked. **Do not paste it into GitHub, a chat, or `netlify.toml`.** If an old weak or public value is in use, replace it with a random 32-byte-or-greater value and accept that daily answers will change.
3. In **Netlify → Project configuration → Environment variables**, set `DAILY_SECRET` to production and Functions scope; mark as **Contains secret values** if your plan/UI supports it. Keep `NETLIFY_BUILD_HOOK_URL` under Functions / production scope and mark it secret too. Do not expose either to deploy previews from untrusted pull requests.
4. Keep your `netlify.toml` schedule at `17 7 * * 1,4` (Monday and Thursday 07:17 UTC). The v2.8 file already contains this value.
5. Commit and push the updated source to GitHub (NOT a manual ZIP deploy, which would skip the Scryfall build step). Review the Netlify **Deploy log** and confirm that card data updates, functions are bundled, and the code-based rate-limit rule was recognized during post-processing. Netlify's documentation warns a malformed rule may not fail the deploy.
6. In your browser, try Daily, Archive, and Practice. Check that guesses count one at a time, the rolling d20 works, the set strip and hover images render, and local stats survived. Any **unfinished** v2.7 games will restart once because old progress cannot be authenticated.
7. Verify HTTP response headers on the published site (`Content-Security-Policy`, `Strict-Transport-Security`, `X-Frame-Options`, `X-Content-Type-Options`) and ensure no CSP violations prevent Google/Mana fonts or Scryfall images.
8. Verify the Monday/Thursday scheduled function still calls your Build Hook. Set a reasonable Netlify usage/credit alert. Use two-factor authentication for Netlify and GitHub, preferably phishing-resistant passkeys/security keys.

## Future work

- Add a persistent write-once daily-answer ledger to guarantee that each archived answer stays the same as card data evolves. This is a **reliability** change, not required to fix the direct answer-reveal flaw.
- If genuine anti-cheat enforcement or a public leaderboard becomes important, introduce authenticated accounts plus a server-side game state store. This project deliberately supports anonymous play, so no purely stateless token scheme can prevent a user from starting over or forking an earlier token.
- Consider self-hosting a licensed open-source Mana icon font and Google Fonts under `/assets` and replacing inline style mutations with CSS classes, allowing a more restrictive `style-src` and removing reliance on third-party style CDNs.
- Review availability/pricing controls for optional Netlify WAF / firewall rules as usage grows. Start with the built-in code rate limit to avoid increasing costs unnecessarily.

## Primary documentation

- Netlify rate limiting: https://docs.netlify.com/manage/security/secure-access-to-sites/rate-limiting/
- Netlify secrets controller: https://docs.netlify.com/build/environment-variables/secrets-controller/
- Netlify security checklist: https://docs.netlify.com/resources/checklists/security-checklist/
- Netlify function API/config: https://docs.netlify.com/build/functions/api/
- Netlify build hooks: https://docs.netlify.com/build/configure-builds/build-hooks/
