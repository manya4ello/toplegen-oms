# Product

## Register

product

## Users

Toplegen is used by one organization's operations team per runtime: sales managers, procurement specialists, logistics coordinators, finance users, system administrators, and bounded customer/dealer portal users. Most sessions are work-focused: users compare requests, quotes, orders, shipments, balances, tasks, alerts, and documents while trying to avoid operational mistakes.

## Product Purpose

Toplegen is a single-company-per-runtime B2B trade operations platform for industrial tools, equipment, and consumables businesses. The same canonical product artifact is configurable for Northwind Supply and independent self-hosted organizations; tenant-aware keys and permissions remain defense in depth. It covers CRM, inbox intake, RFQ, quotations, sales orders, procurement, logistics, inventory, balances, reports, portals, support, compliance, and AI-assisted workflows. Design success means users can scan dense operational data quickly, trust status and permission boundaries, and complete cross-module workflows with low ambiguity.

## Brand Personality

Precise, calm, operational. The interface should feel like a serious work system for repeated daily use, not a marketing surface. It should communicate confidence through structure, readable hierarchy, clear states, and restrained brand color.

## Anti-references

Avoid SaaS landing-page tropes inside product surfaces: oversized hero layouts, decorative card grids, gradient-heavy sections, ornamental backgrounds, and feature-explainer copy inside the app. Avoid over-rounded cards, nested cards, low-contrast gray text, vague empty states, and UI that hides dense operational data behind excessive whitespace. Existing legacy rounded patterns may remain until touched, but new work should align with the tighter token system in `apps/web/src/app/globals.css`.

## Design Principles

- Prioritize operational scanning: tables, pipelines, sidebars, detail pages, and task surfaces should make status, owner, next action, and risk visible without hunting.
- Preserve auth contours: organization app, customer/dealer portal, personal tokens, and AI principals must feel related while keeping their boundaries obvious. Legacy cross-customer `/internal` surfaces are not part of the supported profile.
- Treat density as a feature: keep controls compact, predictable, and repeatable for daily back-office work.
- Make states explicit: loading, empty, error, denied, expired, overdue, selected, and pending states should be visible and actionable.
- Keep brand expression restrained: use Toplegen blue and tenant accents to clarify action and ownership, not as decoration.

## Accessibility & Inclusion

Support Russian, English, and Hebrew including RTL layouts. New UI should keep keyboard navigation, visible focus, responsive behavior, and readable contrast as baseline requirements. Respect reduced motion and avoid meaning conveyed by color alone.
