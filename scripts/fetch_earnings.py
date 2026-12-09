from datetime import datetime, timezone
import json
import os
from pathlib import Path
import time
import requests
import yfinance as yf

ROOT_DIR = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT_DIR / "public" / "data"

SEC_TICKERS_URL = "https://www.sec.gov/files/company_tickers.json"
SEC_COMPANY_FACTS_URL = "https://data.sec.gov/api/xbrl/companyfacts/CIK{cik}.json"

REVENUE_CONCEPTS = [
    "Revenues",
    "RevenueFromContractWithCustomerExcludingAssessedTax",
    "SalesRevenueNet",
]


def get_sec_headers() -> dict[str, str]:
    user_agent = os.getenv("SEC_USER_AGENT", "").strip()
    if not user_agent or "@" not in user_agent:
        raise ValueError(
            "Set SEC_USER_AGENT to 'AppName/1.0 (your-email@example.com)' per SEC rules."
        )
    return {
        "User-Agent": user_agent,
        "Accept-Encoding": "gzip, deflate",
    }


def fetch_sec_ticker_map(headers: dict[str, str]) -> dict[str, str]:
    resp = requests.get(SEC_TICKERS_URL, headers=headers, timeout=30)
    resp.raise_for_status()
    payload = resp.json()

    mapping: dict[str, str] = {}
    for entry in payload.values():
        ticker = str(entry.get("ticker", "")).upper()
        cik = str(entry.get("cik_str", "")).zfill(10)
        if ticker and cik:
            mapping[ticker] = cik
    return mapping


def fetch_sec_recent_revenue(
    ticker: str, cik: str | None, headers: dict[str, str], limit: int = 8
) -> list[dict]:
    if not cik:
        return []

    url = SEC_COMPANY_FACTS_URL.format(cik=cik)
    resp = requests.get(url, headers=headers, timeout=30)
    if resp.status_code == 404:
        return []
    resp.raise_for_status()
    facts = resp.json().get("facts", {}).get("us-gaap", {})

    rows: list[dict] = []
    for concept in REVENUE_CONCEPTS:
        usd_units = facts.get(concept, {}).get("units", {}).get("USD", [])
        for item in usd_units:
            form = item.get("form")
            if form not in ("10-Q", "10-K"):
                continue
            rows.append(
                {
                    "concept": concept,
                    "form": form,
                    "fy": item.get("fy"),
                    "fp": item.get("fp"),
                    "start": item.get("start"),
                    "end": item.get("end"),
                    "filed": item.get("filed"),
                    "value_usd": item.get("val"),
                    "accession": item.get("accn"),
                }
            )
        if rows:
            break

    # Sort newest filing first and deduplicate by accession + end date + form
    rows.sort(key=lambda r: (r.get("filed") or "", r.get("end") or ""), reverse=True)
    seen = set()
    deduped: list[dict] = []
    for r in rows:
        key = (r.get("accession"), r.get("end"), r.get("form"))
        if key not in seen:
            seen.add(key)
            deduped.append(r)
        if len(deduped) >= limit:
            break
    return deduped


def fetch_yfinance_earnings(ticker: str) -> dict:
    stock = yf.Ticker(ticker)
    result: dict = {
        "earnings_dates": [],
        "earnings_history": [],
        "revenue_estimate": {},
        "eps_trend": {},
    }

    try:
        cal = stock.calendar
        if isinstance(cal, dict):
            cleaned_cal = {}
            for k, v in cal.items():
                if hasattr(v, "isoformat"):
                    cleaned_cal[k] = v.isoformat()
                elif isinstance(v, list):
                    cleaned_cal[k] = [
                        x.isoformat() if hasattr(x, "isoformat") else x for x in v
                    ]
                else:
                    cleaned_cal[k] = v
            result["calendar"] = cleaned_cal
    except Exception as exc:
        result["calendar_error"] = str(exc)

    try:
        ed = stock.earnings_dates
        if ed is not None and not ed.empty:
            records = []
            for dt_idx, row in ed.head(12).iterrows():
                rec = {"date": dt_idx.isoformat() if hasattr(dt_idx, "isoformat") else str(dt_idx)}
                for col, val in row.items():
                    rec[str(col)] = None if val != val else (
                        val.item() if hasattr(val, "item") else val
                    )
                records.append(rec)
            result["earnings_dates"] = records
    except Exception as exc:
        result["earnings_dates_error"] = str(exc)

    try:
        eh = stock.earnings_history
        if eh is not None and not eh.empty:
            result["earnings_history"] = json.loads(eh.tail(8).to_json(orient="records"))
    except Exception as exc:
        result["earnings_history_error"] = str(exc)

    try:
        re_df = stock.revenue_estimate
        if re_df is not None and not re_df.empty:
            result["revenue_estimate"] = json.loads(re_df.to_json())
    except Exception as exc:
        result["revenue_estimate_error"] = str(exc)

    return result


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    headers = get_sec_headers()

    raw_tickers = os.getenv("TICKERS", "AAPL,MSFT,NVDA")
    tickers = [t.strip().upper() for t in raw_tickers.split(",") if t.strip()]

    ticker_to_cik = fetch_sec_ticker_map(headers)
    time.sleep(0.2)

    updated_at = datetime.now(timezone.utc).isoformat()
    watchlist_summary: list[dict] = []

    for ticker in tickers:
        cik = ticker_to_cik.get(ticker)
        sec_revenue = fetch_sec_recent_revenue(ticker, cik, headers)
        time.sleep(0.2)  # Stay comfortably below SEC's 10 req/sec ceiling

        yf_data = fetch_yfinance_earnings(ticker)

        company_payload = {
            "ticker": ticker,
            "cik": cik,
            "updated_at": updated_at,
            "sec_recent_revenue": sec_revenue,
            "market_estimates_and_history": yf_data,
        }

        out_file = OUT_DIR / f"{ticker}.json"
        out_file.write_text(json.dumps(company_payload, indent=2), encoding="utf-8")

        latest_rev = sec_revenue[0]["value_usd"] if sec_revenue else None
        latest_filed = sec_revenue[0]["filed"] if sec_revenue else None
        watchlist_summary.append(
            {
                "ticker": ticker,
                "cik": cik,
                "latest_sec_revenue_usd": latest_rev,
                "latest_sec_filed": latest_filed,
                "data_file": f"data/{ticker}.json",
            }
        )
        print(f"Saved {out_file}")

    watchlist_file = OUT_DIR / "watchlist.json"
    watchlist_file.write_text(
        json.dumps(
            {"updated_at": updated_at, "companies": watchlist_summary},
            indent=2,
        ),
        encoding="utf-8",
    )
    print(f"Saved {watchlist_file}")


if __name__ == "__main__":
    main()
