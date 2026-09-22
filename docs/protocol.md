# LD6004 Serial Protocol (TinyFrame)

Reverse-engineered from live captures and
[`javierconfoie/esphome-ld6004`](https://github.com/javierconfoie/esphome-ld6004)
(MIT). UART0 on module pins 3 (RX0) / 4 (TX0), 115200 8N1.

## Frame layout

```
SOF  id_hi  id_lo  len_hi  len_lo  type_hi  type_lo  hdr_cksum  [data...]  data_cksum
```

- `SOF` = **0x01** (not 0xFF — 0xFF bytes in the stream are payload/type data)
- `id` — 2-byte frame ID, big-endian, increments per frame
- `len` — 2-byte payload length, big-endian (excludes header)
- `type` — 2-byte frame type, big-endian
- Checksums = **~XOR** (XOR all bytes, then bitwise NOT):
  - `hdr_cksum` over header bytes 0–6
  - `data_cksum` over the payload (len=0 frames have no data checksum)
- Verified against captures: XOR `01 00 05 00 10 0a 0a` = 0x14 → ~0x14 = **0xEB** ✓

## Frame types

| Type | Dir | Meaning |
|------|-----|---------|
| 0x0201 | H→M | Control command |
| 0x0202 | H→M | Set detection/interference/dwell zone |
| 0x0203 | H→M | Set delay seconds |
| 0x0204 | H→M | Set Z range |
| 0x0205 | H→M | Set sleep time |
| 0x0206 | H→M | Set dwell lifecycle |
| 0x0207 | H→M | **Set output interval** (1 = max ~10 Hz) |
| 0x0F0F | H→M | Set baud rate |
| 0xFFFF | H→M | Query firmware version |
| 0x0100 | M→H | Combined report (product ID string) |
| 0x0A04 | M→H | **Target location** (x/y/z) |
| 0x0A08 | M→H | Point cloud |
| 0x0A0A | M→H | **Presence state** |
| 0x0A0B–0x0A18 | M→H | Config readbacks (zones, sensitivity, mode, etc.) |

## Payloads

### Presence state (0x0A0A), 16 bytes
4 zones × uint32 LE; nonzero = zone occupied.

### Target location / point cloud (0x0A04 / 0x0A08)
```
u32 LE   target count N
N × 20 bytes:
  f32 x, f32 y, f32 z   (metres)
  i32 doppler           (radial velocity index, sign = toward/away)
  i32 target id
```

## Commands

Command frame: same layout, `len` = payload size, checksums identical.
The module ACKs each command with a zero-length reply of the same type,
then sends the config readback. Example — firmware version query
(type 0xFFFF, len 0): `01 00 01 00 00 FF FF <cksum>`.

Firmware on our unit: `Andar ADT6101P human detection 3d V3.18.0`
(printed at boot, once, after `[Boot Area] Flash read done.`).
