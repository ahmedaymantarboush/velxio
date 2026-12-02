"""Generates frontend/public/boards/esp32-s3-cam.svg (ESP32-S3-CAM N16R8, 2 x 8 header).

Drawn from the owner's photo of his board (black PCB, FPC connector, orange
flex cable, camera lens over the microSD shell, one RGB LED top left, IO0 / RST
markers, USB-C at the bottom edge). Photo-to-svg scale: x 0.314, y 0.323 from the
board corner; the pad rows sit where the photo's holes are (last pad of each row
is the square one: 3V3 left, 5V right). Keep L / R and PX_L / PX_R / Y0 / DY in step
with src/data/esp32S3CamHeader.ts (a test checks the labels). Units: px at 5 px/mm (140 x 210).
"""
import sys
W, H = 140, 210
L = ['EN', 'TXD', 'RXD', 'IO19', 'IO20', 'IO0', 'GND', '3V3']
R = ['IO41', 'IO40', 'IO39', 'IO38', 'IO47', 'IO14', 'GND', '5V']
PX_L, PX_R, Y0, DY = 9, 131, 92, 13.8
o = []
a = o.append
a(f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">')
a('<defs>'
  '<linearGradient id="pcb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1a1b1f"/><stop offset="1" stop-color="#0d0e10"/></linearGradient>'
  '<linearGradient id="metal" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#c4c6ca"/><stop offset="1" stop-color="#8d8f94"/></linearGradient>'
  '<radialGradient id="lens" cx=".4" cy=".4" r=".7"><stop offset="0" stop-color="#3b4a7a"/><stop offset=".5" stop-color="#10131f"/><stop offset="1" stop-color="#000"/></radialGradient>'
  '<pattern id="flex" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="4" height="4" fill="#d08a2e"/><path d="M0 0H4M0 0V4" stroke="#a4661a" stroke-width=".7"/></pattern>'
  '</defs>')
# PCB, rounded corners
a(f'<rect x="0.5" y="0.5" width="{W-1}" height="{H-1}" rx="9" fill="url(#pcb)" stroke="#2f3136"/>')
a('<rect x="20" y="0" width="95" height="2.5" fill="#9a9ca1"/>')
# IO0 / RST markers (rotated), with their two pads
a('<text transform="translate(14 11) rotate(90)" font-family="Arial" font-size="6" font-weight="bold" fill="#e6e6e6">IO0</text>')
a('<text transform="translate(126 11) rotate(90)" font-family="Arial" font-size="6" font-weight="bold" fill="#e6e6e6">RST</text>')
for x in (11.5, 128.5):
    for y in (28, 31.5):
        a(f'<circle cx="{x}" cy="{y}" r="1.2" fill="#d4af37"/><circle cx="{x}" cy="{y}" r=".5" fill="#111"/>')
a('<text x="74" y="24" font-family="Arial" font-size="7" font-weight="bold" fill="#e8e8e8" text-anchor="middle">ESP32-S3-CAM</text>')
# single RGB LED (WS2812, GPIO48), top left
a('<rect id="rgb" x="6" y="56" width="12" height="12" rx="1" fill="#e8e8e8" stroke="#777"/>')
a('<rect x="10" y="60" width="4" height="4" fill="#caa" opacity=".8"/>')
# FPC connector
a('<rect x="23" y="63" width="91" height="27" rx="1.5" fill="#e9e5da" stroke="#9a968a"/>')
a('<rect x="26" y="67" width="85" height="6" fill="#262626"/>')
a('<rect x="26" y="78" width="85" height="9" rx="1" fill="#f4f1e8" stroke="#bdb8aa" stroke-width=".5"/>')
# orange flex cable down to the camera, OV3660
a('<rect x="53" y="88" width="33" height="62" fill="url(#flex)" stroke="#8a5512" stroke-width=".6"/>')
a('<text transform="translate(60 100) rotate(90)" font-family="Arial" font-size="5" fill="#4a2c08">OV3660</text>')
# microSD socket shell (bottom, SD_MMC 1-bit: CMD 38, CLK 39, D0 40)
a('<rect id="sd-slot" x="29" y="132" width="79" height="76" rx="1.5" fill="url(#metal)" stroke="#6b6e75"/>')
a('<rect x="33" y="140" width="6" height="30" fill="#6f7277" opacity=".6"/>')
a('<rect x="98" y="152" width="4" height="30" fill="#6f7277" opacity=".6"/>')
# camera module on top of the socket
a('<rect x="46" y="144" width="44" height="44" rx="3" fill="#15161a" stroke="#07070a"/>')
a('<circle cx="68" cy="166" r="17" fill="#202226" stroke="#0a0a0c" stroke-width="1.5"/>')
a('<circle cx="68" cy="166" r="11" fill="url(#lens)" stroke="#444" stroke-width="1"/>')
a('<circle cx="64.5" cy="162.5" r="2.4" fill="#fff" opacity=".35"/>')
# USB-C on the bottom edge
a('<rect x="64" y="204.5" width="22" height="5" rx="1" fill="#b0b3b8" stroke="#6b6e75" stroke-width=".5"/>')
# headers: round pads, the last of each row is the square one
for side, names, x, ax in ((0, L, PX_L, 14), (1, R, PX_R, W-14)):
    for i, n in enumerate(names):
        y = Y0 + i * DY
        if i == len(names) - 1:
            a(f'<rect x="{x-3.2}" y="{y-3.2:.1f}" width="6.4" height="6.4" fill="#cfd0d3"/><rect x="{x-1.4}" y="{y-1.4:.1f}" width="2.8" height="2.8" fill="#111"/>')
        else:
            a(f'<circle cx="{x}" cy="{y:.1f}" r="3.2" fill="#cfd0d3"/><circle cx="{x}" cy="{y:.1f}" r="1.5" fill="#111"/>')
        anchor = 'start' if side == 0 else 'end'
        a(f'<text x="{ax}" y="{y+2:.1f}" font-family="Arial" font-size="5.2" fill="#f2f2f2" text-anchor="{anchor}">{n}</text>')
a('</svg>')
open(sys.argv[1] if len(sys.argv) > 1 else 'esp32-s3-cam.svg', 'w').write('\n'.join(o))
