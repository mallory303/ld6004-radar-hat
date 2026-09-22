# LD6004 Radar HAT (ESP32-C3 SuperMini)

Turns an **HLK-LD6004** 60 GHz mmWave radar (ADT6101P, 2T2R MIMO) into a
Home Assistant sensor using an ESP32-C3 SuperMini as the host MCU.

Two firmware variants, same wiring:

| Variant | Transport | Use case |
|---------|-----------|----------|
| `esphome/` | WiFi (ESPHome native API) | **Full 3D tracking** — per-target x/y/z/doppler/ID, complete config UI (44 entities). Primary setup. |
| `firmware-bthome/` | BLE (BTHome v2 broadcast) | Low-power presence beacon — motion/occupancy/count/nearest-distance, picked up by HA via Bluetooth or a BT proxy. No WiFi credentials needed. |

## Hardware

- ESP32-C3 SuperMini (~$3)
- HLK-LD6004 radar module
- LM1117T-3.3 (or any 3.3 V ≥1 A regulator) — the radar draws 135–600 mA
  and **cannot** be powered from the SuperMini's onboard LDO

### Wiring

```
C3 GPIO4 (UART RX) ← LD6004 pin 4 (TX0)
C3 GPIO5 (UART TX) → LD6004 pin 3 (RX0)
C3 GND             — LD6004 pin 6 (GND)  [common ground with regulator]

LM1117T IN  ← C3 5V pin
LM1117T GND — C3 GND + LD6004 GND
LM1117T OUT → LD6004 pin 1 (3.3V)
```

LD6004 header (10-pin, 2.54 mm, top view): 1=3.3V, 2=TX2/GPIO, 3=RX0,
4=TX0, 5=RST, 6=GND, 7=3.3V, 8=SWCLK, 9=SWDIO, 10=GND.
Pins 1/7 are the same net; pins 6/10 are the same net.

## ESPHome variant (recommended)

External component: [`javierconfoie/esphome-ld6004`](https://github.com/javierconfoie/esphome-ld6004).

```bash
pip install esphome
cd esphome
cp ../secrets.yaml.example secrets.yaml   # fill in your WiFi credentials
esphome run radar-ld6004.yaml --device /dev/ttyACM0
```

First flash needs download mode (hold BOOT, tap RST, release BOOT);
after that OTA works.

Gives you in Home Assistant:

- **Tracking**: Target 0/1/2 — x, y, z (m), doppler, ID + target count
- **Presence**: overall + 4 zones
- **Config UI**: output interval (1 = max ~10 Hz), sensitivity, trigger
  speed, install method (top/side — defines the axis meanings!),
  operating mode (incl. ~2.5 mA low-power), Z-range clipping,
  delay/sleep/dwell times, detection/interference/dwell zone services

Radar max output rate is ~10 Hz (`output_interval` = 1; higher divides down).

## BTHome variant

```bash
pip install platformio
cd firmware-bthome
pio run -t upload --upload-port /dev/ttyACM0
```

Broadcasts BTHome v2 advertisements (`LD6004-BT`): motion (0x21),
occupancy (0x23), target count (0x3D), nearest-target distance (0x41,
0.1 m units). One-way only — HA cannot send config back over BTHome,
which is why the ESPHome variant is the primary build.

## Protocol notes

See `docs/protocol.md` — LD6004 TinyFrame serial format (frame layout,
confirmed `~XOR` checksums, frame-type table, payload structures).

## Power & thermal notes

- Radar at ~60 °C case temperature is normal (rated to 85 °C)
- Brownouts / WiFi drops = radar on the MCU's 3.3 V rail. Use the
  separate regulator. Always.
