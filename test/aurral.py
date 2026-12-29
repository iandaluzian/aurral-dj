"""Vérifie toutes les actions du plugin par l'API d'Aurral. Lancé par aurral.sh."""
import glob, json, os, secrets, shutil, subprocess, sys, time
import urllib.error, urllib.parse, urllib.request

port, data, history = sys.argv[1:4]
library = f"{os.path.dirname(data)}/library"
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


# Aurral supprime par une file d'attente : attendre, 15 s au plus
def deleted(playlist):
    for _ in range(30):
        if call("GET", f"/playlists/jobs/{playlist}")[0] == 404:
            return True
        time.sleep(0.5)
    return False


# Fichiers muets de 5 s aux titres les plus connus d'un artiste : l'ancrage du bloc en fait partie
def fill_library(artist):
    with urllib.request.urlopen("https://api.deezer.com/search/artist?limit=1&q=" + urllib.parse.quote(artist)) as answer:
        found = json.load(answer)["data"][0]["id"]
    with urllib.request.urlopen(f"https://api.deezer.com/artist/{found}/top?limit=50") as answer:
        songs = json.load(answer)["data"]
    folder = f"{library}/{artist}/Album"
    os.makedirs(folder)
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono", "-t", "5", f"{folder}/0.mp3"], check=True)
    for i, song in enumerate(songs, 1):
        tags = {"artist": artist, "album_artist": artist, "album": "Album", "title": song["title"], "track": i}
        pairs = [part for name, value in tags.items() for part in ("-metadata", f"{name}={value}")]
        subprocess.run(["ffmpeg", "-v", "error", "-i", f"{folder}/0.mp3", "-c", "copy", *pairs, f"{folder}/{i}.mp3"], check=True)
    os.remove(f"{folder}/0.mp3")
    call("POST", "/library/refresh", {"mode": "full"})
    for _ in range(180):  # Aurral complète les fiches en ligne : parfois plus de 30 s
        artists = call("GET", f"/library/artists?limit=100&offset=0&t={time.time()}")[1]
        if artists and call("GET", "/library/refresh")[1]["jobId"] is None:
            return True
        time.sleep(0.5)
    return False


# Sauf les pochettes de playlists, qu'Aurral dessine lui-même
def library_files():
    files = glob.glob(f"{library}/**/*", recursive=True)
    return sorted(f for f in files if not (f.startswith(f"{library}/_playlists/") and f.endswith(".webp")))


def sections(name="home"):
    status, page = call("GET", f"/plugins/aurral-dj/page?key={name}")
    check("page", status == 200, page)
    return {section["id"]: section for section in page["sections"]}


def saved_session():
    return json.load(open(glob.glob(f"{data}/plugin-data/aurral-dj/users/*/state.json")[0]))["session"]


def block_songs(index):
    return saved_session()["blocks"][index]["tracks"]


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
result = start("bossa nova")
check("autre genre", result[0] == 200, result)

# Aurral ne donne que 100 écoutes à la fois
for n in range(150):
    played = {"trackId": f"t{n}", "artist": "Steely Dan", "title": f"Titre {n}", "playedAt": 1600000000000 + n * 1000}
    result = call("POST", "/play-events", played)
check("150 écoutes enregistrées dans Aurral", result[0] == 201, result)
excluded = {"key": 'track:["steely dan","titre 1"]', "excluded": True}
check("titre exclu des goûts dans Aurral", call("PUT", "/play-events/taste-exclusions", excluded)[0] == 204)

if history:
    folder = f"{data}/plugin-data/aurral-dj/spotify/tester/export"
    os.makedirs(folder)
    for file in glob.glob(f"{history}/*.json"):
        shutil.copy(file, folder)
    check("historique trouvé", "found" in sections()["taste"]["body"])
    began = time.time()
    result = start()
else:
    check("bibliothèque de test lue par Aurral", fill_library("Steely Dan"))
    began = time.time()
    result = start("Steely Dan")
elapsed = time.time() - began
check(f"session en {elapsed:.0f} s", result[0] == 200 and elapsed < 90, result)
stub = os.environ.get("STUB_PREVIEWS")
message = result[1]["message"]
check("message : " + message, ("short clips" in message) == (not stub))
first = result[1]["destination"]["playlistId"]

