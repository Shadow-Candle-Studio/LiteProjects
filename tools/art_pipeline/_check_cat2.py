"""Is maodie_cat_02 available as a meme yet?"""
import json
import urllib.error
import urllib.request

BASE = ("https://raw.githubusercontent.com/Shadow-Candle-Studio"
        "/LiteProjects/main/cdn")


def head(url):
    req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": "curl"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status, r.headers.get("Content-Length")
    except urllib.error.HTTPError as e:
        return e.code, None
    except Exception as exc:  # noqa: BLE001
        return 0, str(exc)


print("=== files on the CDN ===")
for name in ("textures/maodie_cat_02.png", "memes/maodie_cat_02.json"):
    code, size = head(f"{BASE}/{name}")
    print(f"  {name:<30} {code}" + (f"  {size} bytes" if size else ""))

print()
try:
    req = urllib.request.Request(f"{BASE}/memes/index.json",
                                 headers={"User-Agent": "curl"})
    with urllib.request.urlopen(req, timeout=20) as r:
        idx = json.loads(r.read())
    ids = [m.get("id") for m in idx.get("memes", [])]
    print("=== registered memes ===")
    print(" ", ids)
    print("  maodie_cat_02 registered:", "maodie_cat_02" in ids)
except Exception as exc:  # noqa: BLE001
    print("index read failed:", exc)
