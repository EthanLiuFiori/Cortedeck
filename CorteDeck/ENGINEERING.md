# Engineering record

## Design inputs

| Project record | Implementation decision |
| --- | --- |
| [Specifications Writeup, §§2–5 and 9](https://docs.google.com/document/d/1h5K3-n-imTkFKPlH2J_nFg-rpZLjaZ9r_OlG0wbjF08/edit?usp=drivesdk) | Four EEG channels at a nominal 250 samples/s, bilateral 740/850 nm sensing, optical dark phases, baseline-relative features, confidence gating, cue timing, preferences and event masking. The user's request places inference in the browser for this version. |
| [Breadboard Build Log, steps 1–5](https://docs.google.com/document/d/1fd1f_S8-To7-8N-lrNIIekWr5_QvDFSi82rhEFvYcG0/edit?usp=drivesdk) | The HiLetgo ESP-WROOM-32 is the first hardware target. The last entry records the ADS1115 as dry-fitted and the second breadboard's supply rails as connected. Use the board-only synthetic profile for this assembly stage. |
| [Breadboard vs Final PCB BOM, Compatibility Review and Prototype Master List](https://docs.google.com/spreadsheets/d/1yXhRHcbx3zmPA-4MaR3tFpepRsL34MFecEeRGCbTuSw/edit?usp=drivesdk) | The ADS1115 breakout and classic ESP32 are breadboard substitutions. The ADS1299 requires a separate carrier. A hardware fixture pin map is explicitly confined to the classic WROOM. |
| [Rev-A Prototype BOM](https://docs.google.com/spreadsheets/d/1fdCfLaNwte0Ci-d2FzWPfBRXIJkMrgW7WAEbrmShgFk/edit?usp=drivesdk) | The final architecture names the ESP32-S3-WROOM-1-N8, ADS1299-4, ADS1115, MAX98357A and two independent vibration motors. The S3 profile exercises transport and synthetic data until a PCB netlist is available. |
| [Parts notes](https://docs.google.com/document/d/1sgnNhsDe9F-9XAND3DS2EOAo8RXxvK3WpBnj5rxQJjc/edit?usp=drivesdk) | Earlier alternative AFEs and optoelectronics were considered. The more recent technical specification governs the implemented channel counts and converter interfaces. |
| [Conrad 10 Questions](https://docs.google.com/document/d/1qMXlhgCP5ruuIUJPTj1-9bnmx5mG6YG13jk5_UNQARE/edit?usp=drivesdk) | The earlier concept describes adaptive sensory feedback and a companion app. The newer Rev-A inventory identifies auditory and tactile outputs. The console's visual indicators show command status. |

The repository's default branch contained an empty `index.c++` at the inspected revision. This release supplies a new implementation. The earlier reported algorithm, trained parameters and companion source were unavailable for comparison. [Inspected CorteDeck repository revision](https://github.com/EthanLiuFiori/Cortedeck/tree/0e258298d14f819cadec4b38ceb7f555eaf2e1f5)

## Non-body electrical fixture

These GPIOs are **assignments for this software's WROOM test fixture**. The project documents do not establish that an existing board has these connections. Use the board-only demo on an unverified assembly. The physical profile assumes an independently reviewed bench carrier with valid logic levels, power sequencing, current limiting and driver circuitry. Connect only electrical test sources and dummy loads for this demonstration.

| Interface | WROOM fixture assumptions |
| --- | --- |
| ADS1299-4 | SPI mode 1, 1 MHz. SCK 18, MISO 19, MOSI 23, CS 27, DRDY 34. Carrier supplies the operating clock and holds START low for command-mode start. Firmware issues RESET, SDATAC, verifies family/channel count, configures and reads back 250 SPS, gain 24 and internal reference, then starts RDATAC. Data comes from four normal differential inputs. A falling DRDY edge supplies the acquisition timestamp. |
| ADS1115 | SDA 21, SCL 22, address 0x48, nominal 400 kHz I²C. Single shots use the ±4.096 V PGA range at 860 SPS. This fixture operates within the 3.3 V rail and assumes illumination raises the detector code. AIN0/1 are left short/long and AIN2/3 are right short/long. An inverting test front end must establish its polarity before optical features are meaningful. |
| Phase markers | GPIO 13, 14, 25 and 26 mark L740, L850, R740 and R850 for the electrical emulator. All are low during the four dark reads. One marker is active for each pair of short/long detector reads. A 500 µs settling interval is a fixture assumption. Single-shot completion is polled. A stalled conversion expires, clears all markers and invalidates the frame. |
| Haptic test loads | GPIO 16/17 supply logic-level PWM commands for separate left/right drivers. Use a logic analyzer or driver with a suitable tabletop load. The digital duty command is 0–25 out of 255. |
| Audio test load | GPIO 32/33/4 carry BCLK, word select and data. The stream is 16 kHz, signed 16-bit stereo, with a finite 250 Hz test tone for a MAX98357A-compatible bench load. A queued DMA tail can extend the measured tone beyond the software cue interval. |
| Local control | The fixture starts disarmed. After starting a bench session, sending uppercase `A` on the 115200-baud serial monitor permits tabletop output requests for 60 seconds. The expiry, stop and disconnect clear drive state. An input fault or missing modality prevents a new valid paired decision. |

A fixture channel can display data as soon as its frames arrive. The policy requires both streams to be valid. Missing ADS1299 identification leaves the EEG stream absent. ADS1115 read failures produce invalid optical frames. The physical profile never substitutes simulated samples. Keep this fixture off-body. The proposed hardware USB lockout, reviewed EEG protection and wearable optical/acoustic limits are outside this implementation. [TI ADS1299-4 datasheet](https://www.ti.com/lit/ds/symlink/ads1299.pdf) · [TI ADS1115](https://www.ti.com/product/ADS1115)

## BLE v1

The ESP32 advertises service `174ac100-7fb1-49d1-9524-78aff0046701`. Characteristics use the same UUID suffix with the first group `174ac101` for telemetry notifications, `174ac102` for command writes with response and `174ac103` for status notifications. The companion subscribes to both notification characteristics before START. Firmware requests an ATT MTU of 185 and requires a negotiated MTU of at least 131. This supports a 128-byte notification plus its ATT header. A small MTU produces an explicit START rejection.

All multi-byte integers are little-endian. Each telemetry frame starts with type (u8), flags (u8), per-stream sequence (u16) and milliseconds since START (u32). Flag bits 0, 1 and 2 mean valid, synthetic and cue-contaminated. A fresh session resets stream sequence numbers. Sequence increments wrap at 65536.

| Message | Payload |
| --- | --- |
| EEG `0x11`, 128 bytes total | Ten time-major sets of four signed 24-bit samples. The timestamp represents the first sample. Nominal interval 4 ms. Sequence discontinuities or irregular acquisition times clear the analysis window. |
| Optics `0x12`, 32 bytes total | Twelve signed 16-bit counts. Four dark detector channels in AIN order, followed by short/long pairs in L740, L850, R740, R850 order. Timestamp represents frame start. Optical slots are sequential and share that frame timestamp. |
| Command, 8 bytes | Opcode (START 1, STOP 2, CUE 3, CANCEL 4), request ID, output mask, level, duration in ms (u16), most recent EEG block sequence (u16). Output bits 0/1/2 mean left, right and audio. |
| Status `0x13`, 7 bytes | Type, request ID, opcode, result, synthetic-profile flag, streaming flag and local arm flag. Result codes 0–7 mean accepted, malformed, inadequate MTU, inactive, stale, rate-limited, disarmed and busy. |

Commands are serialized in the host. It matches the device ACK by opcode and request ID, enforces a timeout and logs accepted and rejected requests separately. The firmware rejects stale EEG references, out-of-bounds masks/levels/durations and excessive repetition. An independent RTOS task expires active cues. A session disconnect terminates the physical drive and optical acquisition state. The next connection takes a new baseline. The current GATT service is a local bench protocol with no application identity or bonded-user authorization. Use synthetic or electrical fixture data.

## Recording and interpretation

- The ESP32 holds the most recent 350 packets in RAM, approximately 10 seconds at the nominal rates. Once streaming stops, serial command `D` prints the retained frames as hexadecimal, one packet per line. Starting a session or rebooting clears the previous recording. A separate transmission queue drops frames if congested. Sequence numbers expose such gaps.
- The browser export retains approximately the latest five minutes of raw packets at nominal rates and the events from the current session. The JSON records how many older frames were omitted. It includes per-frame timestamps, flags, raw counts, task markers, settings changes, controller transitions, command evidence and acknowledgments. Sessions are held in tab memory until exported or replaced.
- The software quality checks cover sample continuity, freshness, EEG range and flatness, ADC clipping, positive dark-corrected intensities and output artifacts. They have no validated sensitivity to eye movement, facial EMG, electrode contact or optical coupling. A user task marker is an annotation. The software does not train a classifier from those labels.
- The technical specification describes candidate HbO/HbR estimation, individual trained profiles and standalone inference. This build uses ΔOD and a reproducible reference policy. A validated optical transfer model, labeled dataset, measured actuator response, authenticated wearable link and reviewed final S3 schematic remain integration work. The firmware stores a bounded capture after disconnect and resumes acquisition on a new session.

## Verification record

| Check | Result |
| --- | --- |
| ESP32 classic, synthetic profile | Compiled and linked with Arduino-ESP32 2.0.17 and NimBLE-Arduino 1.4.3. An independent PlatformIO `wroom_demo` build also produced a bootable-format binary. The merged board-only image in the package comes from the Arduino CLI build. |
| ESP32 classic, physical fixture profile | Compiled and linked with the physical SPI, I²C, PWM and I²S paths enabled. |
| ESP32-S3, synthetic profile | Compiled and linked for the generic ESP32S3 Dev Module. |
| Automated policy, framing and transport checks | Twelve passing Node tests. Bluetooth tests use a GATT test double. |
| Desktop Chrome session | Observed an accepted synthetic cue, changed wavelength, forced an artifact, added a marker, stopped, exported JSON and checked the exported samples, marker, baseline and acknowledgment. Restart, recalibration and narrow-screen layout also passed. |
| Physical device | The host exposed Bluetooth serial ports and no identifiable attached ESP32 board. Firmware flashing, BLE radio timing, true ADC sample throughput, sensor contact, emitted optical power and actuator behavior remain unmeasured. |

For a presentation, identify which source appears in the console and keep the exported recording with that label. A successful simulation demonstrates the data and control paths. Establishing wearable performance requires separate evidence.
