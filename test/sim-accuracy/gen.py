# Generates the .vlx projects used by the accuracy runs.
import json, sys
def wire(i, a, b):
    return {"id": f"w{i}", "start": {"componentId": a[0], "pinName": a[1], "x": 0, "y": 0},
            "end": {"componentId": b[0], "pinName": b[1], "x": 0, "y": 0}, "waypoints": [], "color": "#22c55e"}
def comp(i, mid, x, y, props=None):
    return {"id": i, "metadataId": mid, "x": x, "y": y, "properties": props or {}}
def proj(name, comps, wires, boards=None):
    return {"format": "velxio-project", "version": 1, "exportedAt": "2026-12-01T18:00:00.000Z", "name": name,
            "boards": boards or [], "fileGroups": {}, "components": comps,
            "wires": [wire(i, a, b) for i, (a, b) in enumerate(wires)], "activeBoardId": (boards[0]["id"] if boards else None)}
def save(n, p):
    json.dump(p, open(f"projects/{n}.vlx", "w"), indent=1)
M = "\u2212"
# T1 Ohm: 9V battery -> 1k -> 2k2 -> back (series), voltmeters over each, ammeter in series
save("ohm-divider", proj("Ohm divider", [
    comp("bat", "battery-9v", 100, 200), comp("r1", "resistor-1k", 300, 100, {"value": "1000"}),
    comp("r2", "resistor-2k2", 500, 200, {"value": "2200"}), comp("am", "instr-ammeter", 300, 300),
    comp("vm2", "instr-voltmeter", 700, 200)],
    [(("bat", "+"), ("am", "A+")), (("am", "A-"), ("r1", "1")), (("r1", "2"), ("r2", "1")), (("r2", "2"), ("bat", M)),
     (("vm2", "V+"), ("r2", "1")), (("vm2", "V-"), ("r2", "2"))]))
# T2 LED + resistor from 9V: 330 ohm
save("led-resistor", proj("LED resistor", [
    comp("bat", "battery-9v", 100, 200), comp("r1", "resistor-330", 300, 100, {"value": "330"}),
    comp("d1", "led", 500, 200, {"color": "red"}), comp("am", "instr-ammeter", 300, 300)],
    [(("bat", "+"), ("am", "A+")), (("am", "A-"), ("r1", "1")), (("r1", "2"), ("d1", "A")), (("d1", "C"), ("bat", M))]))
# T4 RC step from an Uno pin: D8 -> 10k -> node -> 1u -> GND; tau = 10 ms
uno = {"id": "uno1", "boardKind": "arduino-uno", "x": 100, "y": 200, "languageMode": "arduino", "serialBaudRate": 115200}
def with_sketch(p):
    p["boards"][0]["activeFileGroupId"] = "g1"; p["fileGroups"] = {"g1": [{"name": "sketch.ino", "content": "void setup(){}\nvoid loop(){}\n"}]}; return p
save("rc-uno", with_sketch(proj("RC step", [
    comp("r1", "resistor-10k", 500, 200, {"value": "10000"}), comp("c1", "cap-1u", 700, 300, {"value": "1e-6"}),
    comp("vm", "instr-voltmeter", 900, 300)],
    [(("uno1", "D8"), ("r1", "1")), (("r1", "2"), ("c1", "1")), (("c1", "2"), ("uno1", "GND")),
     (("vm", "V+"), ("c1", "1")), (("vm", "V-"), ("c1", "2"))], boards=[dict(uno)])))
save("toggle-uno", with_sketch(proj("Toggle", [comp("r1", "resistor-1k", 500, 200, {"value": "1000"}), comp("d1", "led", 700, 200, {"color": "green"})],
    [(("uno1", "D8"), ("r1", "1")), (("r1", "2"), ("d1", "A")), (("d1", "C"), ("uno1", "GND"))], boards=[dict(uno)])))
