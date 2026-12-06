#!/usr/bin/env python3
"""Refresh the mobile app's point-in-time ChiNext factor dataset."""

from __future__ import annotations

import argparse
import bisect
import copy
import csv
import json
import math
import statistics
import time
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any


APP_ROOT = Path(__file__).resolve().parent
PROJECT_ROOT = APP_ROOT.parent
DATA_DIR = PROJECT_ROOT / "data"
SOURCE_DIR = DATA_DIR / "factor_sources"
APP_DATA = APP_ROOT / "data" / "app-data.json"

INDEX_HISTORY = DATA_DIR / "ma_backtest_index.csv"
PE_HISTORY = SOURCE_DIR / "chinext_pe_weekly.csv"
PB_HISTORY = SOURCE_DIR / "chinext_pb_weekly.csv"
BOND_HISTORY = SOURCE_DIR / "china_10y_yield_daily.csv"

SINA_INDEX_URL = (
    "https://quotes.sina.cn/cn/api/json_v2.php/"
    "CN_MarketData.getKLineData?symbol=sz399006&scale=240&ma=no&datalen=1023"
)
DANJUAN_URL = (
    "https://danjuanfunds.com/djapi/index_eva/"
    "{field}_history/SZ399006?day=all"
)
BOND_URL = "https://yield.chinabond.com.cn/cbweb-mn/yc/queryXyz"
BOND_CURVE_ID = "2c9081e50a2f9606010a3068cae70001"

CN_TZ = timezone(timedelta(hours=8))
MA_WINDOW = 120
ROLLING_DAYS = 365 * 3
MIN_ROLLING_OBSERVATIONS = 150
MIN_PERCENTILE_OBSERVATIONS = 52
WEIGHTS = {"spread": 0.4, "pb": 0.3, "disparity120": 0.3}


def now_cn() -> datetime:
    return datetime.now(CN_TZ)


def read_csv(path: Path) -> list[dict[str, str]]:
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        return list(csv.DictReader(handle))


def write_csv(path: Path, rows: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def fetch_json(url: str) -> Any:
    last_error: Exception | None = None
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36",
            "Referer": "https://finance.sina.com.cn/",
            "Accept": "application/json,text/plain,*/*",
        },
    )
    for attempt in range(3):
        try:
            with urllib.request.urlopen(request, timeout=35) as response:
                return json.load(response)
        except Exception as error:  # noqa: BLE001
            last_error = error
            time.sleep(1 + attempt)
    raise RuntimeError(f"Data request failed: {url}") from last_error


def fetch_sina_index() -> list[dict[str, Any]]:
    payload = fetch_json(SINA_INDEX_URL)
    if not isinstance(payload, list) or len(payload) < 800:
        raise RuntimeError("Sina did not return enough ChiNext index history")
    rows = [
        {
            "date": str(item["day"]),
            "open": round(float(item["open"]), 4),
            "close": round(float(item["close"]), 4),
        }
        for item in payload
    ]
    rows.sort(key=lambda row: row["date"])
    return rows


def fetch_danjuan(field: str) -> list[dict[str, Any]]:
    payload = fetch_json(DANJUAN_URL.format(field=field))
    items = payload["data"][f"index_eva_{field}_growths"]
    rows = [
        {
            "date": datetime.fromtimestamp(
                item["ts"] / 1000, CN_TZ
            ).date().isoformat(),
            field: round(float(item[field]), 4),
        }
        for item in items
    ]
    if len(rows) < 400:
        raise RuntimeError(f"Danjuan returned too little {field} history")
    rows.sort(key=lambda row: row["date"])
    return rows


def previous_month(today: date) -> tuple[date, date]:
    current_start = today.replace(day=1)
    end = current_start - timedelta(days=1)
    start = end.replace(day=1)
    return start, end


