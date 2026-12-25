# Manual Dataset Drop Folder (`datasets/raw/manual/`)

Place any manually downloaded CSV, JSON, TSV, `.tsv.gz`, or Excel (`.xlsx`) files here.
Then run:

```powershell
python scripts/load_local_datasets.py
```

### Recommended manual downloads (accounts/licenses required — do NOT bypass login)

| Source | File to place here | Where to get it |
|---|---|---|
| A-Z Medicines Dataset of India | `A_Z_medicines_dataset_of_India.csv` | https://www.kaggle.com/search?q=A_Z+medicines+dataset+of+India (free Kaggle login) |
| Hugging Face Medicine Details | `medicine_details.csv` or `.json` | https://huggingface.co/datasets/MattBastar/Medicine_Details |
| DrugCentral | `structures.smiles.tsv` or CSV export | https://drugcentral.org/download |
| WHO ATC/DDD | Licensed Excel/CSV export | https://orders.atcddd.fhi.no/ (paid license) |
| onSIDES | Release `.csv` files | https://github.com/tatonetti-lab/onsides |
| DrugBank | Approved CSV export | https://go.drugbank.com/ (registration + license) |
| TWOSIDES / OFFSIDES | `.csv` or `.csv.gz` export | https://tatonettilab.org/offsides/ |
| ABDM Drug Registry | Official CSV/JSON export (if authorized) | https://drugregistry.abdm.gov.in/ |
| KEGG Drug | Licensed CSV/TSV export (if licensed) | https://www.genome.jp/kegg/drug/ |

Notes:
- Keep original filenames when possible so `load_local_datasets.py` automatically tags the correct `source_name`.
- Never commit copyrighted or licensed datasets to a public GitHub repository.
