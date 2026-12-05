# Files

- [Deployment & Release Units](deployment.md) - How code reaches the three runtime locations — deploy_service.sh (Go binary + systemd + env), deploy_console.sh (Angular build + Monaco, no service restart), deploy_web.sh (public homepage to NAS), the docker-compose alternative, router onboarding, and the console-driven VPS path.
- [Health Checks & Rollback](health-checks-and-rollback.md) - Observability and recovery surface for vault-edit — the /health and /share/health payloads, check.sh link-by-link assertions, router-side backup naming and automatic rollback, and the recurring failure modes with their fixes.
