// LD6004 -> BTHome BLE broadcaster hat (ESP32-C3 SuperMini)
//
// Parses the LD6004 TinyFrame stream on UART and broadcasts BTHome v2
// advertisements (unencrypted, regular interval) picked up by Home
// Assistant's BTHome integration via host BT or an ESPHome BT proxy.
//
// Wiring (C3 SuperMini -> LD6004 10-pin header):
//   GPIO4 (UART RX) <- LD6004 Pin 4 (TX0)
//   GPIO5 (UART TX) -> LD6004 Pin 3 (RX0)   [optional, config cmds]
//   GND             -  LD6004 Pin 6 (GND)
//   LD6004 3.3V (Pin 1) from a SEPARATE >=1A supply - the C3's LDO
//   cannot source the radar's 135-600mA.

#include <Arduino.h>
#include <NimBLEDevice.h>
#include <math.h>

// ---------------- config ----------------
#define RADAR_RX_PIN   4
#define RADAR_TX_PIN   5
#define RADAR_BAUD     115200
#define DEVICE_NAME    "LD6004-BT"
#define ADV_UPDATE_MS  1000      // rebuild advert payload this often
#define STALE_MS       5000      // no frames for this long -> clear state

// ---------------- TinyFrame ----------------
#define TF_SOF 0x01
#define TF_MAX_DATA 512
#define TYPE_TARGET_LOCATION 0x0A04
#define TYPE_POINT_CLOUD     0x0A08
#define TYPE_PRESENCE_STATE  0x0A0A

static uint8_t tf_checksum(const uint8_t *data, uint16_t len) {
  uint8_t r = 0;
  for (uint16_t i = 0; i < len; i++) r ^= data[i];
  return ~r;
}

enum ParseState { WAIT_SOF, READ_HDR, READ_DATA, READ_DATA_CKSUM };
static ParseState pstate = WAIT_SOF;
static uint8_t  hdr[8];
static uint8_t  hidx = 0;
static uint8_t  dbuf[TF_MAX_DATA];
static uint16_t didx = 0, dlen = 0;
static uint16_t ftype = 0;

// ---------------- sensor state ----------------
static bool     occupancy = false;
static bool     motion = false;
static uint16_t target_count = 0;
static float    nearest_m = 0.0f;   // nearest target range, metres
static uint32_t last_frame_ms = 0;

