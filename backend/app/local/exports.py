"""CSV bill-of-materials export from canvas components."""
from __future__ import annotations

import csv
import io
from typing import Any


def _parse_components(raw: Any) -> list[dict[str, Any]]:
    if isinstance(raw, str):
        import json

        raw = json.loads(raw or "[]")
    if not isinstance(raw, list):
        return []
    return [c for c in raw if isinstance(c, dict)]


def components_to_bom_csv(components: Any, metadata: dict[str, Any] | None = None) -> str:
    """Turn canvas components into a grouped CSV BOM.

    Columns: Designators, Quantity, Component ID, Name, Category, Value/Key, Properties.
    Rows are grouped by component id + primary value/key property.
    """
    comps = _parse_components(components)
    meta = metadata or {}
    groups: dict[tuple[str, str], dict[str, Any]] = {}
    for idx, comp in enumerate(comps, start=1):
        mid = str(comp.get("metadataId") or comp.get("type") or "unknown")
        info = meta.get(mid) or {}
        props = comp.get("properties") or {}
        value = ""
        for key in ("value", "resistance", "capacitance", "voltage", "ratedVoltage", "partNumber", "color"):
            v = props.get(key)
            if isinstance(v, (int, float)) and v != 0:
                value = str(v)
                break
            if isinstance(v, str) and v.strip():
                value = v.strip()
                break
        designator = str(comp.get("reference") or comp.get("label") or f"U{idx}")
        key = (mid, value)
        grp = groups.setdefault(
            key,
            {
                "designators": [],
                "mid": mid,
                "name": str(info.get("name") or mid.replace("-", " ").title()),
                "category": str(info.get("category") or "other"),
                "value": value,
                "props": [],
            },
        )
        grp["designators"].append(designator)
        prop_str = "; ".join(
            f"{k}={v}"
            for k, v in props.items()
            if k not in ("x", "y", "rotation") and isinstance(v, (str, int, float, bool))
        )
        if prop_str and prop_str not in grp["props"]:
            grp["props"].append(prop_str)

    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\n")
    writer.writerow(["Designators", "Quantity", "Component ID", "Name", "Category", "Value", "Properties"])
    for grp in sorted(groups.values(), key=lambda g: (g["category"], g["name"], g["value"])):
        writer.writerow(
            [
                " ".join(grp["designators"]),
                len(grp["designators"]),
                grp["mid"],
                grp["name"],
                grp["category"],
                grp["value"],
                " | ".join(grp["props"]),
            ]
        )
    return out.getvalue()
