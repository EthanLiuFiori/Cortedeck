# CorteDeck

CorteDeck streams four EEG channels and two bilateral, dual-wavelength optical modules to a local browser companion. The browser computes baseline-relative features and requests a short audio or haptic cue. The ESP32 checks the request, acknowledges it and owns the output timer. This release is a bench demonstrator with three distinguishable sources: browser simulation, ESP32-generated test signals and hardware ADC readings.

## Run the demonstration

On Windows, double-click **Start CorteDeck.cmd** with Python 3 installed. The launcher serves the website on the loopback interface and opens it in the default browser. For the software demonstration alone, opening **web/index.html** directly also works. No accounts, JavaScript packages or internet connection are required to run the simulator.

For a fixed address, run `python serve.py` from this folder and open [the local console](http://127.0.0.1:8765/). Use a Web Bluetooth-capable browser such as desktop Chrome for the ESP32 path. The companion prompts for the selected device when you press **Connect ESP32**. [Web Bluetooth support and secure-context requirements](https://developer.chrome.com/docs/capabilities/bluetooth)

### A 40-second walkthrough

1. Open the console. The **Browser simulator** label identifies the source. Watch the four voltage traces and switch between the 740 nm and 850 nm optical channels while the console captures eight valid reference windows.
2. At 12 seconds the simulated EEG spectrum shifts. A delayed optical change follows. The controller waits for three sustained decisions. The log then shows the selected channel, level, duration and simulator acknowledgment. In browser mode each accepted request also causes a short *modeled* recovery in the signal generator. This is a scripted test condition.
3. At 30 seconds the generator introduces an artifact. **Low confidence** appears and the policy suppresses cues. At 34 seconds reference input resumes. The console needs fresh clean windows before monitoring resumes. The automatic sequence repeats every 40 seconds.
4. To drive the presentation yourself, select **Reference signal**, capture a new baseline, then select **Paired signal shift**. Select **Sensor artifact** to demonstrate inhibition. **Log only** disables cues. Task markers, raw samples, reference values, feature evidence for each request and device responses are included in **Export session**.

The simulator renders cue acknowledgments visually. Physical output tests use the dedicated tabletop firmware profile below. A device ACK records command acceptance. Measuring motor motion or transducer output takes an independent instrument.

## Build the ESP32 firmware

The Arduino sketch is [CorteDeckBench](firmware/CorteDeckBench/CorteDeckBench.ino). Its implementation lives in [main.cpp](firmware/CorteDeckBench/main.cpp), [fixture.h](firmware/CorteDeckBench/fixture.h) and [protocol.h](firmware/CorteDeckBench/protocol.h).

| PlatformIO environment | Target | Input | Output |
| --- | --- | --- | --- |
| `wroom_demo` | HiLetgo ESP-WROOM-32 / classic ESP32 Dev Module | ESP32-generated EEG and optical frames | BLE acknowledgments and timed virtual cues |
| `s3_demo` | ESP32-S3 development board | Same board-generated signals | Same BLE protocol and virtual cues |
| `wroom_fixture` | Classic WROOM electrical test fixture | ADS1299-4 via SPI, ADS1115 via I²C | Two PWM channels and MAX98357A-compatible I²S for tabletop loads |

**Start with the profile matching your controller.** The default WROOM demo only needs the development board. With PlatformIO installed, run these commands from `firmware/` for the documented HiLetgo board:

```sh
pio run -e wroom_demo
pio run -e wroom_demo -t upload
```

Alternatively, open the Arduino sketch, select **ESP32 Dev Module** or **ESP32S3 Dev Module**, install Espressif's **esp32 2.0.17** core and **NimBLE-Arduino 1.4.3**, then use **Verify**. The default Arduino IDE build generates synthetic signals on either board. Select **Upload** with the intended bench board connected. Pick the matching CorteDeck device in the companion. A fresh connection starts a fresh session and baseline. Export the previous session first if you want to keep it.

The package includes a precompiled [classic WROOM board-only demo](firmware/prebuilt/wroom-demo-merged.bin). It is a merged image for offset 0x0 with the bootloader, partition table and synthetic-signal application. Its SHA-256 digest is `736a6d170362adcffc35f91c9fa762748a61299edf05d0527afc771431e50a76`. Use the S3 source profile for S3 boards.

For the physical fixture, use `pio run -e wroom_fixture` or compile through Arduino CLI with `arduino-cli compile --fqbn esp32:esp32:esp32 --build-property compiler.cpp.extra_flags=-DCORTEDECK_FIXTURE=1 CorteDeckBench` from the firmware directory. Review [the fixture assumptions and protocol](ENGINEERING.md) before uploading. Use known electrical signal sources, phase-marker test equipment and tabletop loads. Keep electrodes, wearable emitters and on-body transducers disconnected. The source records do not contain an electrically verified assembled headset or the final net-to-GPIO map.

## Signal processing

- **EEG.** The browser converts signed 24-bit counts using the fixture's nominal 4.5 V reference and gain of 24. It removes the window mean, applies a Hann taper to 500 consecutive samples and calculates spectral power for theta (4–7 Hz), alpha (8–12 Hz) and beta (13–30 Hz). The display shows each band's share of the sum across those three bands. The EEG feature is a baseline-relative change in the log theta/beta ratio.
- **Optics.** Each 10 Hz frame contains four dark and eight illuminated counts. The browser subtracts the matching detector's dark count, rejects nonpositive or saturated measurements and averages thirty frames before calculating relative optical density. It subtracts each short-channel ΔOD from its paired long-channel ΔOD and averages the four residuals. This unit-coefficient subtraction is a fixture convention. The display offers raw dark-corrected counts at both wavelengths.
- **Policy.** A decision runs approximately once per acquisition second. After baseline, it scales the positive EEG change by 3.5 log units and the positive optical residual by 0.12 OD units, clips each to [0, 1], then takes a 55/45 weighted mean. A score of at least 0.65 for three evaluations triggers a request. Automatic routing chooses audio for an EEG-dominant shift, a side-specific haptic cue for an optical-dominant shift and bilateral haptics when the two agree. The dominance margin is 0.15 normalized units. The requested level scales with score and the user's ceiling. The implementation caps duration at 300 ms and imposes an eight-second cooldown and a maximum of three requests per minute.
- **Interpretation.** These constants make the synthetic cases reproducible. A score describes deviation from the captured test reference. Inferring attention or fatigue, predicting learning, or choosing a beneficial stimulus would require separate labeled measurements and validation. The software reports optical density because calibrated extinction coefficients and effective pathlengths for this assembly were unavailable.

## Verification and scope

Run `node --test tests/*.test.js` with Node 22 or later. The tests exercise numerical decoding, automatic cue selection, baseline and artifact behavior, missing data, limits, preference handling, BLE command bytes, ACK handling and disconnects. The transport tests use a GATT test double. The browser simulator also uses the same telemetry decoder and policy as the live path.

The test record and mapping from source documents to implementation are in [ENGINEERING.md](ENGINEERING.md). This release implements companion-side inference as requested. Autonomous offline wearable feedback, trained user profiles, human recordings, optical exposure measurements and final S3 PCB integration remain open.
