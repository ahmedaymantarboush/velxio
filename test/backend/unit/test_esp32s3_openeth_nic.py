"""
Tests for ESP32-S3 OpenCores Ethernet (openeth) NIC argument injection.

The S3 machine models no WiFi radio, but esp32s3_init_openeth realizes an
OpenCores Ethernet MAC whenever a NIC exists, at the MMIO/IRQ layout
ESP-IDF's CONFIG_ETH_USE_OPENETH driver expects. The worker therefore hands
esp32s3-picsimlab `-nic user,model=open_eth` unconditionally, giving an
openeth sketch real outbound networking (slirp: DNS, TCP, TLS).

Verified end-to-end on libqemu 1.2.12-psramfix: an IDF 6.1 ETH_USE_OPENETH
app on esp32s3-picsimlab leased 10.0.2.15 via DHCP and passed DNS +
HTTP + HTTPS (cert bundle validated) against a real host.

Verifies that:
  - esp32s3-picsimlab gets `-nic user,model=open_eth` whether or not the
    sketch was scanned as WiFi-using (the guess is never load-bearing)
  - no hostfwd is generated for the S3 (its guest IP is slirp's 10.0.2.15,
    not the WiFi net's 192.168.4.15, and nothing proxies to it yet)
  - the classic ESP32 and C3 decisions are untouched
"""
import unittest

from app.services.esp32_worker import wifi_nic_arg

S3 = 'esp32s3-picsimlab'


class TestEsp32S3OpenEthNic(unittest.TestCase):
    """QEMU arg construction for ESP32-S3 openeth networking."""

    def test_s3_gets_open_eth_nic(self):
        nic = wifi_nic_arg(S3, wifi_enabled=False)
        self.assertIsNotNone(nic)
        self.assertIn('model=open_eth', nic)
        self.assertTrue(nic.startswith('user,'))

    def test_s3_nic_unconditional_on_wifi_scan(self):
        """The NIC is attached whether or not the sketch was scanned as
        WiFi-using: the machine hardware exists either way, and a
        source-scanning guess must not be load-bearing."""
        self.assertEqual(wifi_nic_arg(S3, wifi_enabled=False),
                         wifi_nic_arg(S3, wifi_enabled=True))

    def test_s3_no_hostfwd(self):
        """No hostfwd on the S3: the guest sits on slirp's default net
        (10.0.2.15), not the WiFi net, and nothing proxies to it yet."""
        nic = wifi_nic_arg(S3, wifi_enabled=True, hostfwd_port=12345)
        self.assertNotIn('hostfwd', nic)

    def test_s3_no_wifi_net(self):
        """The S3 NIC must not claim the WiFi model or its 192.168.4.0/24
        net; there is no esp32_wifi device on this machine."""
        nic = wifi_nic_arg(S3, wifi_enabled=True)
        self.assertNotIn('esp32_wifi', nic)
        self.assertNotIn('192.168.4', nic)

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
