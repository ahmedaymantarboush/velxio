# ESP-IDF 5.5 + arduino-esp32 in the Docker image

`Dockerfile.standalone` ships **both** ESP-IDF v5.5.4 + arduino-esp32 3.3.10
(ESP32 Arduino sketches, esp32c6 Arduino) and ESP-IDF v6.1 (default for pure
ESP-IDF projects). Each tree is built in its own stages (`idf5-src`,
`arduino-esp32-src`, `idf5-tools`, `idf-src`, `idf-tools`) so a change or a
failure elsewhere never repeats those downloads.

## A slim image without IDF 5 and arduino-esp32

For a build where download size matters more than ESP32 Arduino support, a
slim variant was merged to `develop` once (`65e16b1e939fda5dfd6796ee418dbe2181a6e32e`;
`git show 65e16b1:Dockerfile.standalone`). It saves about 0.8 GB of download on
a cold build and roughly 1.1-1.5 GB of compressed image (measured pieces and
estimates are in the report for that change). To go back to it:

1. Delete the `idf5-src`, `arduino-esp32-src` and `idf5-tools` stages.
2. In the final stage drop the v5 `COPY --from` lines, the `ARDUINO_ESP32_PATH`
   env, the `/opt/arduino-esp32` symlink, the v5 python-env block and the v5
   requirements file; point the `/opt/esp-idf` symlink at `/opt/esp-idf-v6`;
   run the ldgen wrapper loop on `/opt/esp-idf-v6` only; set
   `ENV VELXIO_IDF_MAJOR=6`.
3. Add `ENV VELXIO_NO_ESP32_ARDUINO=1`. With it set, and no arduino-esp32 core
   found, `_esp32_arduino_unavailable_message()` in
   `backend/app/api/routes/compile.py` refuses an ESP32 `.ino` sketch with a
   clear message ("use the ESP-IDF language or an image with arduino-esp32")
   instead of letting it fail inside the build. The variable has no effect on
   an image that has the core, and the full image does not set it.