if history:
    # La session suivante se prépare après la réponse, puis sert au Start d'après
    for _ in range(120):
        with open(f"{data}/logs/aurral.log") as log:
            if any("next {" in line for line in log):
                break
        time.sleep(0.5)
    check("session suivante préparée", bool(glob.glob(f"{data}/plugin-data/aurral-dj/users/*/next.json")))
    began = time.time()
    result = start()
    check(f"session préparée en {time.time() - began:.0f} s", result[0] == 200 and time.time() - began < 30, result)
    first = result[1]["destination"]["playlistId"]

items = sections()["session"]["items"]
_, tracks = call("GET", f"/playlists/jobs/{first}?limit=100")
reasons = [track["reason"] for track in tracks]
order = [name for i, name in enumerate(reasons) if i == 0 or name != reasons[i - 1]]
check(f"ordre des blocs ({len(items)} blocs, {len(tracks)} titres)", order == [item["title"] for item in items])

files = library_files()
saved = json.load(open(glob.glob(f"{data}/plugin-data/aurral-dj/users/*/state.json")[0]))
songs = [song for block in saved["session"]["blocks"] for song in block["tracks"]]
if stub:
    # La règle de test/stub-preview.ts : ces titres n'ont pas de version entière
    missing = [song for song in songs if song["status"] == "full" and sum(map(ord, song["title"])) % 5 == 0]
    check("aucun titre vérifié sans version entière", not missing, missing)
else:
    check("la page dit quoi vérifier", any(item["id"] == "previews" for item in sections()["playback"]["items"]))
if not history:
    owned = [song for song in songs if song["status"] == "library"]
    check("titre de la bibliothèque reconnu", any(song["artist"] == "Steely Dan" for song in owned), saved["session"])

names = [song["title"].lower() for song in songs]
check("aucun titre répété", len(set(names)) == len(names), sorted(names))

seed = next(item for item in items if item["actions"])["actions"][0]["payload"]
result = action("more", payload=seed)
check("More like this", result[0] == 200, result)
check("ancienne playlist remplacée", deleted(first))
check("lecture pas encore mesurée", sections()["playback"]["items"][0]["title"] == "Not measured")
mark = {"payload": {"at": None, "block": 0}, "values": {"why": "familiar", "note": "test"}}
mark["payload"] = next(a for a in sections()["session"]["items"][0]["actions"] if a["id"] == "misfit")["payload"]
result = action("misfit", **mark)
check("Bad mix", result[0] == 200, result)
marked = sections()["marked"]["items"]
check("bloc marqué affiché", len(marked) == 1 and "Too familiar" in marked[0]["label"] and "Note: test" in marked[0]["value"], marked)
result = action("misfit", payload=mark["payload"])
check("Bad mix sans raison", result[0] == 200, result)
# Sans l'historique des sessions, seule la marque peut écarter ces titres
state_file = glob.glob(f"{data}/plugin-data/aurral-dj/users/*/state.json")[0]
saved = json.load(open(state_file))
saved["recent"] = []
json.dump(saved, open(state_file, "w"))
marked_songs = {(song["artist"], song["title"]) for song in block_songs(0)}
result = action("more", payload=seed)
check("session après Bad mix", result[0] == 200, result)
again = {(song["artist"], song["title"]) for i in range(len(saved_session()["blocks"])) for song in block_songs(i)}
check("titres du bloc marqué absents", not marked_songs & again, marked_songs & again)
saved_block = sections("history")["session-0"]["items"][0]["actions"][0]
result = action("save", payload=saved_block["payload"])
check("Save block", result[0] == 200 and "Saved" in result[1]["message"], result)
kept = result[1]["destination"]["playlistId"]
again = action("save", payload=saved_block["payload"])
check("Save block une seconde fois", again[0] == 200, again)
check("Save block : 5 titres, aucun fichier", len(call("GET", f"/playlists/jobs/{kept}?limit=100")[1]) >= 4 and library_files() == files)
result = start("reggae")
check("le bloc gardé survit à la session suivante", result[0] == 200 and not deleted(kept), result)
# Aurral écrit un fichier .m3u par playlist : retirer les deux gardées, pour comparer la bibliothèque
for playlist in (kept, again[1]["destination"]["playlistId"]):
    call("DELETE", f"/playlists/static-playlists/{playlist}")
    check("playlist gardée retirée", deleted(playlist))
