"""
VIO roll-up: turns an Adrian Steel VIO workbook into one row per company per address.

Usage:
    python vio_rollup.py VIO.xlsx --sic sic_mappings.csv --industries industries.csv \
        [--select "Plumbing HVAC,Electrician"] [--out vio_companies.csv]

Steps:
 1. Read the "Pickups VIO" and "Van VIO" tabs (tab names are trimmed before matching).
 2. Tag every Van VIO row with VEHICLE_TYPE = "VAN", then stack both tabs.
 3. Drop columns that aren't needed.
 4. Clean: 2-letter state, 5-digit ZIP, 10-digit phone, PO box addresses cleared.
 5. Group by company name + street address + ZIP.
    - Total vehicles = sum of TOTAL_UNITS; vans / trucks = sum by VEHICLE_TYPE.
    - Phone, registration type and contact = most common non-blank value.
    - Fleet = each unique MAKE SERIES YEAR with its unit count, most common first.
 6. Map SIC4_DESC to an industry with sic_mappings.csv. Unmapped SICs are flagged
    and listed in a separate file; they are never dropped.
 7. Optionally keep only the selected industries (unmapped rows are always kept).
 8. Write the company CSV, plus a list of unmapped SIC descriptions.
"""

import argparse
import re
import sys
from collections import Counter

import pandas as pd

TABS = {"PICKUPS VIO": "PICKUP", "VAN VIO": "VAN"}

DROP_COLUMNS = [
    "FLEET_SEGMENT", "DMA_CD", "DMA_NAME", "SECONDARY_NAME", "FUEL_TYPE",
    "SALES_VOLUME", "SIC4_CD", "SIC2_CD", "FLEET_MATCH_IND", "MODEL",
]

FLEET_LIST_MAX = 10  # longest fleet description, in distinct vehicles

STATES = {
    "ALABAMA": "AL", "ALASKA": "AK", "ARIZONA": "AZ", "ARKANSAS": "AR", "CALIFORNIA": "CA",
    "COLORADO": "CO", "CONNECTICUT": "CT", "DELAWARE": "DE", "DISTRICT OF COLUMBIA": "DC",
    "FLORIDA": "FL", "GEORGIA": "GA", "HAWAII": "HI", "IDAHO": "ID", "ILLINOIS": "IL",
    "INDIANA": "IN", "IOWA": "IA", "KANSAS": "KS", "KENTUCKY": "KY", "LOUISIANA": "LA",
    "MAINE": "ME", "MARYLAND": "MD", "MASSACHUSETTS": "MA", "MICHIGAN": "MI", "MINNESOTA": "MN",
    "MISSISSIPPI": "MS", "MISSOURI": "MO", "MONTANA": "MT", "NEBRASKA": "NE", "NEVADA": "NV",
    "NEW HAMPSHIRE": "NH", "NEW JERSEY": "NJ", "NEW MEXICO": "NM", "NEW YORK": "NY",
    "NORTH CAROLINA": "NC", "NORTH DAKOTA": "ND", "OHIO": "OH", "OKLAHOMA": "OK", "OREGON": "OR",
    "PENNSYLVANIA": "PA", "RHODE ISLAND": "RI", "SOUTH CAROLINA": "SC", "SOUTH DAKOTA": "SD",
    "TENNESSEE": "TN", "TEXAS": "TX", "UTAH": "UT", "VERMONT": "VT", "VIRGINIA": "VA",
    "WASHINGTON": "WA", "WEST VIRGINIA": "WV", "WISCONSIN": "WI", "WYOMING": "WY",
    "PUERTO RICO": "PR",
}

PO_BOX = re.compile(r"^\s*(P\.?\s*O\.?\s*(BOX|B)\b|POB\b|BOX\b|POST\s+OFFICE\s+BOX\b)", re.I)


# ---------- cleaning helpers ----------

def text(value) -> str:
    """Trimmed, single-spaced text; blank for missing values."""
    if pd.isna(value):
        return ""
    return re.sub(r"\s+", " ", str(value)).strip()


def strip_float(value: str) -> str:
    """'7137727466.0' -> '7137727466' (Excel numbers read as text)."""
    return re.sub(r"\.0+$", "", value)


