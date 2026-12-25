#pragma once
#include <Arduino.h>

namespace cd {
constexpr char serviceId[] = "174ac100-7fb1-49d1-9524-78aff0046701";
constexpr char dataId[] = "174ac101-7fb1-49d1-9524-78aff0046701";
constexpr char writeId[] = "174ac102-7fb1-49d1-9524-78aff0046701";
constexpr char statusId[] = "174ac103-7fb1-49d1-9524-78aff0046701";
constexpr uint8_t eegType = 0x11, opticalType = 0x12;
constexpr uint8_t valid = 1, synthetic = 2, contaminated = 4;
constexpr size_t blockSamples = 10;
constexpr float countsPerUv = 8388607.0f * 24 / 4500000.0f;
enum Operation : uint8_t { Start = 1, Stop, Cue, Cancel };
enum Result : uint8_t {
  Accepted,
  Malformed,
  NeedMtu,
  Inactive,
  Stale,
  Limited,
  Disarmed,
  Busy
};
struct Packet {
  uint8_t data[128]{};
  uint8_t size = 0;
};
struct Command {
  uint8_t op, id, mask, level;
  uint16_t duration, eegSeq;
};
inline void put16(uint8_t *p, uint16_t n) {
  p[0] = n;
  p[1] = n >> 8;
}
inline uint16_t get16(const uint8_t *p) { return p[0] | (uint16_t(p[1]) << 8); }
inline void header(Packet &p, uint8_t type, uint8_t flags, uint16_t seq,
                   uint32_t ms) {
  p.data[0] = type;
  p.data[1] = flags;
  put16(p.data + 2, seq);
  memcpy(p.data + 4, &ms, 4);
}
inline void append24(uint8_t *p, int32_t value) {
  const uint32_t bits = static_cast<uint32_t>(value);
  p[0] = bits;
  p[1] = bits >> 8;
  p[2] = bits >> 16;
}
} // namespace cd
