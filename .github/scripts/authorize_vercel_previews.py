"""Authorize only ready, same-repository preview aliases posted by Vercel."""
import base64
import binascii
import json
import os
import re
import sys
from urllib.request import Request, urlopen

REPO = "sdeka1997/eqm-tracker"
VERCEL_BOT_ID = 35613825
VERCEL_PROJECT_ID = "prj_nN7rrmdEHTHwf2eBnH57IYrjXbPe"
PREVIEW_HOST = re.compile(r"eqm-tracker-git-[a-z0-9-]+-sdeka1997s-projects\.vercel\.app")
CONFIG_URL = "https://identitytoolkit.googleapis.com/admin/v2/projects/atmos-tracker-11612/config"


def request_json(url, token, *, body=None, headers=None):
    request = Request(
        url, data=json.dumps(body).encode() if body is not None else None,
        method="PATCH" if body is not None else "GET",
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json", **(headers or {})},
    )
    with urlopen(request, timeout=30) as response:
        return json.load(response)


def github_pages(path, token):
    page = 1
    while True:
        rows = request_json(
            f"https://api.github.com/repos/{REPO}/{path}&per_page=100&page={page}", token,
            headers={"Accept": "application/vnd.github+json"},
        )
        yield from rows
        if len(rows) < 100:
            return
        page += 1


def preview_hosts(comment):
    if (comment.get("user") or {}).get("id") != VERCEL_BOT_ID:
        return set()
    body = comment.get("body") or ""
    metadata = re.search(r"^\[vc\]: #[^:\s]+:([A-Za-z0-9+/=]+)$", body, re.MULTILINE)
    if not metadata:
        return set()
    try:
        payload = json.loads(base64.b64decode(metadata[1], validate=True))
    except (ValueError, binascii.Error):
        return set()
    if not isinstance(payload, dict) or not isinstance(payload.get("projects"), list):
        return set()
    hosts = set()
    for project in payload["projects"]:
        if not isinstance(project, dict) or project.get("projectId") != VERCEL_PROJECT_ID:
            continue
        host = project.get("previewUrl")
        if (
            project.get("nextCommitStatus") == "DEPLOYED"
            and isinstance(host, str)
            and PREVIEW_HOST.fullmatch(host)
            and f"[Preview](https://{host})" in body
        ):
            hosts.add(host)
    return hosts


def discover():
    token = os.environ["GH_TOKEN"]
    hosts = set()
    # Scan open PRs on each run so a superseded queued run doesn't lose a hostname.
    for pull in github_pages("pulls?state=open&base=main", token):
        if (pull["head"].get("repo") or {}).get("full_name") != REPO:
            continue
        for comment in github_pages(f"issues/{pull['number']}/comments?sort=created", token):
            hosts.update(preview_hosts(comment))
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        print(f"hosts={json.dumps(sorted(hosts), separators=(',', ':'))}", file=output)


def authorize():
    hosts = set(json.loads(os.environ["PREVIEW_HOSTS"]))
    if any(not PREVIEW_HOST.fullmatch(host) for host in hosts):
        raise ValueError("Unexpected Vercel preview hostname")
    token = os.environ["GOOGLE_ACCESS_TOKEN"]
    existing = request_json(CONFIG_URL, token)["authorizedDomains"]
    additions = sorted(hosts - set(existing))
    if not additions:
        print("All ready previews are already authorized.")
        return
    updated = request_json(
        CONFIG_URL + "?updateMask=authorizedDomains", token,
        body={"authorizedDomains": existing + additions},
    )
    if not set(existing + additions).issubset(updated["authorizedDomains"]):
        raise RuntimeError("Firebase did not return the expected authorized domains")
    print(f"Authorized {len(additions)} Vercel preview hostname(s).")


if __name__ == "__main__":
    {"discover": discover, "authorize": authorize}[sys.argv[1]]()
