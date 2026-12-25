#include "fixture.h"
#include "protocol.h"
#include <Arduino.h>
#include <NimBLEDevice.h>
#include <atomic>

using namespace cd;
#ifdef CORTEDECK_FIXTURE
constexpr bool isSynthetic = false;
fixture::Optics optics;
bool eegPresent = false, outputsReady = false;
portMUX_TYPE edgeLock = portMUX_INITIALIZER_UNLOCKED;
volatile uint32_t edges = 0;
volatile int64_t edgeUs = 0;
void IRAM_ATTR onReady() {
  portENTER_CRITICAL_ISR(&edgeLock);
  edges++;
  edgeUs = esp_timer_get_time();
  portEXIT_CRITICAL_ISR(&edgeLock);
}
#else
constexpr bool isSynthetic = true;
#endif

NimBLEServer *server;
NimBLECharacteristic *dataOut, *statusOut;
QueueHandle_t packets, commands;
std::atomic<bool> linked{false};
std::atomic<uint32_t> generation{0}, cueEnd{0}, drive{0};
std::atomic<uint16_t> peer{0};
struct Request {
  Command cmd;
  uint32_t generation;
  bool wellFormed;
};
struct Delivery {
  Packet packet;
  uint32_t generation;
};
uint32_t activeGen = 0, startMs = 0, armedAt = 0, lastCue = 0, lastEEG = 0,
         lastOpt = 0;
bool streaming = false, armed = false, hasCue = false, eegGood = false,
     optGood = false;
uint16_t eegSeq = 0, optSeq = 0;
uint32_t cueTimes[3]{};
size_t cueCount = 0;
// 250 EEG blocks and 100 optical frames cover nominally ten seconds.
Packet recent[350];
size_t recentNext = 0, recentCount = 0;
uint8_t previousId = 0;
bool hasId = false;
uint64_t nextEEG = 0, nextOpt = 0, previousEEG = 0, optStart = 0;
bool opticalMasked = false;
uint32_t previousEdge = 0;
size_t samples = 0;
Packet block;

