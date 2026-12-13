# Sweet Lab Orders

Maintain the existing Next.js App Router + Supabase application. Do not rebuild it from scratch.

- Read README.md, docs/REVIEW_AR.md, docs/ROADMAP_AR.md, docs/VALIDATION.md, docs/UPGRADE_0_2_3_AR.md first.
- Preserve Arabic RTL, English LTR, four roles, historical item snapshots, idempotency, capacity limits and optimistic revisions.
- Authorization belongs in both server actions and PostgreSQL/RLS. Never expose service_role or account setup links in logs/client bundles.
- Database upgrades are additive migrations. Do not edit applied migrations or reset a persistent database.
- A failed or truncated query must not render an empty list, false zero, or incomplete editable form.
- Use existing components and translation keys; add matching ar/en keys when needed.
- Test actual behavior for a bug fix. Run npm test, npm run test:browser, npm run build. Browser fixture uses isolated action/router stubs, not a Supabase test.
- Test Supabase integrations only on local or explicitly designated staging projects. Never run the integration fixture against production.
- Do not send notifications or publish/deploy without user authorization.
