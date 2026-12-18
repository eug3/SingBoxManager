# Files

- [Deployment & Release Units](deployment.md) - How code ships — deploy_service.sh (Go binary plus systemd and env), deploy_console.sh (Angular build plus Monaco, no service restart), deploy_web.sh (public homepage to NAS), the docker-compose alternative, router onboarding and admin-host state files, and post-deploy assertions. CI that regenerates this wiki is not a release unit.
- [Health Checks & Rollback](health-checks-and-rollback.md) - The observability and recovery surface — the :9099 /health and /share/health payloads, the :9098 read-only files port, scripts/check.sh link assertions including the login gate, backup naming conventions, router/binary/bucket rollback procedures, and recurring failure modes.
