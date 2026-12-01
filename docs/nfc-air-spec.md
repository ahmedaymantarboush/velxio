# The NFC air: the interface a tag part attaches to

> **Why this exists**: a wire ends at the PN532. Past its antenna there is a
> field, and in that field a passive tag that is on no net, has no address and
> is powered by the reader. That is the same hole `simulation/ir/irAir.ts`
> filled for infrared: without a medium, the reader and the tag are two parts
> that can never meet, and every sketch that reads a tag fails for a reason
> that has nothing to do with the sketch.
>
> This file is the contract between the two halves so they can be built and
> tested apart: the **initiator** (the PN532 part, `feat/pn532`) and any
> **target** (the NTAG215 part comes next). It is the interface, not the
> implementation. The bus is `frontend/src/simulation/nfc/nfcAir.ts`.

---

## 1. What the air is

One process-wide bus, the shape `irAir.ts` already uses: no geometry, no
distance, no angle, no line of sight, no idea which board anything is wired
to. A reader that turns its field on and a tag placed anywhere on the canvas
are as coupled as two parts touching. Placing the two parts is the user's
statement of intent; aiming them would be a puzzle, not a simulation.

The air is **synchronous**. `exchange()` returns the answers before it
returns. There is no timer, no delay, no `Date.now()` in the path. A real
tag answers in 80 to 800 µs and a real reader times out on `tRESP`; both are
the reader's and the tag's own business, measured on the guest clock of the
board each sits on, never on the air's.

## 2. The unit on the air: an ISO/IEC 14443-3A frame

A frame is the bytes as they leave the antenna, **CRC_A included**, in the
order they are transmitted (LSB first on the wire, which is the order the
PN532 hands them over). The air does not add a CRC, check one, or strip one.
It carries bytes.

That is deliberate: a tag that answers with a wrong CRC has to fail the way a
real one does, with the PN532 reporting a checksum error to the sketch
(`InDataExchange` status `0x13`, UM0701-02 §7.1), and not by looking mute.

Helpers live next to the bus in `simulation/nfc/iso14443a.ts`:
`crcA(bytes)`, `withCrcA(bytes)`, `crcAOk(frame)`. The polynomial is the one
of ISO/IEC 14443-3 Annex B (0x8408 reflected, init 0x6363, **not** complemented: that is CRC_B).
Check vectors: `30 00` carries `02 A8`, `50 00` carries `57 CD`.

Short frames (REQA, WUPA, and the 7-bit commands of ISO/IEC 14443-3 §6.1) go
on the air as they are: no CRC. `withCrcA` is for the frames that carry one.

## 3. The field

The reader owns the field and says when it changes:

```ts
setField(readerId: string, on: boolean, channel?: string): void
```

Tags hear it through the sink they registered (`NfcFieldEvent`). The field
matters because ISO/IEC 14443-3 hangs real state on it:

- field **on** puts every tag in the field back to `IDLE` (it has just been
  powered up: its RAM state is gone, its EEPROM is not);
- field **off** ends `ACTIVE` and clears `HALT` (a HALTed tag is only
  reachable again after the field has been removed, which is why
  `InListPassiveTarget` after a `HALT` needs a WUPA or a field cycle).

A tag that is in no field is not powered and answers nothing. A reader whose
field is off gets silence from every tag.

## 4. An exchange

```ts
exchange(req: {
  sourceId: string;        // the reader component, skipped on delivery
  frame: Uint8Array;       // bytes as transmitted, CRC_A included when the frame has one
  channel?: string;
}): NfcAnswer[];           // one entry per tag that answered, in registration order
```

`NfcAnswer` is `{ tagId: string; frame: Uint8Array }`. An empty array is a
mute tag: nothing in the field, the tag is HALTed, or it did not like the
frame. Silence is an answer and the reader reports it as one.

## 5. Channels

The same rule as `irAir.ts`, for the same reason (several readers on one
canvas):

- a tag with **no** channel hears every reader;
- a tag **with** a channel hears only readers carrying the same one.

Matching is on the trimmed, lower-cased string. A reader never hears its own
emission.

## 6. Who does what

**The reader (PN532) does the protocol.** The air knows nothing about
anticollision or selection. The PN532 part sends the frames a real PN532
sends and interprets the answers:

| Frame | Bytes | Answer |
|---|---|---|
| REQA | `26` (7 bits, no CRC) | ATQA (2 bytes, no CRC) |
| WUPA | `52` (7 bits, no CRC) | ATQA |
| ANTICOLLISION CL1 | `93 20` | `UID1..UID3 CT` + BCC (5 bytes, no CRC) |
| SELECT CL1 | `93 70 <4 bytes> <BCC>` | SAK + CRC_A |
| ANTICOLLISION CL2 | `95 20` | `UID4..UID7` + BCC |
| SELECT CL2 | `95 70 <4 bytes> <BCC>` | SAK + CRC_A |
| HLTA | `50 00` + CRC_A | none |

Cascade level 2 is what a 7-byte UID needs, and every NTAG has 7 bytes, so
level 2 is not optional. `0x88` is the cascade tag in the first level.

