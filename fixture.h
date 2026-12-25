#pragma once
#include "protocol.h"
#ifdef CORTEDECK_FIXTURE
#include <SPI.h>
#include <Wire.h>
#include <driver/i2s.h>

// Non-body electrical fixture, classic ESP32 only. These are proposed
// test-fixture pins.
namespace fixture {
constexpr int cs = 27, ready = 34, phasePins[] = {13, 14, 25, 26},
              motorPins[] = {16, 17};
constexpr uint8_t adc = 0x48;
constexpr uint8_t detector[] = {0, 1, 2, 3, 0, 1, 0, 1, 2, 3, 2, 3};
constexpr int8_t phase[] = {-1, -1, -1, -1, 0, 0, 1, 1, 2, 2, 3, 3};
inline void phaseOff() {
  for (int pin : phasePins)
    digitalWrite(pin, LOW);
}
inline void selectPhase(int p) {
  phaseOff();
  if (p >= 0)
    digitalWrite(phasePins[p], HIGH);
}
inline void adsCommand(uint8_t command) {
  digitalWrite(cs, LOW);
  SPI.transfer(command);
  delayMicroseconds(4);
  digitalWrite(cs, HIGH);
}
inline uint8_t reg(uint8_t addr, bool write = false, uint8_t value = 0) {
  digitalWrite(cs, LOW);
  SPI.transfer((write ? 0x40 : 0x20) | addr);
  delayMicroseconds(4);
  SPI.transfer(0);
  delayMicroseconds(4);
  uint8_t result = SPI.transfer(value);
  digitalWrite(cs, HIGH);
  delayMicroseconds(4);
  return result;
}
inline bool beginEEG() {
  pinMode(cs, OUTPUT);
  digitalWrite(cs, HIGH);
  pinMode(ready, INPUT);
  SPI.begin(18, 19, 23, cs);
  SPI.beginTransaction(SPISettings(1000000, MSBFIRST, SPI_MODE1));
  adsCommand(0x06);
  delay(10);
  adsCommand(0x11);
  if ((reg(0) & 0x1f) != 0x1c)
    return false; // ADS1299-4 family and channel count; ignore revision bits.
  reg(1, true, 0x96);
  reg(3, true, 0xe0); // 250 SPS, internal reference, bias drive off
  for (int n = 0; n < 4; n++)
    reg(5 + n, true, 0x60); // Gain 24, normal differential inputs
  if (reg(1) != 0x96 || (reg(3) & 0xec) != 0xe0)
    return false;
  for (int n = 0; n < 4; n++)
    if (reg(5 + n) != 0x60)
      return false;
  delay(160);
  adsCommand(0x08);
  adsCommand(0x10);
  return true;
}
inline bool readEEG(int32_t *out) {
  digitalWrite(cs, LOW);
  uint8_t status = SPI.transfer(0);
  SPI.transfer(0);
  SPI.transfer(0);
  for (int i = 0; i < 4; i++) {
    uint32_t v = SPI.transfer(0);
    v = (v << 8) | SPI.transfer(0);
    v = (v << 8) | SPI.transfer(0);
    out[i] = (v & 0x800000) ? int32_t(v) - 0x1000000 : int32_t(v);
  }
  digitalWrite(cs, HIGH);
  return (status >> 4) == 0xc;
}
inline bool writeADC(uint16_t config) {
  Wire.beginTransmission(adc);
  Wire.write(1);
  Wire.write(uint8_t(config >> 8));
  Wire.write(uint8_t(config));
  return Wire.endTransmission() == 0;
}
inline bool readADC(uint8_t addr, uint16_t &v) {
  Wire.beginTransmission(adc);
  Wire.write(addr);
  if (Wire.endTransmission(false) != 0 ||
      Wire.requestFrom(adc, uint8_t(2)) != 2)
    return false;
  v = uint16_t(Wire.read()) << 8;
  v |= Wire.read();
  return true;
}
// One cooperative conversion at a time. Each single shot starts after phase
// settling.
class Optics {
  int slot = -1, stage = 0;
  uint64_t due = 0, timeout = 0;
  bool good = true;

public:
  int16_t raw[12]{};
  void abort() {
    phaseOff();
    slot = -1;
  }
  void start(uint64_t now) {
    slot = 0;
    stage = 0;
    good = true;
    selectPhase(-1);
    due = now + 500;
  }
  bool busy() const { return slot >= 0; }
  bool valid() const { return good; }
  bool tick(uint64_t now) {
    if (!busy() || now < due)
      return false;
    if (stage == 0) {
      const uint16_t config =
          0x8000 | ((4 + detector[slot]) << 12) | 0x0200 | 0x0100 | 0xe0 | 3;
      if (!writeADC(config)) {
        good = false;
        abort();
        return true;
      }
      stage = 1;
      due = now + 1200;
      timeout = now + 7000;
      return false;
    }
    uint16_t flags = 0, value = 0;
    if (!readADC(1, flags) || now > timeout) {
      good = false;
      abort();
      return true;
    }
    if (!(flags & 0x8000)) {
      due = now + 200;
      return false;
    }
    if (!readADC(0, value)) {
      good = false;
      abort();
      return true;
    }
    raw[slot] = int16_t(value);
    if (raw[slot] <= 8 || raw[slot] >= 26360)
      good = false; // fixture input 0..3.3 V, 125 uV/count
    if (++slot == 12) {
      abort();
      return true;
    }
    selectPhase(phase[slot]);
    due = now + 500;
    stage = 0;
    return false;
  }
};
inline bool beginOutputs() {
  for (int i = 0; i < 2; i++) {
    ledcSetup(i, 1200, 8);
    ledcAttachPin(motorPins[i], i);
    ledcWrite(i, 0);
  }
  i2s_config_t cfg{};
  cfg.mode = i2s_mode_t(I2S_MODE_MASTER | I2S_MODE_TX);
  cfg.sample_rate = 16000;
  cfg.bits_per_sample = I2S_BITS_PER_SAMPLE_16BIT;
  cfg.channel_format = I2S_CHANNEL_FMT_RIGHT_LEFT;
  cfg.communication_format = I2S_COMM_FORMAT_STAND_I2S;
  cfg.dma_buf_count = 4;
  cfg.dma_buf_len = 64;
  cfg.tx_desc_auto_clear = true;
  i2s_pin_config_t pins{};
  pins.mck_io_num = I2S_PIN_NO_CHANGE;
  pins.bck_io_num = 32;
  pins.ws_io_num = 33;
  pins.data_out_num = 4;
  pins.data_in_num = I2S_PIN_NO_CHANGE;
  return i2s_driver_install(I2S_NUM_0, &cfg, 0, nullptr) == ESP_OK &&
         i2s_set_pin(I2S_NUM_0, &pins) == ESP_OK;
}
inline void outputs(uint8_t mask, uint8_t level) {
  for (int i = 0; i < 2; i++)
    ledcWrite(i, (mask & (1 << i)) ? level : 0);
}
inline void renderTone(uint8_t level) {
  // Integer number of cycles per DMA block, stereo, 250 Hz bench test tone.
  int16_t samples[128];
  for (int i = 0; i < 64; i++)
    samples[2 * i] = samples[2 * i + 1] =
        int16_t(level * 16 * sinf(2 * PI * i / 64));
  size_t written = 0;
  i2s_write(I2S_NUM_0, samples, sizeof(samples), &written, 0);
}
} // namespace fixture
#endif