static float read_f32_le(const uint8_t *p) {
  float f; memcpy(&f, p, 4); return f;
}
static uint32_t read_u32_le(const uint8_t *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
static int32_t read_i32_le(const uint8_t *p) { return (int32_t)read_u32_le(p); }

static uint32_t frames_ok = 0, cksum_err = 0, rx_bytes = 0;

static void process_frame(uint16_t type, const uint8_t *data, uint16_t len) {
  last_frame_ms = millis();
  frames_ok++;
  switch (type) {
    case TYPE_PRESENCE_STATE:
      if (len >= 16) {
        bool any = false;
        for (int i = 0; i < 4; i++) if (read_u32_le(&data[i * 4]) != 0) any = true;
        occupancy = any;
      }
      break;
    case TYPE_TARGET_LOCATION:
    case TYPE_POINT_CLOUD:
      if (len >= 4) {
        int count = (int)read_u32_le(data);
        if (count < 0) count = 0;
        if (count > 8) count = 8;
        if (len < (uint16_t)(4 + count * 20)) break;
        target_count = count;
        bool any_moving = false;
        float best = 1e9f;
        for (int i = 0; i < count; i++) {
          const uint8_t *rec = &data[4 + i * 20];
          float x = read_f32_le(&rec[0]);
          float y = read_f32_le(&rec[4]);
          float z = read_f32_le(&rec[8]);
          int32_t dop = read_i32_le(&rec[12]);
          if (dop != 0) any_moving = true;
          float d = sqrtf(x * x + y * y + z * z);
          if (d < best) best = d;
        }
        motion = any_moving;
        nearest_m = (count > 0 && best < 1e8f) ? best : 0.0f;
      }
      break;
    default:
      break;
  }
}

static void parse_byte(uint8_t b) {
  switch (pstate) {
    case WAIT_SOF:
      if (b == TF_SOF) { hdr[0] = b; hidx = 1; pstate = READ_HDR; }
      break;
    case READ_HDR:
      hdr[hidx++] = b;
      if (hidx == 8) {
        if (hdr[7] != tf_checksum(hdr, 7)) { cksum_err++; pstate = WAIT_SOF; break; }
        dlen = ((uint16_t)hdr[3] << 8) | hdr[4];
        ftype = ((uint16_t)hdr[5] << 8) | hdr[6];
        if (dlen == 0) { process_frame(ftype, dbuf, 0); pstate = WAIT_SOF; }
        else if (dlen > TF_MAX_DATA) { pstate = WAIT_SOF; }
        else { didx = 0; pstate = READ_DATA; }
      }
      break;
    case READ_DATA:
      dbuf[didx++] = b;
      if (didx == dlen) pstate = READ_DATA_CKSUM;
      break;
    case READ_DATA_CKSUM:
      if (b == tf_checksum(dbuf, dlen)) process_frame(ftype, dbuf, dlen);
      pstate = WAIT_SOF;
      break;
  }
}

// ---------------- BTHome advert ----------------
// Objects (ascending id order):
//   0x21 motion     uint8  (0=clear, 1=detected)
//   0x23 occupancy  uint8  (0=clear, 1=detected)
//   0x3D count      uint16 (target count)
//   0x41 distance   uint16 factor 0.1 m (nearest target)
static NimBLEAdvertising *pAdv = nullptr;

static void update_advert() {
  uint16_t dist10 = 0;
  if (nearest_m > 0.0f) {
    float d10 = nearest_m * 10.0f;
    dist10 = d10 > 65535.0f ? 65535 : (uint16_t)(d10 + 0.5f);
  }

  // BTHome service data: AD-len, 0x16, UUID D2FC (LE), devinfo 0x40, objects
  uint8_t svc[16];
  uint8_t n = 0;
  svc[n++] = 0;              // length placeholder
  svc[n++] = 0x16;           // Service Data - 16-bit UUID
  svc[n++] = 0xD2; svc[n++] = 0xFC;
  svc[n++] = 0x40;           // BTHome v2, unencrypted, regular interval
  svc[n++] = 0x21; svc[n++] = motion ? 1 : 0;
  svc[n++] = 0x23; svc[n++] = occupancy ? 1 : 0;
  svc[n++] = 0x3D; svc[n++] = target_count & 0xFF; svc[n++] = target_count >> 8;
  svc[n++] = 0x41; svc[n++] = dist10 & 0xFF; svc[n++] = dist10 >> 8;
  svc[0] = n - 1;            // AD element length (excludes length byte)

  NimBLEAdvertisementData advData;
  advData.setFlags(0x06);
  advData.setName(DEVICE_NAME);
  advData.addData(svc, n);

  pAdv->stop();
  pAdv->setAdvertisementData(advData);
  pAdv->start();
}

void setup() {
  Serial.begin(115200);
  delay(500);
  Serial.println("[ld6004-bthome] boot");

  Serial1.begin(RADAR_BAUD, SERIAL_8N1, RADAR_RX_PIN, RADAR_TX_PIN);

  NimBLEDevice::init(DEVICE_NAME);
  NimBLEDevice::setPower(ESP_PWR_LVL_P9);  // +9dBm — hat is mains powered
  pAdv = NimBLEDevice::getAdvertising();
  pAdv->setMinInterval(160);   // 100 ms
  pAdv->setMaxInterval(320);   // 200 ms
  update_advert();
  Serial.println("[ld6004-bthome] advertising");
}

static uint32_t last_adv_ms = 0;

void loop() {
  while (Serial1.available()) {
    rx_bytes++;
    parse_byte((uint8_t)Serial1.read());
  }

  uint32_t now = millis();
  if (last_frame_ms != 0 && (now - last_frame_ms) > STALE_MS) {
    occupancy = false; motion = false; target_count = 0; nearest_m = 0.0f;
  }

  if (now - last_adv_ms >= ADV_UPDATE_MS) {
    last_adv_ms = now;
    update_advert();
    Serial.printf("[diag] rx=%lu ok=%lu cksum_err=%lu occ=%d mot=%d n=%u d=%.2f\n",
                  (unsigned long)rx_bytes, (unsigned long)frames_ok,
                  (unsigned long)cksum_err, occupancy, motion,
                  target_count, nearest_m);
  }
}
