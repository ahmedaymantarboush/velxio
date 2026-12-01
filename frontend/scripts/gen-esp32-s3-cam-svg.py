#!/usr/bin/env python3
"""Generates frontend/public/boards/esp32-s3-cam.svg (Freenove ESP32-S3-WROOM CAM).

Geometry from Freenove's official pinout image (Freenove_ESP32_S3_WROOM_Board/
ESP32S3_Pinout.png): two 20-pin 2.54 mm headers, 25.4 mm apart, board about
27.8 x 56.7 mm. Units: SVG user units are px at 5 px/mm so the file matches
Esp32Element's pin table (139 x 284).
"""
import sys
W, H = 139, 284
L = ['3V3','EN','4','5','6','7','15','16','17','18','8','3','46','9','10','11','12','13','14','5V']
R = ['TX','RX','1','2','42','41','40','39','38','37','36','35','0','45','48','47','21','20','19','GND']
PX_L, PX_R, Y0, DY = 6, 133, 37, 12.7
o = []
a = o.append
a(f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">')
a('<defs><linearGradient id="pcb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1b1b1f"/><stop offset="1" stop-color="#0c0c0f"/></linearGradient>'
  '<linearGradient id="metal" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#d9dadc"/><stop offset="1" stop-color="#9a9ca0"/></linearGradient>'
  '<radialGradient id="lens" cx=".4" cy=".4" r=".7"><stop offset="0" stop-color="#3b4a7a"/><stop offset=".5" stop-color="#10131f"/><stop offset="1" stop-color="#000"/></radialGradient></defs>')
a(f'<rect x="0.5" y="0.5" width="{W-1}" height="{H-1}" rx="6" fill="url(#pcb)" stroke="#2c2c33"/>')
# antenna keep-out + meander
a('<rect x="38" y="2" width="63" height="34" fill="#e8e6dc" opacity=".92"/>')
a('<path d="M44 30 V10 H52 V28 H60 V10 H68 V28 H76 V10 H84 V28 H92 V8 H96" fill="none" stroke="#c8a24a" stroke-width="2.2"/>')
# module shield
a('<rect x="32" y="36" width="75" height="92" rx="2" fill="url(#metal)" stroke="#777"/>')
a('<text x="69.5" y="66" font-family="Arial" font-size="7" font-weight="bold" fill="#444" text-anchor="middle">ESP32-S3-WROOM-1</text>')
a('<text x="69.5" y="76" font-family="Arial" font-size="5.5" fill="#555" text-anchor="middle">N16R8</text>')
for i in range(12):
    a(f'<rect x="{32+i*6.3:.1f}" y="127" width="3.2" height="4" fill="#c9a24a"/>')
for k in range(2):
    for i in range(14):
        a(f'<rect x="{31 + k*77}" y="{40+i*6.2:.1f}" width="2" height="3.2" fill="#c9a24a"/>')
# FPC camera connector
a('<rect x="35" y="168" width="69" height="23" rx="1.5" fill="#e9e5da" stroke="#999"/>')
a('<rect x="40" y="171" width="59" height="8" fill="#222"/>')
a('<rect x="40" y="183" width="59" height="4" fill="#bbb"/>')
# OV2640 camera board plugged in (flat cable up, lens board over module bottom)
a('<rect x="58" y="140" width="23" height="30" fill="#b7791f" opacity=".95"/>')
a('<rect x="46" y="96" width="47" height="46" rx="2" fill="#0f5a2d" stroke="#0a3c1e"/>')
a('<rect x="54" y="101" width="31" height="31" rx="2" fill="#222" stroke="#111"/>')
a('<circle cx="69.5" cy="116.5" r="12.5" fill="url(#lens)" stroke="#666" stroke-width="1.4"/>')
a('<circle cx="65" cy="112" r="2.6" fill="#fff" opacity=".35"/>')
a('<text x="69.5" y="138" font-family="Arial" font-size="5" fill="#cfe" text-anchor="middle">OV2640</text>')
# USB-C x2
for x in (35, 80):
    a(f'<rect x="{x}" y="250" width="24" height="33" fill="#c9cbd0" stroke="#777"/><rect x="{x+4}" y="278" width="16" height="5" fill="#444"/>')
# microSD socket between the two USB-C ports (SD_MMC 1-bit: CMD 38, CLK 39, D0 40)
a('<rect id="sd-slot" x="62" y="256" width="15" height="27" rx="1" fill="#b9bcc2" stroke="#6b6e75"/>')
a('<rect x="64" y="259" width="11" height="17" fill="#2b2f36"/>')
a('<rect id="sd-card" x="65" y="263" width="9" height="13" fill="#1d3a6e" stroke="#0e1f3d"/>')
a('<text x="69.5" y="254" font-family="Arial" font-size="3.6" fill="#ddd" text-anchor="middle">microSD</text>')
# silk title
a('<text x="69.5" y="208" font-family="Arial" font-size="8" font-weight="bold" fill="#eee" text-anchor="middle">ESP32-S3-CAM</text>')

# buttons, LEDs, WS2812
a('<rect x="30" y="226" width="10" height="12" fill="#444" stroke="#777"/><text x="35" y="246" font-family="Arial" font-size="4" fill="#ddd" text-anchor="middle">EN/RST</text>')
a('<rect x="98" y="226" width="10" height="12" fill="#444" stroke="#777"/><text x="103" y="246" font-family="Arial" font-size="4" fill="#ddd" text-anchor="middle">BOOT</text>')
for i, t in enumerate(['ON', 'RX', 'TX', 'IO2']):
    a(f'<rect x="{49+i*7}" y="228" width="4" height="6" fill="#2a2a2a" id="led-{t.lower()}"/><text x="{51+i*7}" y="241" font-family="Arial" font-size="3.4" fill="#ddd" text-anchor="middle">{t}</text>')
a('<rect id="rgb" x="85" y="229" width="8" height="8" fill="#e8e8e8" stroke="#777"/><text x="89" y="244" font-family="Arial" font-size="3.4" fill="#ddd" text-anchor="middle">48</text>')
# headers
for side, names, x, ax in ((0, L, PX_L, 14), (1, R, PX_R, W-14)):
    for i, n in enumerate(names):
        y = Y0 + i * DY
        col = '#f5c518'
        a(f'<circle cx="{x}" cy="{y:.1f}" r="3.4" fill="{col}"/><circle cx="{x}" cy="{y:.1f}" r="1.5" fill="#111"/>')
        anchor = 'start' if side == 0 else 'end'
        a(f'<text x="{ax}" y="{y+2:.1f}" font-family="Arial" font-size="5.6" fill="#f2f2f2" text-anchor="{anchor}">{n}</text>')
a('</svg>')
open(sys.argv[1] if len(sys.argv) > 1 else 'esp32-s3-cam.svg', 'w').write('\n'.join(o))
