# Accessibility and performance baseline — Our Old Dad

Initial JavaScript, CSS and largest-image thresholds recorded from a clean production build on 2026-09-28. The cumulative image total/count were refreshed on 2026-12-22 from the passing PR #195 quality report (2026-12-21 UTC), which represents the current main image inventory. This is an engineering baseline, not an accessibility certification or a user traffic Core Web Vitals dataset.

## Build assets

| Measure | Baseline |
| --- | ---: |
| Initial JavaScript (uncompressed) | 228,792 bytes |
| Initial CSS (uncompressed) | 21,110 bytes |
| All built images (across routes) | 113,560,798 bytes (358 files) |
| Largest built image | 784,444 bytes |

The largest individual post images are about 0.75 MiB. The full approximately 108 MiB image set spans many posts; it is not a single-route download. The full image set measures the build output, not bytes requested by a particular visitor. AQR poster assets and documents need separate judgment before asset migration.

CI runs `npm run build` and `npm run audit:quality` on pull requests and main. The script fails if initial JavaScript, CSS, total images, or the largest image exceeds the recorded value by 25% plus a small fixed allowance (32 KiB JS, 16 KiB CSS, 1 MiB image total, 128 KiB largest image). These limits signal material changes rather than targeting a perfect score. Review the effect on a route before accepting an intentional budget increase; refresh with `npm run baseline:quality` only after review. The 2026-12-22 cumulative-image-only refresh uses [PR #195 quality run 50763582309](https://github.com/SuperDudePro/Blog-Site/actions/runs/50763582309), artifact 17422160184. It does not reset the JavaScript, CSS, or largest-image budgets and does not change the allowance formulas or browser checks.

The browser audit visits the routes in `scripts/quality-routes.json` (home, archive, contact, a section page, and a post page) against the built local preview. It runs axe WCAG 2.0–2.2 A/AA and best-practice checks, fails on serious/critical findings, and checks one main landmark, one H1, and first keyboard focus visibility. It writes `quality-report.json` as a CI artifact with all findings and per-route TTFB, DOM content load, FCP, LCP, CLS and resource count. Compare timing reports from equivalent CI runs; lab timings fluctuate, so they are reported rather than hard-gated. LCP/CLS are lab observations and do not represent field Core Web Vitals.

## Manual review when layout, navigation, or forms change

- Tab through navigation, content links, and forms in both directions; activate the skip link and confirm focus stays visible and follows reading order.
- Check header/main/footer landmarks, heading hierarchy, dialog state (if present), and screen-reader names for controls.
- Confirm form instructions, errors, and status changes are associated with inputs and announced as needed, including validation failures. Do not send real submissions during routine review.
- Check informative image descriptions and empty alt text for decorative images; review media and embedded content separately.
- Review text, focus indicators, and icon contrast in light/dark and hover/focus states; inspect narrow mobile widths and 200% zoom.
- For performance changes, inspect route-specific network requests and image dimensions/delivery, and compare CI LCP/CLS with prior reports. If real-user metrics are available, prefer those for prioritization.

This checklist deliberately keeps judgment-heavy accessibility and performance decisions with a human reviewer. The automated sample does not cover every route, every viewport, or every interaction.


## Wilbert shared quality contract v2

Run the existing build and `npm run audit:quality` (Chrome required). CI uploads `quality-report.json` with schema version, source commit, coverage, explicit PASS/FAIL/INCOMPLETE, initial and expanded-state axe results, overflow and site-specific journey evidence. Serious/critical WCAG and best-practice findings, overflow beyond 4px, missing required states and existing asset budgets fail the run. Manual review and external link checks are not certified by a passing report. Configured desktop and representative mobile routes are checked; not every historical article. No additional scheduled CI runs are introduced.
