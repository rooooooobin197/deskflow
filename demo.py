"""Try DeskFlow on your own machine: python demo.py, then open http://localhost:8960

Sign-in here is FAKE (type any @example.com address). It only listens on 127.0.0.1. For real use,
point AUTH_URL at a service that checks the cookie and returns {"email": ..., "name": ...}.
"""
import json
import os
import urllib.parse

PORT = int(os.environ.setdefault("PORT", "8960"))
os.environ.setdefault("ORIGIN", f"http://localhost:{PORT}")
os.environ.setdefault("TEAM", "admin@example.com")

import app  # noqa: E402  (reads the settings above)

FORM = b"""<!doctype html><meta charset="utf-8"><title>Demo sign-in</title>
<form style="font:16px system-ui;max-width:22rem;margin:20vh auto">
<p>Demo sign-in, no password. Try admin@example.com.</p>
<input type="email" name="email" value="admin@example.com" aria-label="Email" required> <button>Sign in</button></form>"""


class Demo(app.Handler):
    def do_GET(self):
        url = self.route()
        query = dict(urllib.parse.parse_qsl(url.query))
        if url.path == "/api/auth":
            email = self.headers.get("Cookie", "").partition("session=")[2].split(";")[0]
            email = urllib.parse.unquote(email)
            return self.json({"email": email, "labs": False}) if email.endswith("@example.com") else self.send(401)
        if url.path in ("/login", "/logout"):
            email = query.get("email", "")
            if url.path == "/login" and not email:
                return self.send(200, FORM, "text/html; charset=utf-8")
            cookie = f"session={urllib.parse.quote(email, safe='@.')}; Path=/; HttpOnly; SameSite=Lax"
            return self.send(302, headers=[("Location", "/"), ("Set-Cookie", cookie)])
        super().do_GET()


if __name__ == "__main__":
    app.AUTH_URL = f"http://127.0.0.1:{PORT}/api/auth"
    print(f"DeskFlow demo on http://localhost:{PORT}")
    app.ThreadingHTTPServer(("127.0.0.1", PORT), Demo).serve_forever()