After selection the reader passes the tag's own command set straight through
`InDataExchange` / `InCommunicateThru`; the air does not know those commands
either.

**The tag does its own state machine and its own memory.** It must implement
`IDLE`, `READY`, `ACTIVE`, `HALT`, the cascade of its UID, the BCC, the CRC_A
on every frame that carries one, and the ISO/IEC 14443-3A command set its
silicon implements (NTAG21x: `READ 30`, `FAST_READ 3A`, `WRITE A2`,
`GET_VERSION 60`, `READ_CNT 39`, `PWD_AUTH 1B`, `HALT 50`). It tracks its own
selection: the air carries no per-tag state.

A tag answers only the frames addressed to it in the state it is in. A
`WRITE` to a locked or out-of-range page answers a NAK (`0x0A` A, `0x00` N)
the way the silicon does, and does not change memory. That ACK/NAK is a 4-bit
answer with no CRC_A: the air carries it as one byte (`0A`), and the reader
passes a one-byte answer through as data, not as a checksum error.

## 7. What v1 does not model

Stated here so nobody assumes it is there:

- **One target per `InListPassiveTarget`.** With two tags in the field the
  PN532 part reports a collision (`InDataExchange`/`InListPassiveTarget`
  status `0x05`, abnormal bit-collision) instead of picking one. Byte-level
  anticollision cannot resolve a real bit collision, and pretending to would
  hide a mistake a user would find on the bench.
- **No ISO/IEC 14443-4.** No ATS, no APDU, no `InSelect`. NTAG is 14443-3.
- **No crypto.** MIFARE Classic authentication (`InDataExchange` `0x40`/`0x60`
  commands), `InAuth`, and the SAM are not modelled; a card that needs them
  answers with the protocol error the PN532 would report.
- **No timing, no detuning, no range.** `tRESP`, retries, and antenna
  behaviour are the reader's parameters (`RFConfiguration`), not the air's.

## 8. Across to a QEMU worker

An ESP32 guest asks its I2C bus synchronously from inside QEMU. The part
that answers it is the Python twin in
`backend/app/services/esp32_i2c_slaves.py`, and the twin cannot call the tab:
there is no round trip inside a bus read. So the tab **sends the field's
contents with the part's record** and keeps them current:

```json
{
  "cmd": "sensor_attach",
  "pin": 12345,
  "sensor_type": "pn532",
  "addr": 36,
  "owner": "component-7",
  "cards": [
    {
      "uid": "04A1B2C3D4E5F6",
      "atqa": "4400",
      "sak": "00",
      "pages": ["04A1B2C3", "D4E5F600", "..."],
      "pwd": "FFFFFFFF",
      "pack": "0000",
      "auth": false
    }
  ]
}
```

- `uid`: 7 bytes, hex, no prefix.
- `atqa`, `sak`: hex. ATQA is the two bytes as they cross the air, LSB first: an NTAG answers `44 00`, so write `"4400"`.
- `pages`: the tag's memory as 4-byte pages, hex, **index = page number**,
  page 0 first, the whole memory of the part (NTAG215: 135 pages, 540 bytes).
  A page the tag does not have is absent, never invented.
- `pwd`, `pack`, `auth`: the NTAG21x password and its acknowledge, and
  whether the tag has been authenticated in this field session.

The twin answers the guest from this snapshot. When the guest writes a page
the twin applies it and sends it back, because the tab's tag part owns the
memory:

```json
{ "type": "nfc_tag_write", "owner": "component-7",
  "uid": "04A1B2C3D4E5F6", "page": 4, "data": "DEADBEEF" }
```

The tab updates the tag part and re-sends `cards` in a `sensor_update`, so
the next exchange on either side sees the same memory. Two rules keep the two
copies honest:

1. **The tab is the truth.** The worker's snapshot is a cache of it, sent on
   attach and on every change (a tag entering or leaving the field, a write).
2. **The twin is honest about what it does not know.** A card that is not in
   its snapshot is not in its field: it answers `NbTg = 0`, exactly like a
   reader with nothing in front of it.

The tab-side model and the twin replay the same vectors,
`test/fixtures/i2c-vectors/pn532.json`, so they cannot drift apart. The
format is the one in the README next to that file.

## 9. Where the pieces live

| Piece | Path | Owns |
|---|---|---|
| The air | `frontend/src/simulation/nfc/nfcAir.ts` | delivery, channels, field |
| Frame helpers | `frontend/src/simulation/nfc/iso14443a.ts` | CRC_A, BCC, cascade constants |
| Reader, tab | `frontend/src/simulation/parts/Pn532Part.ts` | framed protocol, commands, anticollision |
| Reader, QEMU | `backend/app/services/esp32_i2c_slaves.py` (`Pn532Slave`) | the same, from the snapshot |
| Reader, canvas | `frontend/src/components/velxio-components/Pn532Element.ts` | the module's pins and its field lamp |
| Tag (next) | `frontend/src/simulation/nfc/Ntag215Part.ts` | the tag: memory, states, CRC |

A tag part attaches to the air with `listenNfc(id, channel, sink)` and
nothing else. That is the whole contract this file exists to fix.