def fetch_bond_month(start: date, end: date) -> list[dict[str, Any]]:
    query = urllib.parse.urlencode(
        {
            "startTime": start.isoformat(),
            "endTime": end.isoformat(),
            "qxlx": "0,",
            "yqqxN": "N",
            "yqqxK": "K",
            "ycDefIds": BOND_CURVE_ID,
            "locale": "zh_CN",
        }
    )
    request = urllib.request.Request(
        f"{BOND_URL}?{query}",
        data=b"",
        headers={
            "User-Agent": "Mozilla/5.0",
            "Referer": "https://yield.chinabond.com.cn/",
            "Content-Type": "application/x-www-form-urlencoded",
        },
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        payload = json.load(response)
    rows: list[dict[str, Any]] = []
    for item in payload:
        day_text = item.get("workTime") or item.get("worktime")
        maturities = item.get("bzqx")
        yields = item.get("syl")
        if not day_text or not maturities or not yields:
            continue
        position = min(
            range(len(maturities)),
            key=lambda index: abs(float(maturities[index]) - 10.0),
        )
        if abs(float(maturities[position]) - 10.0) > 1e-8:
            continue
        rows.append(
            {
                "date": date.fromisoformat(day_text).isoformat(),
                "yield_pct": round(float(yields[position]), 4),
            }
        )
    return rows


def fetch_latest_bond() -> list[dict[str, Any]]:
    today = now_cn().date()
    attempts: list[tuple[date, date]] = []
    current_month_start = today.replace(day=1)
    if today > current_month_start:
        attempts.append((current_month_start, today))
    attempts.append(previous_month(today))
    for start, end in attempts:
        rows = fetch_bond_month(start, end)
        if rows:
            return rows
    raise RuntimeError("ChinaBond returned no recent 10Y government-bond yields")


def merge_rows(
    base: list[dict[str, Any]],
    updates: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    by_date = {str(row["date"]): row for row in base}
    for row in updates:
        by_date[str(row["date"])] = row
    return [by_date[key] for key in sorted(by_date)]


def as_float_rows(rows: list[dict[str, str]]) -> list[dict[str, Any]]:
    output: list[dict[str, Any]] = []
    for row in rows:
        parsed: dict[str, Any] = {"date": row["date"]}
        for key, value in row.items():
            if key != "date":
                parsed[key] = float(value)
        output.append(parsed)
    return output


def source_status(
    name: str,
    description: str,
    fetched_rows: list[dict[str, Any]] | None,
    merged_rows: list[dict[str, Any]],
    error: str | None,
) -> dict[str, Any]:
    if error:
        status = "fallback"
    elif fetched_rows:
        status = "live"
    else:
        status = "base"
    return {
        "name": name,
        "description": description,
        "status": status,
        "live_as_of": (
            fetched_rows[-1]["date"]
            if fetched_rows
            else None
        ),
        "used_as_of": merged_rows[-1]["date"] if merged_rows else None,
        "error": error,
    }


def load_source_rows(offline: bool) -> tuple[
    list[dict[str, Any]],
    list[dict[str, Any]],
    list[dict[str, Any]],
    list[dict[str, Any]],
    dict[str, dict[str, Any]],
]:
    index_rows = as_float_rows(read_csv(INDEX_HISTORY))
    pe_rows = as_float_rows(read_csv(PE_HISTORY))
    pb_rows = as_float_rows(read_csv(PB_HISTORY))
    bond_rows = as_float_rows(read_csv(BOND_HISTORY))
    statuses: dict[str, dict[str, Any]] = {}

    fetched_index: list[dict[str, Any]] | None = None
    fetched_pe: list[dict[str, Any]] | None = None
    fetched_pb: list[dict[str, Any]] | None = None
    fetched_bond: list[dict[str, Any]] | None = None
    errors = {"index": None, "pe": None, "pb": None, "bond": None}

    if not offline:
        try:
            fetched_index = merge_rows(index_rows, fetch_sina_index())
            index_rows = fetched_index
            write_csv(INDEX_HISTORY, index_rows)
        except Exception as error:  # noqa: BLE001
            errors["index"] = str(error)
        try:
            fetched_pe = fetch_danjuan("pe")
            pe_rows = fetched_pe
            write_csv(PE_HISTORY, pe_rows)
        except Exception as error:  # noqa: BLE001
            errors["pe"] = str(error)
        try:
            fetched_pb = fetch_danjuan("pb")
            pb_rows = fetched_pb
            write_csv(PB_HISTORY, pb_rows)
        except Exception as error:  # noqa: BLE001
            errors["pb"] = str(error)
        try:
            recent_bond = fetch_latest_bond()
            fetched_bond = recent_bond
            bond_rows = merge_rows(bond_rows, recent_bond)
            write_csv(BOND_HISTORY, bond_rows)
        except Exception as error:  # noqa: BLE001
            errors["bond"] = str(error)

    statuses["index"] = source_status(
        "创业板指数",
        "新浪财经 399006 日线",
        fetched_index,
        index_rows,
        errors["index"],
    )
    valuation_error = "; ".join(
        str(error)
        for error in (errors["pe"], errors["pb"])
        if error
    ) or None
    statuses["valuation"] = {
        "name": "PE / PB",
        "description": "蛋卷基金创业板指周度估值",
        "status": (
            "fallback"
            if valuation_error
            else "live"
            if fetched_pe and fetched_pb
            else "base"
        ),
        "live_as_of": (
            min(fetched_pe[-1]["date"], fetched_pb[-1]["date"])
            if fetched_pe and fetched_pb
            else None
        ),
        "used_as_of": min(pe_rows[-1]["date"], pb_rows[-1]["date"]),
        "error": valuation_error,
    }
    statuses["bond"] = source_status(
        "10年期国债收益率",
        "中国债券信息网",
        fetched_bond,
        bond_rows,
        errors["bond"],
    )
    return index_rows, pe_rows, pb_rows, bond_rows, statuses


def build_spread_history(
    pe_rows: list[dict[str, Any]],
    pb_rows: list[dict[str, Any]],
    bond_rows: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    pb_by_date = {str(row["date"]): float(row["pb"]) for row in pb_rows}
    bond_dates = [str(row["date"]) for row in bond_rows]
    output: list[dict[str, Any]] = []
    for pe_row in pe_rows:
        day = str(pe_row["date"])
        pb = pb_by_date.get(day)
        bond_position = bisect.bisect_right(bond_dates, day) - 1
        if pb is None or bond_position < 0:
            continue
        pe = float(pe_row["pe"])
        bond_yield = float(bond_rows[bond_position]["yield_pct"])
        if pe <= 0 or pb <= 0 or not 0 < bond_yield < 10:
            continue
        output.append(
            {
                "date": day,
                "pe": round(pe, 4),
                "pb": round(pb, 4),
                "earnings_yield_pct": round(100 / pe, 6),
                "bond_10y_pct": round(bond_yield, 4),
                "equity_bond_spread_pp": round(100 / pe - bond_yield, 6),
            }
        )
    return output


def build_factor_panel(
    spread_rows: list[dict[str, Any]],
    index_rows: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    index_dates = [str(row["date"]) for row in index_rows]
    index_closes = [float(row["close"]) for row in index_rows]
    panel: list[dict[str, Any]] = []
    for spread_row in spread_rows:
        day = str(spread_row["date"])
        position = bisect.bisect_right(index_dates, day) - 1
        if position + 1 < MA_WINDOW:
            continue
        index_close = index_closes[position]
        ma120 = (
            sum(index_closes[position - MA_WINDOW + 1 : position + 1])
            / MA_WINDOW
        )
        panel.append(
            {
                **spread_row,
                "index_price_date": index_dates[position],
                "index_close": round(index_close, 4),
                "ma120": round(ma120, 6),
                "disparity_index_120_pct": round(
                    (index_close / ma120 - 1) * 100, 6
                ),
            }
        )

    panel_dates = [date.fromisoformat(str(row["date"])) for row in panel]
    for position, row in enumerate(panel):
        current_day = panel_dates[position]
        start_day = current_day - timedelta(days=ROLLING_DAYS)
        window_start = bisect.bisect_left(panel_dates, start_day)
        window = panel[window_start:position]
        row["rolling_observation_count_3y"] = len(window)
        history = panel[:position]
        for field in (
            "equity_bond_spread_pp",
            "pb",
            "disparity_index_120_pct",
        ):
            values = [float(item[field]) for item in history]
            row[f"expanding_mean_{field}"] = (
                round(statistics.mean(values), 8) if values else None
            )
        for source, prefix in (
            ("equity_bond_spread_pp", "spread"),
            ("pb", "pb"),
            ("disparity_index_120_pct", "disparity120"),
        ):
            standard_deviation = (
                statistics.stdev(float(item[source]) for item in window)
                if len(window) >= MIN_ROLLING_OBSERVATIONS
                else None
            )
            history_mean = row[f"expanding_mean_{source}"]
            if standard_deviation in (None, 0) or history_mean is None:
                row[f"z_{prefix}"] = None
            else:
                row[f"z_{prefix}"] = round(
                    (float(row[source]) - float(history_mean))
                    / standard_deviation,
                    8,
                )
        if all(
            row[f"z_{name}"] is not None
            for name in ("spread", "pb", "disparity120")
        ):
            row["attractiveness_score"] = round(
                WEIGHTS["spread"] * float(row["z_spread"])
                - WEIGHTS["pb"] * float(row["z_pb"])
                - WEIGHTS["disparity120"] * float(row["z_disparity120"]),
                8,
            )
        else:
            row["attractiveness_score"] = None
    return panel


def build_percentile_series(
    panel: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    history: list[float] = []
    output: list[dict[str, Any]] = []
    for row in panel:
        if row.get("attractiveness_score") is None:
            continue
        score = float(row["attractiveness_score"])
        bisect.insort(history, score)
        if len(history) < MIN_PERCENTILE_OBSERVATIONS:
            continue
        output.append(
            {
                "date": row["date"],
                "index_price_date": row["index_price_date"],
                "index_close": row["index_close"],
                "percentile": round(
                    bisect.bisect_right(history, score) / len(history) * 100,
                    4,
                ),
                "score": score,
                "sample_size": len(history),
            }
        )
    return output


def build_app_payload(
    panel: list[dict[str, Any]],
    series: list[dict[str, Any]],
    statuses: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    if not series:
        raise ValueError("No standardized attractiveness observations")
    latest = panel[-1]
    latest_series = series[-1]
    return {
        "schema_version": 1,
        "generated_at": now_cn().isoformat(timespec="seconds"),
        "as_of": latest["date"],
        "index_price_date": latest["index_price_date"],
        "history_start": series[0]["date"],
        "observations": len(series),
        "current": {
            "index_close": float(latest["index_close"]),
            "pe": float(latest["pe"]),
            "pb": float(latest["pb"]),
            "bond_10y_pct": float(latest["bond_10y_pct"]),
            "equity_bond_spread_pp": float(
                latest["equity_bond_spread_pp"]
            ),
            "ma120": float(latest["ma120"]),
            "disparity_index_120_pct": float(
                latest["disparity_index_120_pct"]
            ),
            "z_spread": float(latest["z_spread"]),
            "z_pb": float(latest["z_pb"]),
            "z_disparity120": float(latest["z_disparity120"]),
            "attractiveness_score": float(
                latest["attractiveness_score"]
            ),
            "historical_percentile_pct": float(
                latest_series["percentile"]
            ),
            "sample_size": int(latest_series["sample_size"]),
        },
        "method": {
            "equity_bond_spread": "100 / PE - China 10Y government yield",
            "disparity_index_120": "(index close / MA120 - 1) * 100",
            "attractiveness_score": (
                "0.4*z_spread - 0.3*z_pb - 0.3*z_disparity120"
            ),
            "percentile": (
                "expanding rank using scores observed on or before each date"
            ),
            "minimum_percentile_observations": (
                MIN_PERCENTILE_OBSERVATIONS
            ),
            "minimum_trailing_std_observations": (
                MIN_ROLLING_OBSERVATIONS
            ),
        },
        "sources": statuses,
        "series": series,
    }


def update(offline: bool = False) -> dict[str, Any]:
    index_rows, pe_rows, pb_rows, bond_rows, statuses = load_source_rows(
        offline
    )
    spread_rows = build_spread_history(pe_rows, pb_rows, bond_rows)
    panel = build_factor_panel(spread_rows, index_rows)
    series = build_percentile_series(panel)
    payload = build_app_payload(panel, series, statuses)
    APP_DATA.parent.mkdir(parents=True, exist_ok=True)
    if APP_DATA.exists():
        existing = json.loads(APP_DATA.read_text(encoding="utf-8"))
        existing_without_timestamp = copy.deepcopy(existing)
        payload_without_timestamp = copy.deepcopy(payload)
        existing_without_timestamp.pop("generated_at", None)
        payload_without_timestamp.pop("generated_at", None)
        if payload_without_timestamp == existing_without_timestamp:
            payload["generated_at"] = existing.get(
                "generated_at", payload["generated_at"]
            )
    temporary = APP_DATA.with_suffix(".json.tmp")
    temporary.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    temporary.replace(APP_DATA)
    return payload


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--offline",
        action="store_true",
        help="Rebuild from the checked-in source snapshots without networking.",
    )
    args = parser.parse_args()
    payload = update(offline=args.offline)
    print(
        json.dumps(
            {
                "output": str(APP_DATA),
                "as_of": payload["as_of"],
                "observations": payload["observations"],
                "percentile": payload["current"][
                    "historical_percentile_pct"
                ],
                "sources": {
                    key: value["status"]
                    for key, value in payload["sources"].items()
                },
            },
            ensure_ascii=False,
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
