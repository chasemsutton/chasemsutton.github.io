"""Generate the village ID lookup from the reference release and pinned game data."""
import json, re, sys
from pathlib import Path
from urllib.request import urlopen

def read(path):
    return json.loads(path.read_text(encoding="utf8"))


def exports(repo, manifest):
    for source, spec in manifest["sources"].items():
        for filename in spec["files"]:
            cached = repo / ".game-data" / source / spec["ref"] / Path(filename).name
            if cached.exists():
                yield read(cached)
            else:
                url = f"https://raw.githubusercontent.com/{spec['repo']}/{spec['ref']}/{filename}"
                with urlopen(url, timeout=45) as response:
                    yield json.load(response)


def norm(name):
    return re.sub(r"/(Builder Base|Home Village)$", "", name).lower().replace("’", "'").replace("walls", "wall")


def catalog(site, sources, shop):
    levels = read(site / "data/levels.json")
    if levels["version"] != 1:
        raise ValueError("Review the new levels schema before publishing")
    lookup = {}
    for cat in levels["categories"]:
        key = cat["id"]
        if key in ("supercharge", "super"):
            continue
        units = {u["n"]: u for u in read(site / f"data/{key}.json")["units"]}
        for item in cat["items"]:
            name = item["name"]
            unit = units[name]
            rows = {}
            hall = "bh" if cat["village"] == "builder" else "th"
            for r in item["levels"]:
                # The Prospector has a single level with no listed cost.
                if r.get(hall) and (r.get("cost") is not None or key == "helpers"):
                    rows.setdefault(r["level"], {k: r.get(k) for k in
                        ("cost", "resource", "payment", "time", "seconds", hall, "lab", "hh", "ph", "bs", "starLab") if k in r})
            lookup[cat["village"], norm(name)] = dict(
                name=name, category=key, group=cat["label"], levels=rows,
                **{k: unit[k] for k in ("hero", "rarity") if k in unit},
                image=unit.get("av"), images={lv: v.get("url") for lv, v in unit.get("levelImages", {}).items()})
    index = {}
    for source in sources:
        for kind in ("items", "troops", "heroes", "spells", "pets", "equipment"):
            for entry in source.get(kind, []):
                village = entry.get("village", entry.get("village_type", "home"))
                name = entry["name"]
                if kind == "items" and name in ("Battle Machine", "Battle Copter"):
                    name += " Altar"
                name = name.replace("\ufffd", "'")
                item = lookup.get(("home" if village == "home" else "builder", norm(name)))
                index[str(entry.get("_id", entry.get("id")))] = item or {"name": name, "levels": {}}
                if 93000000 <= entry.get("_id", entry.get("id", 0)) <= 93000003:
                    index[str(entry.get("_id", entry.get("id")))].update(
                        helper=True, group="Helpers", image=f"helpers/{name.lower().replace(' ', '_')}.webp")
    # The pinned units dump predates Blizzard Axe. Prefer upstream once it catches up.
    index.setdefault("90000063", lookup["home", "blizzard axe"])
    # character_items index 62, verified against the 19.32.20 game-file record:
    # https://github.com/Sir-Teo/web-coc/blob/080e86c57a3bf3ce303c3d862ca96cffde094b34/reference/equipment/shield-brooch-19.json
    # Keep upgrade data pending until the shared Reference tables include it.
    index.setdefault("90000062", dict(name="Shield Brooch", group="Hero Equipment",
        levels={}, image="helpers/shield-brooch.png", note="Reference data pending"))
    for key, expected in [("1000001", "Town Hall"), ("1000034", "Builder Hall"), ("28000000", "Barbarian King")]:
        if index[key]["name"] != expected or not index[key]["levels"]:
            raise ValueError("Missing required reference entry " + expected)
    for key, limits in shop["limits"].items():
        if index.get(key, {}).get("levels", {}).get(1):
            index[key]["limits"] = limits
    for key, ingredients in shop["merges"].items():
        if index.get(key, {}).get("limits"):
            index[key]["merge"] = ingredients
    return index



if __name__ == "__main__":
    root = Path(__file__).resolve().parents[1]
    site = root / "clash" if (root / "clash/data/levels.json").exists() else root
    repo = Path(sys.argv[1]) if len(sys.argv)>1 else root
    spec = root / "scripts/game-data-manifest.json"
    sources = read(spec)["sources"] if spec.exists() else read(root / "scripts/planner-sources.json")
    index = catalog(site, exports(repo, {"sources":sources}), read(root / "scripts/planner-shop.json"))
    (site/"data/planner.json").write_text(json.dumps(index,separators=(",",":"))+"\n",encoding="utf8")
    print(len(index), "village IDs")
