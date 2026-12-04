<!-- impeccable:product-schema 1 -->
# SurStor

## Product and audience
SurStor's public homepage introduces the usage dashboard as the main product. Its audience is AI users and developers comparing model usage and costs. The primary action is Open dashboard. This focus and a direct working build were confirmed by the user.

## Platform and journey
Web, React and Vite. Homepage → personal dashboard → existing account flow → connect a reporting integration → review usage. The sample dashboard is available without signing in. Existing routes remain available.

## Verified capabilities
The dashboard groups reported usage by model and tool. It displays token counts, cache usage, reported or estimated costs, separate currencies, and recent events. Named scoped upload tokens connect reporting clients. Claude Code has a collector; other MCP hosts require usage to be supplied. The reporting integration sends usage metadata, not prompts or responses. Missing costs must not become zero or invented prices.

## Constraints
Keep SurStor's green identity and supplied logo. Keep the public SurStor/SurStor_Dashboard GitHub link and contact@surstor.net. Illustrative homepage data must be labeled. Do not change authentication or implement the Vault in this redesign. Do not imply every AI tool reports automatically.

## Open decisions
Vault integration and shared identity are future work. No new pricing, adoption metrics, performance promises, or supported integrations have been approved.