if history:
    for item in sections()["quick"]["items"]:
        result = action("quick", payload=item["actions"][0]["payload"])
        check(f"départ {item['id']}", result[0] == 200, result)
        print([block["title"] for block in saved_session()["blocks"]])
for to in ("calmer", "livelier", "familiar", "else"):
    began = time.time()
    before = saved_session()
    result = action("turn", values={"to": to})
    if to == "else" and not history:
        # Les écoutes de test ne connaissent qu'un artiste
        check("Change direction, else", result[0] == 200 or "enough of your taste" in str(result[1]), result)
        continue
    check(f"Change direction, {to}, en {time.time() - began:.0f} s", result[0] == 200 and time.time() - began < 90, result)
    made = saved_session()
    check(f"  {made['request']} : {len(made['blocks'])} blocs", made["at"] != before["at"] and len(made["blocks"]) >= 4, made)
check("direction inconnue refusée", action("turn", values={"to": "x"})[0] >= 400)

if history:
    # Une découverte de DJ écoutée il y a 10 jours revient dans la session suivante. Un titre que la doublure de YouTube connaît
    known = any('"Rainbow In The Dark"' in open(file, encoding="utf8").read() for file in glob.glob(f"{history}/*.json"))
    check("titre d'essai absent de l'historique", not known)
    users = os.path.dirname(state_file)
    file = f"{users}/served.json"
    old = int((time.time() - 10 * 86400) * 1000)
    served = json.load(open(file))
    served["dio|rainbowinthedark"] = old
    json.dump(served, open(file, "w"))
    played = {"trackId": "find", "artist": "Dio", "title": "Rainbow In The Dark", "playedAt": old + 3600000}
    check("écoute de la découverte", call("POST", "/play-events", played)[0] == 201)
    if os.path.exists(f"{users}/next.json"):
        os.remove(f"{users}/next.json")
    result = start()
    check("session avec la découverte", result[0] == 200, result)
    titles = [block["title"] for block in saved_session()["blocks"]]
    check("la découverte revient", "Once more: Rainbow In The Dark" in titles, titles)
result = action("check")
check("Check playback", result[0] == 200 and result[1]["message"].startswith("24 songs"), result)
# Aurral écrit les messages d'un plugin dans son fichier journal, pas sur la console
with open(f"{data}/logs/aurral.log") as log:
    lines = [json.loads(line)["msg"] for line in log if "session {" in line]
print("\n".join(lines))
heard = json.loads(lines[-1].removeprefix("session "))
check("tout l'historique d'Aurral lu", heard["plays"] == (151 if history else 150) and heard["excluded"] == 1, heard)
served = json.load(open(state_file.replace("state.json", "served.json")))
check("titres proposés par DJ retenus", len(served) >= 25, len(served))
check("artistes de départ retenus, 4 sessions", 1 <= len(json.load(open(state_file))["openers"]) <= 4)
check("une ligne de journal par session", len(lines) >= (8 if history else 6), lines)
for line in map(lambda text: json.loads(text.removeprefix("session ")), lines):
    if stub:  # un titre reste sans vérification seulement quand le nombre de recherches est atteint
        check("titres sans vérification : le strict reste", line["lookups"] <= 10 and (line["unknown"] == 0 or line["lookups"] == 10), line)
# Sans yt-dlp, Aurral refuse sans chercher ; avec la doublure, il répond en 300 ms
expected = "0 refused, 0 not reached" if stub else "Refused at once after 0 lookups"
check("diagnostic : " + result[1]["message"], expected in result[1]["message"], expected)
check("diagnostic gardé sur la page", sections()["playback"]["items"][-1]["detail"] == result[1]["message"])
action("never", payload={"name": seed["name"]})
check("Never this artist", "blocked" in sections())
action("allow", payload={"name": seed["name"]})
check("Allow again", "blocked" not in sections())
check("aucun téléchargement", call("GET", "/playlists/wanted") == (200, []))
check("bibliothèque inchangée", library_files() == files, set(library_files()) ^ set(files))
# En dernier : une panne d'un service extérieur ne cache pas le reste
for line in map(lambda text: json.loads(text.removeprefix("session ")), lines):
    check("services en plus : aucune panne", line["lb"] <= 6 and line["lbOk"] and line["rbOk"], line)
