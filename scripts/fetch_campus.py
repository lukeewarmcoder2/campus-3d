#!/usr/bin/env python3
"""Fetch IILM Greater Noida campus features from Overpass API into GeoJSON."""

from __future__ import annotations

import argparse
import json
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

DEFAULT_LAT = 28.458628
DEFAULT_LON = 77.494574
DEFAULT_RADIUS = 350
DEFAULT_OUT = Path(__file__).resolve().parent.parent / "public" / "data" / "campus.geojson"

OVERPASS_ENDPOINTS = (
    "https://overpass-api.de/api/interpreter",
    "https://lz4.overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
)

KEEP_TAGS = (
    "name",
    "building",
    "building:levels",
    "height",
    "highway",
    "leisure",
    "natural",
    "amenity",
    "surface",
    "area",
    "width",
    "lanes",
)

POLYGON_LEISURE = {"pitch", "park", "garden", "playground", "sports_centre"}
POLYGON_NATURAL = {"water", "wood"}


def build_query(lat: float, lon: float, radius: int) -> str:
    return (
        "[out:json][timeout:45];\n"
        "(\n"
        f'  way["building"](around:{radius},{lat},{lon});\n'
        f'  relation["building"](around:{radius},{lat},{lon});\n'
        f'  way["highway"](around:{radius},{lat},{lon});\n'
        f'  way["leisure"~"^(pitch|park|garden|playground|sports_centre)$"](around:{radius},{lat},{lon});\n'
        f'  way["natural"~"^(water|wood)$"](around:{radius},{lat},{lon});\n'
        f'  relation["natural"~"^(water|wood)$"](around:{radius},{lat},{lon});\n'
        f'  node["natural"="tree"](around:{radius},{lat},{lon});\n'
        f'  way["amenity"="parking"](around:{radius},{lat},{lon});\n'
        ");\n"
        "out geom;\n"
    )


