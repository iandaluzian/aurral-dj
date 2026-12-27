"""Étapes du test de mise à jour. Lancé par upgrade.sh : upgrade.py <étape> <port> <dossier>."""
import json, os, secrets, sys, time, urllib.error, urllib.request

step, port, data = sys.argv[1:4]
kept = os.path.join(data, "upgrade.json")
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
token = None


def call(method, route, body=None):
    headers = {"Content-Type": "application/json", **({"Authorization": "Bearer " + token} if token else {})}
    payload = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(f"http://127.0.0.1:{port}/api{route}", payload, headers, method=method)
    try:
        with opener.open(request, timeout=130) as response:
            raw = response.read()
            return response.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode()[:300]


def check(label, ok, detail=""):
    print("ok  " if ok else "FAIL", f"[{step}]", label, "" if ok else detail)
    if not ok:
        sys.exit(1)


def sections():
    status, page = call("GET", "/plugins/aurral-dj/page?key=home")
    check("la page s'ouvre", status == 200, page)
    return {section["id"]: section for section in page["sections"]}


def start(request):
    result = call("POST", "/plugins/aurral-dj/actions/start", {"page": "home", "sectionId": "start", "values": {"request": request, "discovery": "balanced"}})
    check(f"Start ({request})", result[0] == 200, result)
    return result[1]["destination"]["playlistId"]


def titles():
    return [item["title"] for item in sections()["session"]["items"]]


# Aurral supprime par une file d'attente : attendre, 15 s au plus
def deleted(playlist):
    for _ in range(30):
        if call("GET", f"/playlists/jobs/{playlist}")[0] == 404:
            return True
        time.sleep(0.5)
    return False


for _ in range(120):
    try:
        call("GET", "/health")
        break
    except OSError:
        time.sleep(0.5)

if step == "avant":
    saved = {"password": "Test-" + secrets.token_urlsafe(16)}
    check("compte", call("POST", "/onboarding/complete", {"authUser": "tester", "authPassword": saved["password"]})[0] == 200)
else:
    with open(kept) as file:
        saved = json.load(file)
token = call("POST", "/auth/login", {"username": "tester", "password": saved["password"]})[1]["token"]
if step == "avant":
    check("activation", call("PUT", "/plugins/aurral-dj", {"enabled": True})[0] == 200)

plugin = next(item for item in call("GET", "/plugins")[1]["plugins"] if item["id"] == "aurral-dj")
version = plugin.get("version") or plugin["manifest"]["version"]
check(f"version {version}", (version == os.environ["OLD_VERSION"]) == (step != "nouvelle"), version)

if step == "avant":
    saved["playlist"] = start("Steely Dan")
    call("POST", "/plugins/aurral-dj/actions/never", {"page": "home", "payload": {"name": "Toto"}})
    saved["titles"] = titles()
else:
    check("même session affichée", titles() == saved["titles"], saved["titles"])
    check("même artiste bloqué", [item["title"] for item in sections()["blocked"]["items"]] == ["Toto"])
    previous = saved["playlist"]
    saved["playlist"] = start("reggae" if step == "nouvelle" else "Steely Dan")
    check("playlist de l'autre version supprimée", deleted(previous))
    saved["titles"] = titles()
    check("artiste toujours bloqué", "blocked" in sections())
with open(kept, "w") as file:
    json.dump(saved, file)
