# Universal search benchmark

Machine: Apple M4 · 17 GB RAM · Node 20.18.0 · SQLite undefined

## Indexing

| documents | index time | docs/s | ms/doc | index size | bytes/doc | chunks | terms | integrity |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |
| 1,000 | 0.5 s | 2001.1 | 0.5 | 8.7 MB | 8684 | 1,000 | 190 | ok |
| 10,000 | 5.6 s | 1787.7 | 0.559 | 41.7 MB | 4174.9 | 10,000 | 1,090 | ok |
| 50,000 | 31.9 s | 1568.1 | 0.638 | 186.6 MB | 3731.3 | 50,000 | 5,090 | ok |

## Warm query latency (ms, 10 runs each)

### 1,000 documents

| query | hits | p50 | p95 | max |
| --- | ---: | ---: | ---: | ---: |
| single word `telescope` | 100 | 2.59 | 3.26 | 3.26 |
| two words `telescope optics` | 100 | 2.67 | 2.94 | 2.94 |
| exact phrase `"deep sky optics"` | 100 | 6.21 | 6.54 | 6.54 |
| boolean `telescope AND optics NOT cooking` | 100 | 2.59 | 2.78 | 2.78 |
| field filter `telescope tag:astronomy` | 100 | 2.31 | 3.09 | 3.09 |
| natural question `how do you observe distant galaxies` | 300 | 18.66 | 20.78 | 20.78 |
| typo `telescpoe` | 100 | 2.12 | 2.42 | 2.42 |
| suggestions `tele` | — | 0.1 | 0.23 | 0.23 |

### 10,000 documents

| query | hits | p50 | p95 | max |
| --- | ---: | ---: | ---: | ---: |
| single word `telescope` | 320 | 6.92 | 7.9 | 7.9 |
| two words `telescope optics` | 320 | 11.46 | 12.97 | 12.97 |
| exact phrase `"deep sky optics"` | 320 | 22.1 | 22.22 | 22.22 |
| boolean `telescope AND optics NOT cooking` | 320 | 11.48 | 11.73 | 11.73 |
| field filter `telescope tag:astronomy` | 320 | 8.48 | 10.4 | 10.4 |
| natural question `how do you observe distant galaxies` | 320 | 35.44 | 36.7 | 36.7 |
| typo `telescpoe` | 200 | 7.39 | 7.8 | 7.8 |
| suggestions `tele` | — | 0.67 | 0.8 | 0.8 |

### 50,000 documents

| query | hits | p50 | p95 | max |
| --- | ---: | ---: | ---: | ---: |
| single word `telescope` | 320 | 9.11 | 10.16 | 10.16 |
| two words `telescope optics` | 320 | 49.05 | 50.55 | 50.55 |
| exact phrase `"deep sky optics"` | 320 | 47.52 | 48.46 | 48.46 |
| boolean `telescope AND optics NOT cooking` | 320 | 52.64 | 56.6 | 56.6 |
| field filter `telescope tag:astronomy` | 320 | 28.82 | 29.28 | 29.28 |
| natural question `how do you observe distant galaxies` | 320 | 128.76 | 135.72 | 135.72 |
| typo `telescpoe` | 200 | 44.35 | 53.29 | 53.29 |
| suggestions `tele` | — | 12.23 | 12.89 | 12.89 |

## Ranking quality

Mean precision@10 **1**, mean recall@10 **1**.

| query | hits | P@10 | R@10 | ms |
| --- | ---: | ---: | ---: | ---: |
| telescope | 40 | 1 | 1 | 1.33 |
| deep sky optics | 40 | 1 | 1 | 3.09 |
| night sky survey | 40 | 1 | 1 | 2.91 |
| pasta sauces | 40 | 1 | 1 | 2.79 |
| blood marrow | 40 | 1 | 1 | 2.62 |
| constitutional cases | 40 | 1 | 1 | 1.02 |
| training models | 40 | 1 | 1 | 2.92 |
| ice sheets | 40 | 1 | 1 | 2.84 |
| renaissance colour | 40 | 1 | 1 | 1.16 |
| estimation and testing | 40 | 1 | 1 | 2.62 |
| loads and beams | 40 | 1 | 1 | 2.67 |
| observe distant galaxies | 120 | 1 | 1 | 8.45 |
| telescpoe | 40 | 1 | 1 | 1.08 |
