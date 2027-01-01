# Files

- [Deployment & Release Units](deployment.md) - The three independently releasable units (Go service, Angular console + Monaco, public homepage), what each deploy script actually builds, uploads and asserts, the env vars and state files they touch, the docker-compose alternative, and the OpenWrt router installer defaults.
- [Health Checks & Rollback](health-checks-and-rollback.md) - The observability and recovery surface — /health, /db/info, /share/health and the :9098 files-port health payloads, scripts/check.sh assertion tiers, code-level backup/output-marker/health-gate rollback on router and VPS surfaces, and the runbook's diagnostic order.
