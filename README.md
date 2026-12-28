# DeskFlow

A lightweight request tracker for teams. Each team gets a desk with its own request form,
statuses and turnaround times (SLAs). Plain Python and SQLite, no packages to install.

- Board, list and side panel with comments, internal notes and @mentions
- SLAs in working days or hours, overdue flags, time logging
- Roles per desk: lead, member, requester; admins see everything
- Email alerts over SMTP
- Bit, a small helper that answers "when will my request be done?" without any AI service

## Try it

```bash
python demo.py          # http://localhost:8960
python -m unittest test_app
```

The demo sign-in is fake and only for your own machine.

## Run it for real

`app.py` does not log people in by itself. Set `AUTH_URL` to a small service that reads the
`session` cookie and returns `{"email": "...", "name": "..."}`, and serve its `/login` and `/logout`.
Run it under the `/deskflow/` path behind an HTTPS reverse proxy.

| Variable | Meaning |
|---|---|
| `TEAM`, `ADMIN` | Comma-separated emails |
| `ORIGIN` | The public address, used to check form posts and in email links |
| `MAIL_DOMAIN` | Who can be added and @mentioned (default `example.com`; also change it in `static/app.js`) |
| `TZ_OFFSET` | Hours from UTC for SLA dates |
| `DB`, `PORT` | Database file and port |
| `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_HOST`, `SMTP_PORT`, `MAIL_FROM` | Email; leave empty to send none |

Teach Bit by editing `static/knowledge.json`: `["question one|question two", "answer"]`.

## License

[MIT](LICENSE)
