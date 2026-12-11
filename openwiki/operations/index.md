# Files

- [Deployment & Release Units](deployment.md) - How the four independent release units ship — deploy_service.sh (Go binary + systemd + env), deploy_console.sh (Angular + Monaco static replace, no service restart), deploy_web.sh (public homepage to NAS), and rule buckets published through the console — plus the docker-compose alternative, router onboarding, and the console-driven VPS path.
- [Health Checks & Rollback](health-checks-and-rollback.md) - Observability and recovery surface — the /health and /share/health payloads, check.sh's assertion sections, the router apply-to-rollback lifecycle, backup naming conventions, and the top recurring failure modes with their fixes.
