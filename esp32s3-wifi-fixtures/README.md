# ESP32-S3 Wi-Fi fixture

`wifi_net` is an ESP-IDF 5.5.4 sketch that exercises everything a simulated S3 has to
get right to be on the network: join `Velxio-GUEST`, resolve `example.com`, fetch it
over HTTP, set the clock from SNTP, fetch it again over HTTPS with the certificate
bundle validated, then open a WSS connection and wait for one echoed message. It
reboots and repeats, so a single run shows the chain twice.

Build the sketch with `idf.py set-target esp32s3 build`, then from the repo root, with
the spike `libqemu-xtensa.so` and the ROMs in the working directory:

```
VX_ELF=$PWD/esp32s3-wifi-fixtures/wifi_net/build/wifi_net.elf \
python3 esp32s3-wifi-fixtures/run_wifi.py esp32s3-wifi-fixtures/flash.bin 120 nic
```

Expected serial markers, in order, on every boot:

```
VX_BOOT wifi_net
VX_WIFI_INIT ESP_OK
VX_SCAN rc=ESP_OK count=4
VX_EVENT sta_connected
VX_GOT_IP 192.168.4.15 gw 192.168.4.2
VX_DNS_OK example.com <address>
VX_HTTP rc=ESP_OK status=200
VX_TIME <unix time> OK
VX_HTTPS rc=ESP_OK status=200
VX_WSS_CONNECTED
VX_WSS_RX velxio-hi
VX_DONE
```

The station MAC comes from the eFuse default and reads `c4:0a:24:fe:10:01` on a chip
that never burned a MAC block, the same value the C3 model gives.

## Opt-in

The S3 Wi-Fi model only appears when the NIC is asked for explicitly:
`backend/app/services/esp32_worker.py` adds `-nic user,model=esp32s3_wifi,net=192.168.4.0/24`
only when `VELXIO_S3_WIFI=1` is set. Without it the machine gets no Wi-Fi NIC at all, so an
older library can never be handed a device it does not know.

## Known, and deliberately not fixed

`-d guest_errors` logs three reads per boot of
`Invalid read at addr 0x10200C, size 4, region 'er', reason: rejected`, from ROM code
(PCs `0x403cda65`, `0x403cdab9` and `0x420072c3`). It predates the Wi-Fi work, it does
not touch address 0, and the whole chain passes with it in the log. Chase it if it
grows in count or moves address; otherwise leave it, so the log stays readable for the
next real fault.

The station MAC `c4:0a:24:fe:10:01` is the C3 model's default, byte for byte, and that is a
choice: `c4:0a:24` is a real-looking unicast address whose OUI is not registered to
Espressif, the locally-administered bit is not set, and every simulated S3 on the same
network gets the same MAC, so two of them would collide on one bridge. Parity with the C3
was chosen over a locally-administered default, because the C3's value is load-bearing for
existing fixtures and a cosmetic address is not worth a regression. Change both models
together, deliberately, if that ever needs to change.

The addr-0 reads that used to fill the same log (1086 lines per boot) are fixed: the
GDMA descriptor walk read a null descriptor at the end of a list. See patch 0010.

## Fixture evidence

The I2S, camera and C3 logs from the round-4 fixture runs are attached to the release tag `qemu-s3wifi-r4evidence-47058395819-1` (run `47058395819`), with a manifest that states the patch order and the method.
