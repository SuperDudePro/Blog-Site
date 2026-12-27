# New-post subscriber announcements

The production trigger is additive and does not change existing Publisher
approval, site subscription/contact endpoints, or Wilbert ledger reconciliation.
The existing verified production-page resolver and the GPT-authored durable
broadcast state machine are reused. Email is eligible only for a new first
public folder on a merged same-repository Publisher PR, not an edit, a draft,
a restored historical folder, an arbitrary main commit, or a pre-rollout
backfill. Promotion of an already-existing draft folder is deliberately held
until first-public history can be proven; do not treat it as a new folder.

- Our Old Dad: `SuperDudePro/Blog-Site`, `https://ourolddad.com/post/{slug}`,
  `src/content/posts/{slug}/index.ts`.
- LifeEducation: `SuperDudePro/LifeEducationOrg`,
  `https://www.lifeeducation.org/posts/{slug}`,
  `src/content/posts/{slug}/meta.ts` and `index.tsx`, in that order.
  Legacy folder path `src/posts/{slug}` is screened.
- Source digest matches the existing `verifyLivePost` joined source bytes.
  Text-only announcement title/excerpt/canonical link is intentionally used;
  the manifest's image list is relative and does not provide a verified public URL.
- Production environments already hold the necessary Resend segment, API
  key, sender and KV credentials. No copying, printing or new API keys.
- Both real isolated owner-only preview test broadcasts were successfully
  delivered (one recipient each, no production subscribers contacted).
  This is transport proof, not proof of an automatic production push.
- A permanent per-site/slug receipt prevents a second create/send attempt
  after an uncertain provider response. Never delete a receipt to retry.

Use the reviewed immutable reusable workflow commit SHA at the caller and
exact same SHA at server acceptance; its engine checkout must be a literal
reviewed engine commit, not arbitrary workflow input. Keep the endpoint
closed until the precise workflow pin and activation are configured.
Test authentication separately from actual provider delivery, and retain
reviewed release gates. The first genuine eligible post on each site needs
an independent workflow, permanent receipt, provider delivery and inbox
check before marking automatic notification fully verified.
