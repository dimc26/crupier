# Security

Crupier runs Claude and real shells on your computer, so its access link is as powerful as your own terminal.

- It listens on `127.0.0.1` only. Do not put it behind a proxy, a tunnel or a shared machine account.
- Every request needs the key in the link. Never paste that link, `~/.crupier/state.json` or `~/.crupier/config.json` in an issue or a screenshot.
- If the link leaks, stop Crupier, remove the `token` line from `~/.crupier/state.json` and start it again: it makes a new key.

## Reporting a problem

Please do not open a public issue. Use **Report a vulnerability** in the Security tab of this repository.

Only the latest version gets fixes.
