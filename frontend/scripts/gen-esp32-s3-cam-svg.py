"""Generates frontend/public/boards/esp32-s3-cam.svg (ESP32-S3-CAM N16R8, 2 x 10 header).

Header labels as printed on the Fut Electronics product photo; the 7th left pad
is a placeholder ('IO6?') until verified. Keep L / R in step with
src/data/esp32S3CamHeader.ts (a test checks it). Units: px at 5 px/mm (140 x 210).
"""
import sys
W, H = 140, 210
L = ['3V3', 'GND', 'IO0', 'IO4', 'IO5', 'IO6', 'IO6?', 'IO7', 'IO10', '3V3']
R = ['IO48', 'IO47', 'IO38', 'IO39', 'IO40', 'IO41', 'IO42', 'RXD', 'TXD', 'GND']
PX_L, PX_R, Y0, DY = 6, 134, 60, 12.7
o = []
a = o.append
a(f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">')
a('<defs><linearGradient id="pcb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1b1b1f"/><stop offset="1" stop-color="#0c0c0f"/></linearGradient>'
  '<linearGradient id="metal" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#d9dadc"/><stop offset="1" stop-color="#9a9ca0"/></linearGradient>'
  '<radialGradient id="lens" cx=".4" cy=".4" r=".7"><stop offset="0" stop-color="#3b4a7a"/><stop offset=".5" stop-color="#10131f"/><stop offset="1" stop-color="#000"/></radialGradient></defs>')
a(f'<rect x="0.5" y="0.5" width="{W-1}" height="{H-1}" rx="5" fill="url(#pcb)" stroke="#2c2c33"/>')
# WS2812 flash LED (GPIO48), top right
a('<rect id="rgb" x="104" y="6" width="12" height="12" fill="#e8e8e8" stroke="#777"/>')
a('<text x="68" y="17" font-family="Arial" font-size="8" font-weight="bold" fill="#eee" text-anchor="middle">ESP32-S3-CAM</text>')
# FPC camera connector (top)
a('<rect x="30" y="26" width="80" height="14" rx="1.5" fill="#e9e5da" stroke="#999"/>')
a('<rect x="34" y="29" width="72" height="5" fill="#222"/>')
# OV2640 camera plugged in: ribbon + lens board
a('<rect x="62" y="38" width="16" height="20" fill="#b7791f" opacity=".95"/>')
a('<rect x="40" y="56" width="60" height="50" rx="2" fill="#0f5a2d" stroke="#0a3c1e"/>')
a('<rect x="50" y="62" width="40" height="38" rx="2" fill="#222" stroke="#111"/>')
a('<circle cx="70" cy="81" r="15" fill="url(#lens)" stroke="#666" stroke-width="1.4"/>')
a('<circle cx="65" cy="76" r="3" fill="#fff" opacity=".35"/>')
a('<text x="70" y="103" font-family="Arial" font-size="5" fill="#cfe" text-anchor="middle">OV2640</text>')
# ESP32-S3 module shield
a('<rect x="36" y="110" width="68" height="26" rx="2" fill="url(#metal)" stroke="#777"/>')
a('<text x="70" y="121" font-family="Arial" font-size="6" font-weight="bold" fill="#444" text-anchor="middle">ESP32-S3</text>')
a('<text x="70" y="130" font-family="Arial" font-size="5" fill="#555" text-anchor="middle">N16R8</text>')
# microSD socket (bottom, SD_MMC 1-bit: CMD 38, CLK 39, D0 40)
a('<rect id="sd-slot" x="26" y="142" width="88" height="62" rx="1.5" fill="#b9bcc2" stroke="#6b6e75"/>')
a('<rect x="30" y="146" width="80" height="54" fill="#2b2f36"/>')
a('<rect id="sd-card" x="46" y="150" width="48" height="50" rx="1.5" fill="#1d3a6e" stroke="#0e1f3d"/>')
a('<text x="70" y="178" font-family="Arial" font-size="6" fill="#cfd8ee" text-anchor="middle">microSD</text>')
# headers
for side, names, x, ax in ((0, L, PX_L, 14), (1, R, PX_R, W-14)):
    for i, n in enumerate(names):
        y = Y0 + i * DY
        a(f'<circle cx="{x}" cy="{y:.1f}" r="3.4" fill="#f5c518"/><circle cx="{x}" cy="{y:.1f}" r="1.5" fill="#111"/>')
        anchor = 'start' if side == 0 else 'end'
        a(f'<text x="{ax}" y="{y+2:.1f}" font-family="Arial" font-size="5.2" fill="#f2f2f2" text-anchor="{anchor}">{n}</text>')
a('</svg>')
open(sys.argv[1] if len(sys.argv) > 1 else 'esp32-s3-cam.svg', 'w').write('\n'.join(o))
