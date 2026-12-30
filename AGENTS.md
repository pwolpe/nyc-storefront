# Project Notes & Guardrails (NYC Storefront Vacancy)

1. **Always keep the About page in sync with datasets:**
   Whenever you add, remove, or significantly change a public dataset, imagery provider, or major site capability, update `src/routes/about/+page.svelte` (`datasetGroups` and the 4 capability cards if relevant) in the same change so `/about` never drifts out of date.
2. **Keep AI commentary strictly factual:**
   All AI notes and answers (`building-brief`, `block-brief`, `cluster-brief`, `building-ask`, `vacancy-diagnosis`) must be plain, neutral, and fact-driven — never use flowery or brochure phrasing (e.g., *"standing proudly"*, *"boasts"*, *"nestled"*, *"vibrant"*, *"charming"*).
3. **DOF Storefront Registry (`92iy-9c3n`) deduplication:**
   Always run raw DOF rows through `src/lib/dofDedupe.ts` (enforced by `tests/dof-dedupe.test.mjs`).
4. **City Marshal commercial evictions (`6z8x-wfk4`):**
   Marshal records list only the locked-out street address/unit, not the tenant name. Never guess a tenant name from another licensed business on the same tax lot.
5. **Verification before deploy:**
   Run `npm test`, `npm run check`, and `npm run build` before committing and deploying. Whenever UI, layout, frontage, permit, lease, or building-page logic changes, also run `npm run qa:buildings` (Playwright golden-building invariant suite) against the local production build and inspect any failures or warnings before shipping.
6. **Grow the Golden QA Suite on every newly discovered weird building or bug (test-first outcome assertions):**
   Whenever a new edge-case building, NYC data quirk, or cross-component UI bug is discovered, automatically add that building and a **visible end-to-end outcome invariant** (not just checking that the page loads — assert the exact missing text/lineage/component after the Field Note finishes hydrating, plus forbidden-leak checks) to `scripts/qa-golden-buildings.json` / `scripts/qa-buildings.mjs` (and unit tests where applicable) in the same fix so it can never recur silently.
