# Vendored board-manager indexes

Snapshot copies of every third-party Arduino board-manager index the
entrypoint registers, so a fresh deployment works even when an index host is
down or the first boot's `core update-index` fails (slow/flaky links fail
these downloads with "context deadline exceeded" more often than not).

## Why this exists

`package_drazzy.com_index.json` (Spence Konde's ATTinyCore index) is served
from drazzy.com, which has repeatedly had TLS problems — most recently a
certificate that expired on 2026-06-22 and stayed expired for weeks, while
the host also began 301-redirecting `http://` to `https://`, defeating the
plain-http URL we pin to sidestep exactly this. See issue #254.

`package_esp32_index.json` (Espressif) and `package_rp2040_index.json`
(Earle Philhower) are hosted on GitHub, which is reliable in general — but
the same failure mode applies on any first boot where the network is too
slow for arduino-cli's download timeout, so they are vendored too.

Two things go wrong when an index cannot be downloaded:

1. `arduino-cli core update-index` exits non-zero, so any image build that
   runs it in a `RUN ... && ...` chain fails hard.
2. Worse, at runtime: if the arduino-cli config references the index URL but
   the index *file* was never downloaded, arduino-cli fails instance
   initialization outright — which breaks every compile, including boards
   that have nothing to do with that index.

A stale index is fine (we pin ATTinyCore 1.4.1, whose platform archive and
micronucleus tool both download from github.com, not drazzy.com/azduino.com;
the esp32 and rp2040 cores name exact releases likewise hosted on github.com).
A missing index is not. So we vendor the indexes and seed them wherever they
could be missing:

- `Dockerfile.standalone` copies this directory to `/opt/arduino15-seed/`;
  `docker/entrypoint.sh` copies any missing `package_*.json` into
  `/root/.arduino15/` at boot. This also heals pre-existing named volumes
  created by older images (the actual trigger of issue #254).
- `backend/Dockerfile` copies the index into `/root/.arduino15/` before
  running a now-tolerant `core update-index`.

## Refreshing the snapshots

```sh
curl -fL https://drazzy.com/package_drazzy.com_index.json \
    -o backend/board-indexes/package_drazzy.com_index.json
curl -fL https://raw.githubusercontent.com/espressif/arduino-esp32/gh-pages/package_esp32_index.json \
    -o backend/board-indexes/package_esp32_index.json
curl -fL https://github.com/earlephilhower/arduino-pico/releases/download/global/package_rp2040_index.json \
    -o backend/board-indexes/package_rp2040_index.json
```

There is no need to refresh on a schedule — each file only has to be recent
enough to describe the pinned core versions. `core update-index` at boot
refreshes whatever is reachable.
