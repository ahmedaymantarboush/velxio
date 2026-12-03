# Bringing ESP-IDF 5.5 + arduino-esp32 back into the Docker image

`Dockerfile.standalone` ships **ESP-IDF v6.1 only**. It does not ship ESP-IDF
5.5.4 or arduino-esp32 3.3.10, to save about 0.8 GB of download and about
1.5 GB of image. What that costs:

- ESP32 **Arduino (.ino) sketches** do not build. The compile route refuses them
  with a clear message (`_esp32_arduino_unavailable_message` in
  `backend/app/api/routes/compile.py`, switched on by
  `ENV VELXIO_NO_ESP32_ARDUINO=1` in the Dockerfile).
- esp32c6 Arduino sketches (they need IDF 5).
- Pure ESP-IDF projects (C/C++ with `app_main`), AVR, RP2040 and ATtiny
  (arduino-cli) are unaffected.

The full previous Dockerfile, with both trees, is in git history: the last
commit before the slim change on `develop` is `bc18b3c15ee79d665ff73a3e4eb49c9a697fa4f3`
(`git show bc18b3c:Dockerfile.standalone`).

## Steps

1. In `Dockerfile.standalone`, add two more download stages next to `idf-src`
   and `idf-tools` (same pattern, so they are cached on their own):

   ```dockerfile
   FROM ubuntu:22.04 AS idf5-src
   RUN apt-get -o Acquire::Retries=5 update && apt-get -o Acquire::Retries=5 install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
   RUN set -e; for i in 1 2 3 4 5; do rm -rf /opt/esp-idf-v5; \
         git clone -b v5.5.4 --recursive --depth=1 --shallow-submodules https://github.com/espressif/esp-idf.git /opt/esp-idf-v5 && break; \
         [ "$i" = 5 ] && exit 1; sleep 10; done
   RUN set -e; for i in 1 2 3 4 5; do rm -rf /opt/arduino-esp32-3; \
         git clone --branch 3.3.10 --depth=1 --recursive --shallow-submodules https://github.com/espressif/arduino-esp32.git /opt/arduino-esp32-3 && break; \
         [ "$i" = 5 ] && exit 1; sleep 10; done; rm -rf /opt/arduino-esp32-3/.git
   ```

   and an `idf5-tools` stage that copies `/opt/esp-idf-v5` from `idf5-src` and
   runs `./install.sh esp32,esp32s3,esp32c3,esp32c6` the way `idf-tools` does,
   then `rm -rf .git docs examples`. Both IDF trees share `/root/.espressif`:
   install v5 first, then v6 on top (as the old Dockerfile did), or copy both
   `/root/.espressif` directories into the final stage and merge them.
2. Final stage: `COPY --from=idf5-tools /opt/esp-idf-v5 /opt/esp-idf-v5`,
   `COPY --from=idf5-src /opt/arduino-esp32-3 /opt/arduino-esp32-3`, merge the
   v5 `/root/.espressif`, and point the legacy symlinks back at v5:
   `ln -sn /opt/esp-idf-v5 /opt/esp-idf && ln -sn /opt/arduino-esp32-3 /opt/arduino-esp32`.
3. Restore `ENV ARDUINO_ESP32_PATH=/opt/arduino-esp32`, and the IDF v5.5 python
   env rebuild with the container's python 3.12 (see the old file: it also
   installs `idf-component-manager>=3.1,<4` and relaxes the pin in
   `espidf.constraints.v5.5.txt` and `requirements.core.txt`). Also run the
   `ldgen_cache.py` wrapper loop over `/opt/esp-idf-v5` as well as `/opt/esp-idf-v6`.
4. **Delete `ENV VELXIO_NO_ESP32_ARDUINO=1`.** With the core present the check
   returns nothing either way (it looks for an installed core), but the variable
   should not stay set on an image that has one.
5. Keep `VELXIO_IDF_MAJOR=6` if pure ESP-IDF builds should stay on 6.1.
   The Arduino path always builds on the v5 tree.
