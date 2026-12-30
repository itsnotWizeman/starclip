# Defensive review scope and report — template (not authorization)
## Intake
- Asset owner and authorization reference (not credentials):
- Is the offline review explicitly approved by that owner?
- Exact in-scope supplied asset/configuration/document identifiers:
- Review type: configuration-review | secure-development-review | privacy-review
- Evidence source labels and redaction status:
- Exclusions: all active testing, external systems, unauthorized assets and production changes; add client specifics.
- Data handling and retention restrictions:
- Intended report audience and owner contact role:

## Findings report
- Scope, method, limitations (offline supplied material only).
- Evidence references with sensitive values replaced by [REDACTED].
- Each finding: ID | observation | evidence reference | severity | confidence | business impact | recommended remediation | proposed verification | unverified assumptions.
- Prioritized roadmap with accountable role, effort and dependency.
- Residual risk and unresolved questions.
- Reviewer approval required. No security guarantee, certification, publication or changes.

### Example (synthetic)
SEC-DEMO-01 | Backup restoration procedure not documented in supplied handbook | Evidence DOC-01 §5 | Medium, low confidence | cannot establish recoverability from documents alone | recommend owner schedule approved restoration exercise | obtain dated exercise record | actual restore status unknown.
