# Files

- [Deployment & Release Units](deployment.md) - How code reaches the three runtime locations — deploy_service.sh (Go binary + systemd + env), deploy_console.sh (Angular build + Monaco, no service restart), deploy_web.sh (public homepage to NAS) — plus the container alternative, the post-deploy gate in check.sh, router onboarding, and the state files the service owns.
- [Health Checks & Rollback](health-checks-and-rollback.md) - The observability and recovery surface for vault-edit — what /health and /share/health really report, the four sections of scripts/check.sh, router-side backup naming and automatic/manual rollback, login-gate status codes, and the recurring failure modes with actionable fixes.