class Connections : public NimBLEServerCallbacks {
  void onConnect(NimBLEServer *, ble_gap_conn_desc *desc) override {
    peer = desc->conn_handle;
    linked = true;
  }
  void onDisconnect(NimBLEServer *) override {
    linked = false;
    drive = 0;
    generation++;
    NimBLEDevice::startAdvertising();
  }
};
class Writes : public NimBLECharacteristicCallbacks {
  void onWrite(NimBLECharacteristic *c) override {
    const std::string bytes = c->getValue();
    Request r{};
    r.generation = generation;
    if (bytes.size() == 8) {
      const auto *b = reinterpret_cast<const uint8_t *>(bytes.data());
      r.cmd = {b[0], b[1], b[2], b[3], get16(b + 4), get16(b + 6)};
      r.wellFormed = true;
    }
    if (r.cmd.op == Stop || r.cmd.op == Cancel)
      drive = 0;
    xQueueSend(commands, &r, 0); // A full mailbox yields a host ACK timeout.
  }
};
void status(uint8_t id, uint8_t op, Result result) {
  uint8_t b[] = {0x13,
                 id,
                 op,
                 uint8_t(result),
                 uint8_t(isSynthetic),
                 uint8_t(streaming),
                 uint8_t(armed)};
  statusOut->setValue(b, sizeof b);
  statusOut->notify();
}
void stopStream() {
  streaming = false;
  drive = 0;
  samples = 0;
  armed = false;
  eegGood = optGood = false;
#ifdef CORTEDECK_FIXTURE
  optics.abort();
#endif
}
void handle(const Request &r) {
  const Command &c = r.cmd;
  if (!linked || r.generation != generation)
    return;
  Result result = Accepted;
  if (!r.wellFormed)
    result = Malformed;
  else if (c.op == Stop)
    stopStream();
  else if (c.op == Cancel)
    drive = 0;
  else if (c.op == Start) {
    if (streaming)
      result = Busy;
    else if (server->getPeerMTU(peer) < 131)
      result = NeedMtu;
    else {
      startMs = millis();
      activeGen = generation;
      nextEEG = nextOpt = esp_timer_get_time();
      samples = eegSeq = optSeq = 0;
      previousEEG = 0;
      hasId = false;
      eegGood = optGood = false;
      recentNext = recentCount = 0;
      xQueueReset(packets);
#ifdef CORTEDECK_FIXTURE
      portENTER_CRITICAL(&edgeLock);
      previousEdge = edges;
      portEXIT_CRITICAL(&edgeLock);
#endif
      streaming = true;
    }
  } else if (c.op != Cue || !c.mask || c.mask > 7 || !c.level || c.level > 25 ||
             !c.duration || c.duration > 300)
    result = Malformed;
  else if (!streaming)
    result = Inactive;
  else if (hasId && c.id == previousId)
    result = Stale;
  else if (uint16_t(eegSeq - 1 - c.eegSeq) > 7 || !eegGood || !optGood ||
           millis() - lastEEG > 300 || millis() - lastOpt > 400)
    result = Stale;
  else if (hasCue && millis() - lastCue < 8000)
    result = Limited;
  else if (cueCount >= 3 && millis() - cueTimes[cueCount % 3] < 60000)
    result = Limited;
  else if (!isSynthetic && (!armed || millis() - armedAt >= 60000))
    result = Disarmed;
  else {
    previousId = c.id;
    hasId = hasCue = true;
    lastCue = millis();
    cueTimes[cueCount++ % 3] = lastCue;
    cueEnd = lastCue + c.duration;
    drive = (uint32_t(c.mask) << 8) | c.level;
  }
  status(c.id, c.op, result);
}
void sendPacket(const Packet &p) {
  recent[recentNext] = p;
  recentNext = (recentNext + 1) % 350;
  if (recentCount < 350)
    recentCount++;
  Delivery d{p, activeGen};
  xQueueSend(packets, &d,
             0); // Sequence counters expose congestion to the companion.
}
void transmitter(void *) {
  Delivery d;
  for (;;)
    if (xQueueReceive(packets, &d, portMAX_DELAY) && linked &&
        generation == d.generation) {
      dataOut->setValue(d.packet.data, d.packet.size);
      dataOut->notify();
    }
}
void actuator(void *) {
  for (;;) {
    uint32_t request = drive.load();
    if (!linked || int32_t(millis() - cueEnd.load()) >= 0) {
      drive = 0;
      request = 0;
    }
#ifdef CORTEDECK_FIXTURE
    fixture::outputs(request >> 8, request & 255);
    if (outputsReady && (request & 0x400))
      fixture::renderTone(request & 255);
#endif
    vTaskDelay(pdMS_TO_TICKS(2));
  }
}
uint8_t flags(bool good) {
  return (good ? valid : 0) | (isSynthetic ? synthetic : 0) |
         (drive ? contaminated : 0);
}
void eegSample(uint64_t us, const int32_t *values, bool good) {
  if (previousEEG && (us - previousEEG > 6000 || us - previousEEG < 2000)) {
    samples = 0;
    eegSeq++;
    eegGood = false;
  }
  previousEEG = us;
  if (!samples)
    header(block, eegType, flags(true), eegSeq, uint32_t(us / 1000) - startMs);
  for (int i = 0; i < 4; i++)
    if (abs(values[i]) >= 8388500)
      good = false;
  if (!good)
    block.data[1] &= ~valid;
  if (drive)
    block.data[1] |= contaminated;
  for (int i = 0; i < 4; i++)
    append24(block.data + 8 + samples * 12 + i * 3, values[i]);
  if (++samples == blockSamples) {
    block.size = 128;
    eegGood = (block.data[1] & (valid | contaminated)) == valid;
    lastEEG = millis();
    sendPacket(block);
    eegSeq++;
    samples = 0;
  }
}
void opticalFrame(uint64_t us, const int16_t *raw, bool good) {
  Packet p;
  header(p, opticalType, flags(good), optSeq++, uint32_t(us / 1000) - startMs);
  for (int i = 0; i < 12; i++)
    put16(p.data + 8 + i * 2, raw[i]);
  p.size = 32;
  optGood = good && !drive;
  lastOpt = millis();
  sendPacket(p);
}
void acquire(uint64_t now) {
  int32_t values[4]{};
#ifdef CORTEDECK_FIXTURE
  uint32_t count;
  int64_t edge;
  portENTER_CRITICAL(&edgeLock);
  count = edges;
  edge = edgeUs;
  portEXIT_CRITICAL(&edgeLock);
  if (eegPresent && count != previousEdge) {
    bool good = fixture::readEEG(values) && count - previousEdge == 1;
    previousEdge = count;
    eegSample(edge, values, good);
  }
  if (now >= nextOpt && !optics.busy()) {
    optStart = now;
    nextOpt = now + 100000;
    opticalMasked = false;
    optics.start(now);
  }
  if (drive)
    opticalMasked = true;
  if (optics.tick(now))
    opticalFrame(optStart, optics.raw, optics.valid() && !opticalMasked);
#else
  if (now >= nextEEG) {
    if (now - nextEEG >= 4000)
      nextEEG = now;
    float t = (uint32_t(nextEEG / 1000) - startMs) / 1000.0f;
    float cycle = fmodf(t, 40);
    bool shift = cycle >= 12 && cycle < 30,
         artifact = cycle >= 30 && cycle < 34;
    for (int i = 0; i < 4; i++) {
      float uv = (shift ? 20 : 5) * sinf(2 * PI * 6 * t + i * .2f) +
                 8 * sinf(2 * PI * 10 * t + i) +
                 (shift ? 5 : 13) * sinf(2 * PI * 20 * t + i * .35f);
      values[i] = lroundf(uv * countsPerUv);
    }
    eegSample(nextEEG, values, !artifact);
    nextEEG += 4000;
  }
  if (now >= nextOpt) {
    float t = (uint32_t(now / 1000) - startMs) / 1000.0f, cycle = fmodf(t, 40);
    int16_t raw[12] = {9000, 9000, 9000, 9000};
    for (int i = 0; i < 8; i++) {
      float perturb = (cycle > 14 && cycle < 32 && i % 2) ? 0.12f : 0;
      raw[i + 4] = 9000 + lroundf((i % 2 ? 3800 : 6800) *
                                  (1 - perturb + .005f * sinf(t + i)));
    }
    opticalFrame(now, raw, cycle < 30 || cycle >= 34);
    nextOpt = now + 100000;
  }
#endif
}
void setup() {
  Serial.begin(115200);
#ifdef CORTEDECK_FIXTURE
  for (int pin : fixture::phasePins) {
    pinMode(pin, OUTPUT);
    digitalWrite(pin, LOW);
  }
  Wire.begin(21, 22, 400000);
  Wire.setTimeOut(3);
  eegPresent = fixture::beginEEG();
  attachInterrupt(digitalPinToInterrupt(fixture::ready), onReady, FALLING);
  outputsReady = fixture::beginOutputs();
#endif
  packets = xQueueCreate(12, sizeof(Delivery));
  commands = xQueueCreate(8, sizeof(Request));
  if (!packets || !commands)
    abort();
  NimBLEDevice::init(isSynthetic ? "CorteDeck Demo" : "CorteDeck Fixture");
  NimBLEDevice::setMTU(185);
  server = NimBLEDevice::createServer();
  server->setCallbacks(new Connections());
  auto *service = server->createService(serviceId);
  dataOut = service->createCharacteristic(dataId, NIMBLE_PROPERTY::NOTIFY);
  statusOut = service->createCharacteristic(
      statusId, NIMBLE_PROPERTY::NOTIFY | NIMBLE_PROPERTY::READ);
  auto *control =
      service->createCharacteristic(writeId, NIMBLE_PROPERTY::WRITE);
  control->setCallbacks(new Writes());
  service->start();
  auto *adv = NimBLEDevice::getAdvertising();
  adv->addServiceUUID(serviceId);
  adv->setScanResponse(true);
  xTaskCreate(transmitter, "BLE TX", 4096, nullptr, 2, nullptr);
  xTaskCreate(actuator, "cue timeout", 3072, nullptr, 3, nullptr);
  adv->start();
}
void loop() {
  static uint32_t observedGen = 0;
  if (observedGen != generation) {
    stopStream();
    observedGen = generation;
  }
  Request r;
  if (xQueueReceive(commands, &r, 0))
    handle(r);
  const int key = Serial.available() ? Serial.read() : -1;
  // Offline inspection. Each line is one v1 packet, encoded as hexadecimal.
  if (key == 'D' && !streaming) {
    for (size_t n = 0; n < recentCount; n++) {
      const Packet &p = recent[(recentNext + 350 - recentCount + n) % 350];
      for (size_t j = 0; j < p.size; j++)
        Serial.printf("%02x", p.data[j]);
      Serial.println();
    }
  }
#ifdef CORTEDECK_FIXTURE
  if (key == 'A' && streaming && outputsReady) {
    armed = true;
    armedAt = millis();
    Serial.println("Tabletop outputs armed for 60 s");
  }
  if (armed && millis() - armedAt >= 60000) {
    armed = false;
    drive = 0;
  }
#endif
  if (streaming && linked)
    acquire(esp_timer_get_time());
  delay(1);
}