def fetch_overpass(query: str) -> dict[str, Any]:
    encoded = urllib.parse.urlencode({"data": query}).encode("utf-8")
    errors: list[str] = []
    for url in OVERPASS_ENDPOINTS:
        req = urllib.request.Request(
            url,
            data=encoded,
            headers={
                "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
                "User-Agent": "IILM-Voxel-Campus/0.1",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
            errors.append(f"{url}: {exc}")
    raise RuntimeError("All Overpass endpoints failed:\n" + "\n".join(errors))


def filter_tags(tags: dict[str, Any] | None) -> dict[str, str]:
    if not tags:
        return {}
    return {k: str(tags[k]) for k in KEEP_TAGS if k in tags and tags[k] is not None}


def geom_to_coords(geom: list[dict[str, Any]]) -> list[list[float]]:
    return [[float(pt["lon"]), float(pt["lat"])] for pt in geom]


def coord_key(coord: list[float]) -> tuple[int, int]:
    return (round(coord[0] * 10_000_000), round(coord[1] * 10_000_000))


def is_closed(coords: list[list[float]]) -> bool:
    return len(coords) >= 4 and coord_key(coords[0]) == coord_key(coords[-1])


def is_polygon_way(tags: dict[str, str], coords: list[list[float]]) -> bool:
    if not is_closed(coords):
        return False
    return (
        "building" in tags
        or tags.get("leisure") in POLYGON_LEISURE
        or tags.get("natural") in POLYGON_NATURAL
        or tags.get("amenity") == "parking"
        or tags.get("area") == "yes"
    )


def stitch_rings(segments: list[list[list[float]]]) -> list[list[list[float]]]:
    """Connect open way segments into closed GeoJSON linear rings."""
    rings: list[list[list[float]]] = []
    remaining: list[list[list[float]]] = []

    for seg in segments:
        if len(seg) < 2:
            continue
        if is_closed(seg):
            rings.append(seg)
        else:
            remaining.append(list(seg))

    while remaining:
        chain = remaining.pop(0)
        progressed = True
        while progressed and not is_closed(chain):
            progressed = False
            tail = coord_key(chain[-1])
            for idx, candidate in enumerate(remaining):
                head = coord_key(candidate[0])
                end = coord_key(candidate[-1])
                if head == tail:
                    chain.extend(candidate[1:])
                    remaining.pop(idx)
                    progressed = True
                    break
                if end == tail:
                    chain.extend(reversed(candidate[:-1]))
                    remaining.pop(idx)
                    progressed = True
                    break
        if len(chain) >= 4:
            if not is_closed(chain):
                chain.append(chain[0])
            rings.append(chain)

    return rings


def relation_to_feature(
    elem: dict[str, Any],
    tags: dict[str, str],
) -> dict[str, Any] | None:
    outer_segs: list[list[list[float]]] = []
    inner_segs: list[list[list[float]]] = []
    for member in elem.get("members", []):
        if member.get("type") != "way" or not member.get("geometry"):
            continue
        coords = geom_to_coords(member["geometry"])
        role = member.get("role", "outer")
        if role == "inner":
            inner_segs.append(coords)
        else:
            outer_segs.append(coords)

    outer_rings = stitch_rings(outer_segs)
    if not outer_rings:
        return None
    inner_rings = stitch_rings(inner_segs)

    if len(outer_rings) == 1:
        geometry: dict[str, Any] = {
            "type": "Polygon",
            "coordinates": [outer_rings[0], *inner_rings],
        }
    else:
        polygons = [[ring] for ring in outer_rings]
        if inner_rings:
            polygons[0].extend(inner_rings)
        geometry = {"type": "MultiPolygon", "coordinates": polygons}

    return {
        "type": "Feature",
        "id": f"relation/{elem['id']}",
        "properties": tags,
        "geometry": geometry,
    }


def overpass_to_geojson(data: dict[str, Any]) -> dict[str, Any]:
    features: list[dict[str, Any]] = []
    for elem in data.get("elements", []):
        tags = filter_tags(elem.get("tags"))
        if not tags:
            continue
        elem_type = elem.get("type")

        if elem_type == "node" and "lat" in elem and "lon" in elem:
            features.append(
                {
                    "type": "Feature",
                    "id": f"node/{elem['id']}",
                    "properties": tags,
                    "geometry": {
                        "type": "Point",
                        "coordinates": [float(elem["lon"]), float(elem["lat"])],
                    },
                }
            )
        elif elem_type == "way" and elem.get("geometry"):
            coords = geom_to_coords(elem["geometry"])
            if len(coords) < 2:
                continue
            if is_polygon_way(tags, coords):
                geometry = {"type": "Polygon", "coordinates": [coords]}
            else:
                geometry = {"type": "LineString", "coordinates": coords}
            features.append(
                {
                    "type": "Feature",
                    "id": f"way/{elem['id']}",
                    "properties": tags,
                    "geometry": geometry,
                }
            )
        elif elem_type == "relation":
            feat = relation_to_feature(elem, tags)
            if feat is not None:
                features.append(feat)

    return {"type": "FeatureCollection", "features": features}


def summarize(features: list[dict[str, Any]]) -> str:
    counts = {
        "building": 0,
        "highway": 0,
        "leisure": 0,
        "water": 0,
        "wood": 0,
        "tree": 0,
        "parking": 0,
    }
    for feat in features:
        props = feat.get("properties", {})
        if "building" in props:
            counts["building"] += 1
        elif "highway" in props:
            counts["highway"] += 1
        elif props.get("amenity") == "parking":
            counts["parking"] += 1
        elif props.get("natural") == "water":
            counts["water"] += 1
        elif props.get("natural") == "wood":
            counts["wood"] += 1
        elif props.get("natural") == "tree":
            counts["tree"] += 1
        elif "leisure" in props:
            counts["leisure"] += 1
    parts = [f"{k}={v}" for k, v in counts.items()]
    return f"total={len(features)} ({', '.join(parts)})"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--lat", type=float, default=DEFAULT_LAT)
    parser.add_argument("--lon", type=float, default=DEFAULT_LON)
    parser.add_argument("--radius", type=int, default=DEFAULT_RADIUS)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    query = build_query(args.lat, args.lon, args.radius)
    print(f"Fetching Overpass data around ({args.lat}, {args.lon}) r={args.radius}m...")
    raw = fetch_overpass(query)
    geojson = overpass_to_geojson(raw)

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(geojson, separators=(",", ":")), encoding="utf-8")
    size_kb = args.out.stat().st_size / 1024.0
    print(f"Wrote {args.out} ({size_kb:.1f} KB) — {summarize(geojson['features'])}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
