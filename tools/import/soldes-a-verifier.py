"""Liste de travail des soldes à vérifier dans le cahier papier (CSV, hors dépôt).

Lit le fichier produit par `normaliser-fiches.py` et regroupe, par personne, les ventes de la fiche qui laissent un
« reste » et les recouvrements notés ensuite. Le résultat est une AIDE à la vérification, pas une créance :

- une créance papier n'entre dans l'application que par l'écran « Créances papier » (page du cahier scannée, validation de
  la gérante) ; ce script n'en crée aucune et n'invente aucun solde ;
- solde maximal = restes déclarés − recouvrements retrouvés : c'est un PLAFOND, car un reste payé à la livraison sans
  nouvelle ligne sur la fiche n'y est pas soustrait. Un recouvrement noté sous un nom incomplet (« FOTSO ») se rattache à
  la personne seulement si ce nom ne convient qu'à une seule d'entre elles ; les autres sont listés à part. La gérante
  tranche avec le cahier.

Usage : python tools/import/soldes-a-verifier.py FICHIER.json --sortie HORS_DEPOT/soldes-a-verifier.csv
"""

from __future__ import annotations

import argparse
import csv
import json
import re
import sys
import unicodedata
from collections import defaultdict
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
TITLES = {"MME", "MR", "M", "MLLE", "MADAME", "MONSIEUR", "DR", "PR", "MAMAN", "PAPA"}


def person_key(raw: str) -> str:
    folded = unicodedata.normalize("NFD", raw.lower())
    folded = "".join(c for c in folded if unicodedata.category(c) != "Mn")
    words = [w for w in re.sub(r"[^a-z0-9]+", " ", folded).split() if w.upper() not in TITLES]
    return " ".join(sorted(words))


def write_csv(path: Path, rows: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0].keys()) if rows else ["vide"], delimiter=";")
        writer.writeheader()
        writer.writerows(rows)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("fichier", type=Path)
    parser.add_argument("--sortie", required=True, type=Path)
    args = parser.parse_args()

    out = args.sortie.resolve()
    if out == REPO or REPO in out.parents:
        sys.exit("Refus : la liste contient des noms et des téléphones de patients ; ne l'écrivez pas dans le dépôt public.")

    data = json.loads(args.fichier.read_text(encoding="utf-8"))
    owed = defaultdict(list)
    recoveries = defaultdict(list)
    for row in data["ventes"]:
        key = person_key(row["client"]) if row.get("client") else ""
        if not key:
            continue
        if row["type"] == "VENTE" and (row.get("reste") or 0) > 0:
            owed[key].append(row)
        elif row["type"] == "RECOUVREMENT" and (row.get("percu") or 0) > 0:
            recoveries[key].append(row)

    collected = defaultdict(list)
    loose = []
    for key, rows in recoveries.items():
        if key in owed:
            collected[key].extend(rows)
            continue
        words = set(key.split())
        candidates = [other for other in owed if words <= set(other.split())]
        if len(candidates) == 1:
            collected[candidates[0]].extend(rows)
        else:
            loose.extend({"client_note": r["client"], "date": r["date"], "percu": r["percu"], "telephone": r.get("tel") or "",
                          "candidats": len(candidates), "feuille_et_ligne": f"{r['feuille']} l.{r['ligne']}"} for r in rows)

    lines = []
    for key, sales in owed.items():
        declared = sum(int(s["reste"]) for s in sales)
        paid = sum(int(r["percu"]) for r in collected.get(key, []))
        estimated = declared - paid
        phone = next((s["tel"] for s in sales if s.get("tel")), None) or next((r["tel"] for r in collected.get(key, []) if r.get("tel")), "")
        lines.append(
            {
                "client": max((s["client"] for s in sales), key=len),
                "telephone": phone or "",
                "restes_declares": declared,
                "recouvrements_retrouves": paid,
                "solde_maximal": max(estimated, 0),
                "ventes_avec_reste": len(sales),
                "premiere_vente_avec_reste": min(s["date"] for s in sales),
                "derniere_vente_avec_reste": max(s["date"] for s in sales),
                "dernier_recouvrement": max((r["date"] for r in collected.get(key, [])), default=""),
                "a_verifier": "recouvrement supérieur au reste" if estimated < 0 else ("" if estimated > 0 else "soldé d'après la fiche"),
                "feuilles_et_lignes": "; ".join(f"{s['feuille']} l.{s['ligne']}" for s in sales[:6]) + (" …" if len(sales) > 6 else ""),
            }
        )
    lines.sort(key=lambda r: (-r["solde_maximal"], r["client"]))

    write_csv(out, lines)
    loose_path = out.with_name(out.stem + "-recouvrements-non-rattaches" + out.suffix)
    write_csv(loose_path, loose)

    open_lines = [r for r in lines if r["solde_maximal"] > 0]
    print(f"Écrit : {out}")
    print(f"  personnes avec au moins un reste déclaré : {len(lines)}")
    print(f"  dont solde maximal > 0 : {len(open_lines)} pour {sum(r['solde_maximal'] for r in open_lines)} FCFA (plafond)")
    print(f"  restes déclarés au total : {sum(r['restes_declares'] for r in lines)} FCFA ; recouvrements rattachés : {sum(r['recouvrements_retrouves'] for r in lines)} FCFA")
    print(f"Écrit : {loose_path}")
    print(f"  recouvrements non rattachés (nom incomplet ou inconnu) : {len(loose)} pour {sum(r['percu'] for r in loose)} FCFA")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
