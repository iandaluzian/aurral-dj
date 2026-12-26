"""Vérifie toutes les actions du plugin par l'API d'Aurral. Lancé par aurral.sh."""
import glob, json, os, secrets, shutil, sys, time
import urllib.error, urllib.request

port, data, history = sys.argv[1:4]
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
token = None


def call(method, route, body=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    payload = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(f"http://127.0.0.1:{port}/api{route}", payload, headers, method=method)
    try:
        with opener.open(request, timeout=130) as response:
            raw = response.read()
            return response.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode()[:300]


def check(label, ok, detail=""):
    print("ok  " if ok else "FAIL", label, "" if ok else detail)
    if not ok:
        sys.exit(1)


def action(name, **extra):
    return call("POST", f"/plugins/aurral-dj/actions/{name}", {"page": "home", **extra})


def start(request=""):
    return action("start", sectionId="start", values={"request": request, "discovery": "balanced"})


def sections():
    status, page = call("GET", "/plugins/aurral-dj/page?key=home")
    check("page", status == 200, page)
    return {section["id"]: section for section in page["sections"]}


for _ in range(60):
    try:
        call("GET", "/health")
        break
    except OSError:
        time.sleep(1)

password = "Test-" + secrets.token_urlsafe(16)
check("compte", call("POST", "/onboarding/complete", {"authUser": "tester", "authPassword": password})[0] == 200)
token = call("POST", "/auth/login", {"username": "tester", "password": password})[1]["token"]
check("activation", call("PUT", "/plugins/aurral-dj", {"enabled": True})[0] == 200)
result = call("POST", "/plugins/aurral-dj/test")
check("Test (Deezer)", result[0] == 200, result)

check("historique absent signalé", "Not added" in sections()["taste"]["body"])
check("sans goûts : erreur claire", "know your taste" in str(start()[1]))
result = start("zxqwv plorf")
check("demande absurde : erreur claire", "Not enough" in str(result[1]), result)
result = start("reggae")
check("genre", result[0] == 200, result)

if history:
    folder = f"{data}/plugin-data/aurral-dj/spotify/tester/export"
    os.makedirs(folder)
    for file in glob.glob(f"{history}/*.json"):
        shutil.copy(file, folder)
    check("historique trouvé", "found" in sections()["taste"]["body"])
    began = time.time()
    result = start()
else:
    began = time.time()
    result = start("Steely Dan")
check(f"session en {time.time() - began:.0f} s", result[0] == 200, result)
first = result[1]["destination"]["playlistId"]

items = sections()["session"]["items"]
_, tracks = call("GET", f"/playlists/jobs/{first}?limit=100")
reasons = [track["reason"] for track in tracks]
order = [name for i, name in enumerate(reasons) if i == 0 or name != reasons[i - 1]]
check(f"ordre des blocs ({len(items)} blocs, {len(tracks)} titres)", order == [item["title"] for item in items])

seed = next(item for item in items if item["actions"])["actions"][0]["payload"]
result = action("more", payload=seed)
check("More like this", result[0] == 200, result)
time.sleep(2)
check("ancienne playlist remplacée", call("GET", f"/playlists/jobs/{first}")[0] == 404)
action("never", payload={"name": seed["name"]})
check("Never this artist", "blocked" in sections())
action("allow", payload={"name": seed["name"]})
check("Allow again", "blocked" not in sections())
check("aucun téléchargement", call("GET", "/playlists/wanted") == (200, []))
