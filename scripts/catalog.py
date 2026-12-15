"""Build the offline search index and initial hourly rates from public data.

Python 3.11+ and Node.js with ICU are sufficient. Downloaded archives stay in
.local. GeoNames data is licensed under CC BY 4.0. See docs/sources.md.
"""
import gzip
import json
from pathlib import Path
import subprocess
import urllib.request
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / ".local"
OUTPUT = ROOT / "server" / "data"
GEONAMES = "https://download.geonames.org/export/dump/"
ILOSTAT = "https://rplumber.ilo.org/data/indicator/?id={}&sex=SEX_T&classif1=CUR_TYPE_USD&format=.json"


def source(name: str, url: str) -> Path:
    path = CACHE / name
    if not path.exists():
        temp = path.with_suffix(".download")
        urllib.request.urlretrieve(url, temp)
        temp.replace(path)
    return path


def geonames(name: str) -> Path:
    return source(name, GEONAMES + name)


def countries() -> dict[str, tuple[str, str, str]]:
    country = {}
    for line in geonames("countryInfo.txt").read_text(encoding="utf-8").splitlines():
        if line.startswith("#") or not line:
            continue
        row = line.split("\t")
        country[row[0]] = (row[1],row[4])

    intl = """
        const names = new Intl.DisplayNames('ru', {type: 'region'});
        const codes = JSON.parse(process.argv[1]);
        console.log(JSON.stringify(Object.fromEntries(codes.map(code => [code,names.of(code)]))));
    """
    ru = json.loads(subprocess.check_output(["node","-e",intl,json.dumps(list(country))]))
    return {code:(alpha3,en,ru[code]) for code,(alpha3,en) in country.items()}


def build_index(regions: dict[str,tuple[str,str,str]]) -> None:
    with ZipFile(geonames("cities15000.zip")) as file:
        data = file.read("cities15000.txt").decode("utf-8")
    rows = [r.split("\t") for r in data.splitlines()]
    names: dict[bytes, dict[str, str]] = {r[0].encode("ascii"): {} for r in rows}

    with ZipFile(geonames("alternateNamesV2.zip")) as file, file.open("alternateNamesV2.txt") as stream:
        for record in stream:
            fields = record.rstrip(b"\n").split(b"\t",8)
            if len(fields) < 8 or fields[2] not in (b"ru",b"en") or fields[1] not in names:
                continue
            if fields[6] or fields[7]:
                continue  # colloquial and historical variants
            local = names[fields[1]]
            lang = fields[2].decode("ascii")
            if fields[4] or lang not in local:
                local[lang] = fields[3].decode("utf-8")

    records = []
    for row in sorted(rows,key=lambda r: (-int(r[14] or "0"),r[0])):
        variants = names[row[0].encode("ascii")]
        iso = row[8]
        alpha3,english,country = regions[iso]
        display = variants.get("ru",variants.get("en",row[1]))
        fields = [row[0],iso,alpha3,country,english,display,row[1],row[2],variants.get("en",""),row[4],row[5],row[17]]
        if any("\n" in value or "\t" in value or "\r" in value for value in fields):
            raise ValueError(row[0])
        records.append("\t".join(fields))

    content = ("\n".join(records)+"\n").encode("utf-8")
    (OUTPUT / "world.tsv.gz").write_bytes(gzip.compress(content,mtime=0))
    print(len(records),"settlements")


def build_baseline(regions: dict[str,tuple[str,str,str]]) -> None:
    lookup = {alpha3:iso for iso,(alpha3,_,_) in regions.items()}
    wages:dict[str,tuple[int,float,str]] = {}
    indicators = [("worldhourly.json","EAR_EHRA_SEX_CUR_NB_A"), ("worldmonthly.json","EAR_EMTA_SEX_CUR_NB_A")]
    for filename,indicator in indicators:
        monthly = "EMTA" in indicator
        for obs in json.loads(source(filename,ILOSTAT.format(indicator)).read_bytes()):
            iso = lookup.get(obs.get("ref_area"))
            if not iso or obs.get("sex")!="SEX_T" or obs.get("classif1")!="CUR_TYPE_USD":
                continue
            value = obs.get("obs_value") or 0
            if value<=0 or not obs["time"].isdigit():
                continue
            year = int(obs["time"])
            if iso in wages:
                old,_,basis=wages[iso]
                if old >= year or (monthly and "EHRA" in basis and year-old<=2):
                    continue
            wages[iso] = (year, value*12/2080 if monthly else value, indicator)

    with (OUTPUT / "wages.tsv").open("w",encoding="utf-8",newline="\n") as out:
        for iso,(year,value,indicator) in sorted(wages.items()):
            out.write(f"{iso}\t{year}\t{value:.4f}\t{indicator}\n")
    print(len(wages),"regions with wage records")


if __name__=="__main__":
    CACHE.mkdir(exist_ok=True)
    OUTPUT.mkdir(exist_ok=True)
    regions=countries()
    build_baseline(regions)
    build_index(regions)
