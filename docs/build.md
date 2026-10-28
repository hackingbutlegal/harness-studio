# Build

## Recommendation rules

The Build page lists every component in build order, so a component always comes after the
ones it needs. Each entry says whether to include it and why. The rules read the facts
detection stored in the config (`detected`); when there are none, the defaults apply.

| Component             | Include    | When                                                      |
| --------------------- | ---------- | --------------------------------------------------------- |
| External Integrations | `no`       | No `originRemote` and no `slug` in the component settings |
| Deterministic Tools   | `optional` | semgrep is not installed                                  |
| Skills, Model Routing | `optional` | Always                                                    |
| Everything else       | `yes`      | Default                                                   |

The reason text is chosen in this order: Local Validation names the run method (no compose
file, or the compose file path); Operational Interfaces lists the package.json scripts;
Deterministic Tools without semgrep says the check reports not established until it is
installed; External Integrations without a remote says there is no hosted repo; a component
whose dependency is included says "needs <Title>, which is listed above"; anything else says
"default for every target".
