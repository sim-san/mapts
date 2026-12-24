# Security

Please report a vulnerability privately through [GitHub security advisories](https://github.com/sim-san/mapts/security/advisories/new), not in a public issue. Include the affected package (`mapts`, `@mapts/core` or `@mapts/uplot`) and version, and the steps to reproduce.

Only the latest release of each package gets fixes. The trust boundary is the Python server: it validates every request before it reaches DuckDB (see `docs/protocol.md`), so a request that gets past that validation is the most important kind of report.
