"""
Tests for ESP32-S3 OpenCores Ethernet (openeth) NIC argument injection.

The S3 machine models no WiFi radio, but esp32s3_init_openeth realizes an
OpenCores Ethernet MAC whenever a NIC exists, at the MMIO/IRQ layout
ESP-IDF's CONFIG_ETH_USE_OPENETH driver expects. The worker therefore hands
esp32s3-picsimlab `-nic user,net=192.168.4.0/24` with NO model= (the
default NIC is what the openeth device claims via qemu_create_nic_device
match_default), unconditionally, giving an openeth sketch real outbound
networking (slirp: DNS, TCP, TLS, WSS).

Verified end-to-end on libqemu 1.2.12-psramfix: an IDF 6.1 ETH_USE_OPENETH
app on esp32s3-picsimlab leased 192.168.4.15 via DHCP and passed DNS +
HTTP + HTTPS (cert bundle validated) against a real host; the openeth lane
verified the same shape on IDF 5.5.4 plus SNTP and a WSS echo.

Verifies that:
  - esp32s3-picsimlab gets `-nic user,net=192.168.4.0/24` (no model=)
    whether or not the sketch was scanned as WiFi-using
  - a WiFi-scanned S3 with a port gets the same hostfwd suffix shape as the
    WiFi boards (guest IP 192.168.4.15 on the shared net)
  - the classic ESP32 and C3 decisions are untouched
"""
import unittest

from app.services.esp32_worker import wifi_nic_arg

S3 = 'esp32s3-picsimlab'


class TestEsp32S3OpenEthNic(unittest.TestCase):
    """QEMU arg construction for ESP32-S3 openeth networking."""

    def test_s3_gets_default_nic_on_wifi_subnet(self):
        """The S3 NIC carries no model=: the default NIC is what the openeth
        device claims (qemu_create_nic_device match_default), and it sits on
        the same 192.168.4.0/24 slirp net as the WiFi boards so the shared
        hostfwd/gateway path applies unchanged."""
        nic = wifi_nic_arg(S3, wifi_enabled=False)
        self.assertIsNotNone(nic)
        self.assertNotIn('model=', nic)
        self.assertIn('net=192.168.4.0/24', nic)
        self.assertTrue(nic.startswith('user,'))

    def test_s3_nic_unconditional_on_wifi_scan(self):
        """The NIC is attached whether or not the sketch was scanned as
        WiFi-using: the machine hardware exists either way, and a
        source-scanning guess must not be load-bearing."""
        self.assertEqual(wifi_nic_arg(S3, wifi_enabled=False),
                         wifi_nic_arg(S3, wifi_enabled=True))

    def test_s3_hostfwd_shaped_like_wifi_boards(self):
        """A WiFi-using sketch with a hostfwd port gets the same forward as
        the WiFi boards: the S3 guest leases 192.168.4.15 on the shared net.
        (Inbound hostfwd to a guest server is untested on the S3 — the rule
        is passed through, not yet a promised path.)"""
        nic = wifi_nic_arg(S3, wifi_enabled=True, hostfwd_port=12345)
        self.assertIn('hostfwd=tcp:127.0.0.1:12345-192.168.4.15:80', nic)

    def test_s3_hostfwd_absent_without_wifi_or_port(self):
        self.assertNotIn('hostfwd', wifi_nic_arg(S3, wifi_enabled=False,
                                                 hostfwd_port=12345))
        self.assertNotIn('hostfwd', wifi_nic_arg(S3, wifi_enabled=True,
                                                 hostfwd_port=0))

    def test_s3_no_wifi_model(self):
        """The S3 NIC must not claim a WiFi device model; there is no
        esp32_wifi device on this machine."""
        nic = wifi_nic_arg(S3, wifi_enabled=True)
        self.assertNotIn('esp32_wifi', nic)

    def test_classic_esp32_unchanged(self):
        nic = wifi_nic_arg('esp32-picsimlab', wifi_enabled=True,
                           hostfwd_port=12345)
        self.assertIn('model=esp32_wifi', nic)
        self.assertIn('hostfwd=tcp:127.0.0.1:12345-192.168.4.15:80', nic)

    def test_c3_unchanged(self):
        self.assertIsNone(wifi_nic_arg('esp32c3-picsimlab', wifi_enabled=False))
        nic = wifi_nic_arg('esp32c3-picsimlab', wifi_enabled=True)
        self.assertIn('model=esp32c3_wifi', nic)


if __name__ == '__main__':
    unittest.main()