def clean_phone(value) -> str:
    digits = re.sub(r"\D", "", strip_float(text(value)))
    if len(digits) == 11 and digits.startswith("1"):
        digits = digits[1:]
    return digits if len(digits) == 10 else ""


def clean_zip(value) -> str:
    digits = re.sub(r"\D", "", strip_float(text(value)))
    if not digits:
        return ""
    return digits[:5].zfill(5) if len(digits) <= 5 else digits[:5]


def clean_state(value) -> str:
    v = text(value).upper()
    if len(v) == 2:
        return v
    return STATES.get(v, v)


def clean_address(value) -> str:
    v = text(value)
    return "" if PO_BOX.match(v) else v


def most_common(values) -> str:
    vals = [v for v in values if v]
    return Counter(vals).most_common(1)[0][0] if vals else ""


# ---------- steps ----------

def read_vio(path: str) -> pd.DataFrame:
    book = pd.ExcelFile(path)
    by_trimmed = {name.strip().upper(): name for name in book.sheet_names}
    frames = []
    for tab, vehicle_type in TABS.items():
        if tab not in by_trimmed:
            sys.exit(f"Tab '{tab}' not found. Tabs in file: {book.sheet_names}")
        df = book.parse(by_trimmed[tab], dtype=str)
        df.columns = [c.strip().upper() for c in df.columns]
        if vehicle_type == "VAN":
            df["VEHICLE_TYPE"] = "VAN"
        frames.append(df)
    df = pd.concat(frames, ignore_index=True, sort=False)
    return df.drop(columns=[c for c in DROP_COLUMNS if c in df.columns])


def clean(df: pd.DataFrame) -> pd.DataFrame:
    for col in ["REG_NAME", "CITY", "MAKE", "SERIES", "YR_MDL", "VEHICLE_TYPE",
                "FIRST_NAME", "LAST_NAME", "TITLE", "REG_CARRIER_TYPE", "SIC4_DESC", "SIC2_DESC"]:
        df[col] = df[col].map(text) if col in df.columns else ""
    df["REG_ADDRESS"] = df["REG_ADDRESS"].map(clean_address)
    df["STATE"] = df["STATE"].map(clean_state)
    df["ZIP"] = df["ZIP"].map(clean_zip)
    df["BUS_PHONE"] = df["BUS_PHONE"].map(clean_phone)
    df["YR_MDL"] = df["YR_MDL"].map(strip_float)
    df["TOTAL_UNITS"] = pd.to_numeric(df["TOTAL_UNITS"], errors="coerce").fillna(0).astype(int)
    # grouping keys: case- and spacing-insensitive
    df["_name_key"] = df["REG_NAME"].str.upper()
    df["_addr_key"] = df["REG_ADDRESS"].str.upper()
    return df


def fleet_text(rows: pd.DataFrame) -> str:
    counts = Counter()
    for _, r in rows.iterrows():
        series = r["SERIES"]
        if r["MAKE"] and series.upper().startswith(r["MAKE"].upper() + " "):
            series = series[len(r["MAKE"]) + 1:]  # "RAM RAM PROMASTER" -> "RAM PROMASTER"
        label = " ".join(p for p in [r["MAKE"], series, r["YR_MDL"]] if p)
        counts[label] += r["TOTAL_UNITS"]
    ordered = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
    parts = [f"{label} (x{n})" for label, n in ordered[:FLEET_LIST_MAX]]
    extra = len(ordered) - FLEET_LIST_MAX
    if extra > 0:
        parts.append(f"+{extra} more")
    return "; ".join(parts)


