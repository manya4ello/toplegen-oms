"""Build Toplegen's local company-address indexes from downloaded GeoNames exports."""
import argparse
import json
from collections import Counter, defaultdict
from pathlib import Path
from zipfile import ZipFile


def zip_lines(source, filename):
    with ZipFile(source / (filename + ".zip")) as archive:
        with archive.open(filename + ".txt") as stream:
            for line in stream:
                yield line.decode("utf-8").rstrip("\r\n").split("\t")


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n",
                    encoding="utf-8", newline="\n")


def generate(source, web):
    # GeoNames countryInfo retains the obsolete ISO codes AN and CS for history.
    local_languages = {}
    for line in (source / "countryInfo.txt").read_text(encoding="utf-8").splitlines():
        if line and not line.startswith("#"):
            fields = line.split("\t")
            if fields[0] not in {"AN", "CS"}:
                local_languages[fields[0]] = {tag.split("-")[0] for tag in fields[15].split(",")} - {""}
    countries = sorted(local_languages)
    regions = {}
    for filename in ("admin1CodesASCII.txt", "admin2Codes.txt"):
        for line in (source / filename).read_text(encoding="utf-8").splitlines():
            key, name, *_ = line.split("\t")
            regions[key] = name

    places = {}
    locations = {}
    for source_name in ("cities500", "IL"):
        for row in zip_lines(source, source_name):
            if (row[6] != "P" or row[7] in {"PPLQ", "PPLH", "PPLW", "PPLX"}
                    or row[8] not in countries):
                continue
            locations[int(row[0])] = (row[11], row[4], row[5])
            places[row[0]] = (row[8], row[1], row[2], row[10], int(row[14] or 0))

    translations = defaultdict(dict)
    for row in zip_lines(source, "alternateNamesV2"):
        if row[1] not in places or row[6] or row[7] or (len(row) > 9 and row[9]):
            continue
        language = row[2].split("-")[0]
        if language not in {"ru", "he", "en"} and language not in local_languages[places[row[1]][0]]:
            continue
        # Prefer the official form, then full forms, then earlier stable record IDs.
        rank = (row[4] != "1", row[5] == "1", int(row[0]))
        lang = translations[row[1]].setdefault(language, {})
        lang[row[3]] = min(rank, lang.get(row[3], rank))

    grouped = defaultdict(list)
    for geoid, (country, primary, ascii_name, region, population) in places.items():
        languages = {lang: sorted(names, key=names.get)
                     for lang, names in translations.get(geoid, {}).items()}
        en = next(iter(languages.get("en", [])), primary)
        ru = next(iter(languages.get("ru", [])), "")
        he = next(iter(languages.get("he", [])), "")
        aliases = set([primary, ascii_name] + sum(languages.values(), [])) - {en, ru, he, ""}
        grouped[country].append((population, int(geoid), en, ru, he, region, sorted(aliases)))

    for country in countries:
        entries = sorted(grouped[country], key=lambda place: (-place[0], place[1]))
        homonyms = Counter()
        by_region = Counter()
        by_district = Counter()
        for _, geoid, name, ru, he, region, _ in entries:
            for label in {s.casefold() for s in (name, ru, he) if s}:
                homonyms[label] += 1
                by_region[(label, region)] += 1
                by_district[(label, region, locations[geoid][0])] += 1
        rows = []
        for _, geoid, name, ru, he, region, aliases in entries:
            labels = [s.casefold() for s in (name, ru, he) if s]
            region_key = country + "." + region
            county, lat, lon = locations[geoid]
            details = []
            if any(homonyms[label] > 1 for label in labels):
                details.append(regions.get(region_key, region))
                if any(by_region[(label, region)] > 1 for label in labels):
                    details.append(regions.get(region_key + "." + county, county))
                    if any(by_district[(label, region, county)] > 1 for label in labels):
                        details.append(f"{lat}, {lon}")
            district = ", ".join(filter(None, details))
            row = [geoid, name, ru, he, district, aliases]
            # Trailing absent columns have defaults in the reader.
            while not row[-1]:
                row.pop()
            rows.append(row)
        # A few source records even share their published administrative names or coordinates.
        identities = Counter((r[1], r[4] if len(r) > 4 else "") for r in rows)
        for row in rows:
            qualifier = row[4] if len(row) > 4 else ""
            if identities[(row[1], qualifier)] > 1:
                while len(row) < 5:
                    row.append("")
                row[4] = ", ".join(filter(None, [qualifier, "GeoNames " + str(row[0])]))
        write_json(web / "public/geography" / (country + ".json"), rows)
    write_json(web / "src/lib/company-country-codes.json", countries)
    print(f"{len(places)} places in {sum(bool(grouped[c]) for c in countries)} of "
          f"{len(countries)} countries/territories; {len(grouped['IL'])} Israeli places")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    generate(parser.parse_args().source, Path(__file__).resolve().parents[1])