#!/usr/bin/env python3
"""Normalise les fiches Excel du cabinet en UN fichier JSON pour `php artisan eeo:fiches:import`.

Entrées (chemins à fournir, jamais versionnés) :
  --ventes        « FICHE DE VENTE.xlsx »              (une feuille par mois)
  --depenses      « FICHE DE DEPENSE JOURNALIER.xlsx » (une feuille par mois)
  --consultations « FICHE DE CONSULTATION.xlsx »       (une feuille par mois)
  --catalogue     JSON du catalogue réel fourni par la gérante (articles, prix, stock d'ouverture)

Sortie : un JSON (--sortie) qui contient des noms et des téléphones de patients. Il est REFUSÉ à l'intérieur du dépôt
(public) : l'écrire ailleurs, le copier sur le serveur pour l'import, puis le supprimer.

Règles : rien n'est inventé. Une ligne illisible est signalée dans `anomalies` et jamais corrigée en silence ; les lignes de
totaux et de sous-totaux sont écartées ; une feuille masquée est écartée et comptée.
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import re
import sys
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

import openpyxl

REPO = Path(__file__).resolve().parents[2]
DATE_MIN = dt.date(2022, 1, 1)
DATE_MAX = dt.date(2027, 12, 31)
EMPTY_RUN_LIMIT = 400
TITLES = {"MME", "MR", "M", "MLLE", "MADAME", "MONSIEUR", "DR", "PR", "MAMAN", "PAPA"}
SUBTOTAL = re.compile(r"^(TOTAL\b|\d+\s*(IEME|IERE|EME|ERE|E)\s+SEMAINE)")


def clean(value):
    if value is None:
        return None
    text = re.sub(r"\s+", " ", str(value).replace(" ", " ")).strip()
    return text or None


def search_key(text: str) -> str:
    folded = unicodedata.normalize("NFD", text.lower())
    folded = "".join(c for c in folded if unicodedata.category(c) != "Mn")
    return " ".join(re.sub(r"[^a-z0-9]+", " ", folded).split())


def phone(value):
    """Numéro camerounais à 9 chiffres (6… ou 2…) écrit comme sur la fiche, en groupes « 690 64 09 25 » ; sinon None.

    Aucun indicatif n'est ajouté : c'est la forme que le personnel connaît et saisit (l'application compare les chiffres).
    """
    if value is None:
        return None
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    digits = re.sub(r"\D", "", str(value))
    if digits.startswith("237") and len(digits) == 12:
        digits = digits[3:]
    if len(digits) == 9 and digits[0] in "62":
        return f"{digits[0:3]} {digits[3:5]} {digits[5:7]} {digits[7:9]}"
    return None


def sex_of(value):
    key = search_key(str(value)) if value is not None else ""
    if key in {"f", "feminin", "feminn", "femininn", "femme"}:
        return "F"
    if key in {"m", "masculin", "mascilin", "homme"}:
        return "M"
    return "UNKNOWN"


class Context:
    def __init__(self):
        self.anomalies: list[dict] = []
        self.counts = Counter()

    def anomaly(self, source, sheet, row, kind, detail=""):
        self.counts[f"anomalie:{kind}"] += 1
        if len(self.anomalies) < 3000:
            self.anomalies.append({"fichier": source, "feuille": sheet, "ligne": row, "type": kind, "detail": detail})


def amount(value, ctx: Context, source, sheet, row, field):
    if value is None:
        return None
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        rounded = int(round(value))
        if abs(value - rounded) > 1e-9:
            ctx.anomaly(source, sheet, row, "montant_non_entier", f"{field}={value}")
        return rounded
    text = clean(value)
    if text is None:
        return None
    compact = text.replace(" ", "").replace(",", ".")
    if re.fullmatch(r"\d+(\+\d+)+", compact):
        ctx.anomaly(source, sheet, row, "montant_somme", f"{field}={text}")
        return sum(int(part) for part in compact.split("+"))
    if re.fullmatch(r"-?\d+(\.\d+)?", compact):
        return int(round(float(compact)))
    ctx.anomaly(source, sheet, row, "montant_illisible", f"{field}={text[:40]}")
    return None


def as_date(value):
    if isinstance(value, dt.datetime):
        return value.date()
    if isinstance(value, dt.date):
        return value
    text = clean(value)
    if text:
        match = re.fullmatch(r"(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})", text)
        if match:
            day, month, year = int(match[1]), int(match[2]), int(match[3])
            year += 2000 if year < 100 else 0
            try:
                return dt.date(year, month, day)
            except ValueError:
                return None
    return None


def find_header(rows):
    for index, row in enumerate(rows):
        for col, value in enumerate(row):
            if isinstance(value, str) and value.strip().upper() == "DATE":
                return index, col
    return None


def map_columns(header_row, header_col):
    columns = {}
    for offset, value in enumerate(header_row[header_col : header_col + 14]):
        text = (clean(value) or "").upper()
        if not text:
            continue
        col = header_col + offset
        if text == "DATE":
            columns["date"] = col
        elif "CONTACT" in text:
            columns["tel2"] = col
        elif "PERCU" in text:
            columns["percu"] = col
        elif "RECU" in text:
            columns["recu"] = col
        elif "DESIG" in text:
            columns["designation"] = col
        elif "NOM" in text:
            columns["name"] = col
        elif "NET" in text:
            columns["net"] = col
        elif "AVANCE" in text:
            columns["avance"] = col
        elif "RESTE" in text:
            columns["reste"] = col
        elif "TEL" in text:
            columns["tel"] = col
        elif "OBS" in text:
            columns["obs"] = col
        elif "MONTANT" in text:
            columns["montant"] = col
        elif "SEXE" in text:
            columns["sexe"] = col
    return columns


def read_rows(path: Path, kind: str, ctx: Context):
    """Génère (feuille, masquée, ligne Excel, date, valeurs par colonne) pour chaque ligne utile d'un classeur."""
    workbook = openpyxl.load_workbook(path, data_only=True, read_only=True)
    for sheet in workbook.worksheets:
        head = []
        for row in sheet.iter_rows(min_row=1, max_row=30, values_only=True):
            head.append(list(row))
        found = find_header(head)
        if found is None:
            continue
        header_index, header_col = found
        columns = map_columns(head[header_index], header_col)
        if kind == "ventes" and "name" not in columns:
            columns["name"] = header_col + 1
        hidden = sheet.sheet_state != "visible"
        carried = None
        empty_run = 0
        for number, row in enumerate(sheet.iter_rows(min_row=header_index + 2, values_only=True), start=header_index + 2):
            values = list(row)
            if all(v is None or str(v).strip() == "" for v in values):
                empty_run += 1
                if empty_run >= EMPTY_RUN_LIMIT:
                    break
                continue
            empty_run = 0
            cell = values[columns["date"]] if columns["date"] < len(values) else None
            day = as_date(cell)
            if day is not None and not (DATE_MIN <= day <= DATE_MAX):
                ctx.anomaly(path.name, sheet.title, number, "date_hors_plage", str(day))
                day = None
            if day is not None:
                carried = day
            elif cell is not None and clean(cell):
                ctx.anomaly(path.name, sheet.title, number, "date_illisible", str(cell)[:30])

            def get(name, values=values, columns=columns):
                col = columns.get(name)
                return values[col] if col is not None and col < len(values) else None

            yield sheet.title, hidden, number, carried, get
    workbook.close()


def read_sales(path: Path, ctx: Context):
    rows = []
    for sheet, hidden, number, day, get in read_rows(path, "ventes", ctx):
        name = clean(get("name"))
        up = (name or "").upper()
        if SUBTOTAL.match(up):
            continue
        net = amount(get("net"), ctx, path.name, sheet, number, "net")
        advance = amount(get("avance"), ctx, path.name, sheet, number, "avance")
        remaining = amount(get("reste"), ctx, path.name, sheet, number, "reste")
        received = amount(get("percu"), ctx, path.name, sheet, number, "percu")
        if name is None and net is None and advance is None and received is None:
            continue
        if hidden:
            ctx.counts["ventes:feuille_masquee"] += 1
            continue
        if name is None:
            ctx.anomaly(path.name, sheet, number, "nom_manquant")
        if day is None:
            ctx.anomaly(path.name, sheet, number, "date_manquante")
            continue
        is_recovery = bool(re.match(r"^RECOUV", up))
        client = name
        if is_recovery:
            client = re.sub(r"^RECOUVREMENT(S)?\s*(DE|DU|D')?\s*", "", up).strip() or None
            client = " ".join(t for t in (client or "").split() if t not in TITLES) or None
        tel_raw = get("tel")
        tel = phone(tel_raw)
        if tel is None and re.search(r"\d", str(tel_raw)):
            ctx.anomaly(path.name, sheet, number, "telephone_illisible", str(tel_raw)[:20])
        rows.append(
            {
                "feuille": sheet,
                "ligne": number,
                "date": day.isoformat(),
                "type": "RECOUVREMENT" if is_recovery else "VENTE",
                "client": client,
                "net": net,
                "avance": advance,
                "reste": remaining,
                "percu": received,
                "tel": tel,
                "obs": clean(get("obs")),
                "recu": clean(get("recu")),
            }
        )
    return rows


def read_consultations(path: Path, ctx: Context):
    rows = []
    for sheet, hidden, number, day, get in read_rows(path, "consultations", ctx):
        name = clean(get("name"))
        if name and SUBTOTAL.match(name.upper()):
            continue
        fee = amount(get("montant"), ctx, path.name, sheet, number, "montant")
        if name is None and fee is None:
            continue
        if hidden:
            ctx.counts["consultations:feuille_masquee"] += 1
            continue
        if name is None:
            ctx.anomaly(path.name, sheet, number, "nom_manquant", f"montant={fee}")
            continue
        if day is None:
            ctx.anomaly(path.name, sheet, number, "date_manquante")
            continue
        tel_raw, tel2_raw = get("tel"), get("tel2")
        tel, tel2 = phone(tel_raw), phone(tel2_raw)
        if tel is None and re.search(r"\d", str(tel_raw)):
            ctx.anomaly(path.name, sheet, number, "telephone_illisible", str(tel_raw)[:20])
        rows.append(
            {
                "feuille": sheet,
                "ligne": number,
                "date": day.isoformat(),
                "client": name,
                "tel": tel,
                "tel2": tel2,
                "montant": fee,
                "sexe": sex_of(get("sexe")),
                "obs": clean(get("obs")),
            }
        )
    return rows


def read_expenses(path: Path, ctx: Context):
    rows = []
    for sheet, hidden, number, day, get in read_rows(path, "depenses", ctx):
        label = clean(get("designation"))
        if label and SUBTOTAL.match(label.upper()):
            continue
        value = amount(get("montant"), ctx, path.name, sheet, number, "montant")
        if label is None and value is None:
            continue
        if hidden:
            ctx.counts["depenses:feuille_masquee"] += 1
            continue
        if day is None:
            ctx.anomaly(path.name, sheet, number, "date_manquante")
            continue
        if value is None:
            ctx.anomaly(path.name, sheet, number, "montant_manquant", label or "")
            continue
        rows.append(
            {
                "feuille": sheet,
                "ligne": number,
                "date": day.isoformat(),
                "designation": label,
                "montant": value,
                "obs": clean(get("obs")),
                "recu": clean(get("recu")),
            }
        )
    return rows


def split_name(raw: str):
    tokens = [t.strip(".,;:") for t in raw.upper().split()]
    tokens = [t for t in tokens if t]
    while len(tokens) > 1 and tokens[0] in TITLES:
        tokens = tokens[1:]
    if not tokens:
        return None, None
    last = tokens[0]
    first = " ".join(t.capitalize() for t in tokens[1:]) or None
    return last, first


TITLE_SEX = {"MME": "F", "MLLE": "F", "MADAME": "F", "MADEMOISELLE": "F", "MR": "M", "M": "M", "MONSIEUR": "M"}


def person_key(raw: str) -> str:
    """Clé d'une personne : les mots de son nom sans titre de civilité et sans tenir compte de l'ordre.

    « M EKOLLO CEZAR », « EKOLLO CEZAR » et « CEZAR EKOLLO » désignent la même personne (le titre n'est pas un nom).
    """
    words = [word for word in search_key(raw).split() if word.upper() not in TITLES]
    return " ".join(sorted(words))


def title_sex(raw: str) -> str:
    """Sexe lu dans le titre de civilité qui ouvre le nom (« MME … » est une femme) ; sinon inconnu, rien n'est deviné."""
    tokens = [token.strip(".,;:") for token in raw.upper().split()]
    return TITLE_SEX.get(tokens[0], "UNKNOWN") if len(tokens) > 1 else "UNKNOWN"


def build_patients(consultations, sales, ctx: Context):
    """Un patient par personne reconnue : même nom, même téléphone (jamais de fusion entre deux téléphones)."""
    records = []
    for row in consultations:
        sex = row["sexe"] if row["sexe"] != "UNKNOWN" else title_sex(row["client"])
        records.append({"client": row["client"], "tel": row["tel"], "tel2": row["tel2"], "sexe": sex, "date": row["date"], "origine": "consultation"})
    for row in sales:
        if row["type"] == "VENTE" and row["client"]:
            records.append(
                {"client": row["client"], "tel": row["tel"], "tel2": None, "sexe": title_sex(row["client"]), "date": row["date"], "origine": "vente"}
            )

    by_name = defaultdict(list)
    for record in records:
        # Clé indépendante de l'ordre des mots et des titres : « KAMENI ODETTE » et « MME ODETTE KAMENI » sont la même personne.
        key = person_key(record["client"])
        if not key or key.isdigit():
            ctx.anomaly("(patients)", "", 0, "nom_inutilisable", record["client"][:30])
            continue
        by_name[key].append(record)

    patients = []
    for key, group in by_name.items():
        phones = Counter(r["tel"] for r in group if r["tel"])
        if len(phones) > 1:
            ctx.counts["patients:homonymes_ou_telephones_multiples"] += 1
        partitions = defaultdict(list)
        primary = phones.most_common(1)[0][0] if phones else None
        for record in group:
            partitions[record["tel"] or primary].append(record)
        for tel, rows in partitions.items():
            names = Counter(r["client"].upper() for r in rows)
            last, first = split_name(names.most_common(1)[0][0])
            if last is None:
                continue
            sexes = Counter(r["sexe"] for r in rows if r["sexe"] != "UNKNOWN")
            seconds = Counter(r["tel2"] for r in rows if r["tel2"] and r["tel2"] != tel)
            dates = sorted(r["date"] for r in rows)
            patients.append(
                {
                    "cle": hashlib.sha1(f"{key}|{tel or ''}".encode()).hexdigest()[:16],
                    "nom": last,
                    "prenoms": first,
                    "sexe": sexes.most_common(1)[0][0] if sexes else "UNKNOWN",
                    "tel": tel,
                    "tel2": seconds.most_common(1)[0][0] if seconds else None,
                    "premiere_visite": dates[0],
                    "derniere_visite": dates[-1],
                    "consultations": sum(1 for r in rows if r["origine"] == "consultation"),
                    "ventes": sum(1 for r in rows if r["origine"] == "vente"),
                }
            )
    patients.sort(key=lambda p: (p["premiere_visite"], p["nom"], p["prenoms"] or ""))
    return patients


#: Accents que la fiche (majuscules sans accent) ne porte pas ; aucun sens n'est ajouté.
CATEGORY_ACCENTS = {"depot": "Dépôt", "boitier": "Boîtier", "credit": "Crédit", "eneo": "ENEO", "impot": "Impôt"}
CATEGORY_THRESHOLD = 30


def build_expense_categories(expenses, threshold: int = CATEGORY_THRESHOLD):
    """Catégories de dépenses tirées des mots que le cabinet emploie le plus (au moins `threshold` lignes).

    Un pluriel ne se regroupe avec son singulier que si la fiche emploie les deux (« LENS CLEANER » et « LENS CLEANERS » ;
    « REPAS » reste « REPAS ») ; les désignations qui ouvrent par un titre de civilité (une personne, pas une catégorie)
    et les nombres sont écartés ; la gérante renomme ou désactive à l'écran.
    """
    written, amounts = Counter(), Counter()
    for row in expenses:
        key = search_key(row.get("designation") or "")
        words = key.split()
        if not words or key.isdigit() or words[0].upper() in TITLES:
            continue
        written[key] += 1
        amounts[key] += int(row.get("montant") or 0)
    counts, totals = Counter(), Counter()
    for key, number in written.items():
        target = key[:-1] if key.endswith("s") and key[:-1] in written else key
        counts[target] += number
        totals[target] += amounts[key]
    categories = []
    for key, number in counts.most_common():
        code = re.sub(r"[^A-Z0-9]+", "_", key.upper()).strip("_")
        if number < threshold or re.fullmatch(r"[A-Z][A-Z0-9_]{1,39}", code) is None:
            continue
        name = CATEGORY_ACCENTS.get(key) or key.capitalize()
        categories.append({"code": code, "name": name, "lignes": number, "total": totals[key]})
    return categories


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--ventes", required=True, type=Path)
    parser.add_argument("--depenses", required=True, type=Path)
    parser.add_argument("--consultations", required=True, type=Path)
    parser.add_argument("--catalogue", required=True, type=Path)
    parser.add_argument("--sortie", required=True, type=Path)
    args = parser.parse_args()

    out = args.sortie.resolve()
    if out == REPO or REPO in out.parents:
        sys.exit("Refus : la sortie contient des noms et des téléphones de patients ; ne l'écrivez pas dans le dépôt public.")

    ctx = Context()
    sales = read_sales(args.ventes, ctx)
    expenses = read_expenses(args.depenses, ctx)
    consultations = read_consultations(args.consultations, ctx)
    catalogue = json.loads(args.catalogue.read_text(encoding="utf-8"))
    patients = build_patients(consultations, sales, ctx)

    result = {
        "version": 1,
        "sources": {
            name: {"fichier": path.name, "sha256": sha256(path)}
            for name, path in (("ventes", args.ventes), ("depenses", args.depenses), ("consultations", args.consultations))
        },
        "catalogue": catalogue,
        "patients": patients,
        "categories_depenses": build_expense_categories(expenses),
        "ventes": sales,
        "depenses": expenses,
        "consultations": consultations,
        "anomalies": ctx.anomalies,
        "compteurs": dict(ctx.counts),
    }
    out.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")

    print(f"Écrit : {out}")
    print(f"  ventes : {len(sales)} lignes dont {sum(1 for r in sales if r['type'] == 'RECOUVREMENT')} recouvrements")
    print(f"  dépenses : {len(expenses)} lignes")
    print(f"  consultations : {len(consultations)} lignes")
    print(f"  patients reconnus : {len(patients)}")
    print(f"  catégories de dépenses proposées : {len(result['categories_depenses'])}")
    print(f"  catalogue réel : {len(catalogue)} articles")
    print("  anomalies par type :", dict(sorted((k.split(':', 1)[1], v) for k, v in ctx.counts.items() if k.startswith('anomalie:'))))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