def roll_up(df: pd.DataFrame) -> pd.DataFrame:
    out = []
    for _, g in df.groupby(["_name_key", "_addr_key", "ZIP"], sort=True):
        contacts = [
            (f, l, t) for f, l, t in zip(g["FIRST_NAME"], g["LAST_NAME"], g["TITLE"]) if f or l
        ]
        first, last, title = (Counter(contacts).most_common(1)[0][0] if contacts else ("", "", ""))
        vtype = g["VEHICLE_TYPE"].str.upper()
        out.append({
            "Company Name": g["REG_NAME"].iloc[0],
            "Street Address": g["REG_ADDRESS"].iloc[0],
            "City": most_common(g["CITY"]),
            "State": most_common(g["STATE"]),
            "Zip": g["ZIP"].iloc[0],
            "Phone": most_common(g["BUS_PHONE"]),
            "First Name": first,
            "Last Name": last,
            "Title": title,
            "Registration Type": most_common(g["REG_CARRIER_TYPE"]),
            "SIC4 Description": most_common(g["SIC4_DESC"]),
            "SIC2 Description": most_common(g["SIC2_DESC"]),
            "Fleet": fleet_text(g),
            "Total Vehicles": int(g["TOTAL_UNITS"].sum()),
            "Total Trucks": int(g.loc[vtype.str.contains("PICKUP"), "TOTAL_UNITS"].sum()),
            "Total Vans": int(g.loc[vtype == "VAN", "TOTAL_UNITS"].sum()),
        })
    return pd.DataFrame(out)


def map_industries(companies: pd.DataFrame, sic_path: str, industries_path: str):
    sic = pd.read_csv(sic_path, dtype=str)
    sic.columns = [c.strip().lower() for c in sic.columns]
    mapping = {text(k).upper(): text(v) for k, v in zip(sic["sic4_desc"], sic["industry"])}

    known = pd.read_csv(industries_path, dtype=str)
    known_industries = {text(v) for v in known.iloc[:, 0]}
    bad = sorted({v for v in mapping.values() if v not in known_industries})
    if bad:
        sys.exit(f"sic_mappings.csv uses industries not in industries.csv: {bad}")

    companies["Industry"] = companies["SIC4 Description"].str.upper().map(mapping).fillna("")
    unmapped_mask = companies["Industry"] == ""
    companies["Industry Status"] = unmapped_mask.map({True: "UNMAPPED - needs mapping", False: ""})

    unmapped = (
        companies[unmapped_mask]
        .groupby(["SIC4 Description", "SIC2 Description"], dropna=False)
        .agg(companies=("Company Name", "count"), vehicles=("Total Vehicles", "sum"))
        .reset_index()
        .sort_values("vehicles", ascending=False)
    )
    return companies, unmapped, known_industries


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("vio_xlsx")
    ap.add_argument("--sic", required=True, help="sic_mappings.csv")
    ap.add_argument("--industries", required=True, help="industries.csv")
    ap.add_argument("--select", default="", help="Comma-separated industries to keep (default: all)")
    ap.add_argument("--out", default="vio_companies.csv")
    args = ap.parse_args()

    rows = clean(read_vio(args.vio_xlsx))
    companies = roll_up(rows)
    companies, unmapped, known = map_industries(companies, args.sic, args.industries)

    if args.select:
        selected = {s.strip() for s in args.select.split(",") if s.strip()}
        unknown = selected - known
        if unknown:
            sys.exit(f"--select names not in industries.csv: {sorted(unknown)}")
        keep = companies["Industry"].isin(selected) | (companies["Industry"] == "")
        not_selected = int((~keep).sum())
        companies = companies[keep]
    else:
        not_selected = 0

    columns = ["Company Name", "Street Address", "City", "State", "Zip", "Phone",
               "First Name", "Last Name", "Title", "Industry", "Industry Status",
               "Registration Type", "SIC4 Description", "SIC2 Description",
               "Fleet", "Total Vehicles", "Total Trucks", "Total Vans"]
    companies[columns].to_csv(args.out, index=False)
    unmapped_path = args.out.rsplit(".", 1)[0] + "_unmapped_sic.csv"
    unmapped.to_csv(unmapped_path, index=False)

    print(f"Vehicle rows read:       {len(rows)}")
    print(f"Companies written:       {len(companies)}  -> {args.out}")
    print(f"Set aside (not selected): {not_selected}")
    print(f"Blank or PO box addresses: {int((rows['REG_ADDRESS'] == '').sum())} vehicle rows")
    print(f"Unmapped SIC descriptions: {len(unmapped)}  -> {unmapped_path}")


if __name__ == "__main__":
    main()
