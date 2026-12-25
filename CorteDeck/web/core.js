/* CorteDeck v1. All analysis uses acquisition time from the selected source. */
"use strict";
const CorteCore = (() => {
  const countsPerUv = (8388607 * 24) / 4500000;
  const names = ["Fp1", "Fp2", "AF7", "AF8"];
  const detector = [0, 1, 0, 1, 2, 3, 2, 3];
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  function chooseRoute(preference, eeg, optical, od) {
    if (preference !== 8) return preference;
    if (eeg > optical + 0.15) return 4;
    if (optical > eeg + 0.15) {
      const left = od[1] - od[0] + od[3] - od[2];
      const right = od[5] - od[4] + od[7] - od[6];
      return left >= right ? 1 : 2;
    }
    return 3;
  }
  function decode(view) {
    const type = view.getUint8(0);
    if (
      (type !== 17 && type !== 18) ||
      view.byteLength !== (type === 17 ? 128 : 32)
    )
      throw Error("Invalid telemetry frame");
    const flags = view.getUint8(1);
    const f = {
      kind: type === 17 ? "eeg" : "opt",
      seq: view.getUint16(2, true),
      t: view.getUint32(4, true),
      valid: !!(flags & 1),
      synthetic: !!(flags & 2),
      masked: !!(flags & 4),
      raw: [],
    };
    if (type === 17) {
      for (let j = 8; j < 128; j += 3) {
        const u =
          view.getUint8(j) +
          (view.getUint8(j + 1) << 8) +
          (view.getUint8(j + 2) << 16);
        f.raw.push(u >= 8388608 ? u - 16777216 : u);
      }
    } else {
      for (let j = 8; j < 32; j += 2) f.raw.push(view.getInt16(j, true));
    }
    return f;
  }
  function makeFrame(type, seq, t, flags, raw) {
    const v = new DataView(new ArrayBuffer(type === 17 ? 128 : 32));
    v.setUint8(0, type);
    v.setUint8(1, flags);
    v.setUint16(2, seq, true);
    v.setUint32(4, t, true);
    raw.forEach((n, i) => {
      if (type === 18) v.setInt16(8 + i * 2, n, true);
      else {
        let p = 8 + i * 3;
        v.setUint8(p, n);
        v.setUint8(p + 1, n >> 8);
        v.setUint8(p + 2, n >> 16);
      }
    });
    return v;
  }
  class FixtureModel {
    constructor() {
      this.eeg = 0;
      this.opt = 0;
      this.scenario = "auto";
      this.maskUntil = 0;
      this.recoveryUntil = 0;
    }
    cue(t, duration) {
      this.maskUntil = t + duration;
      this.recoveryUntil = t + 5500;
    }
    phase(t) {
      if (this.scenario !== "auto") return this.scenario;
      const p = t % 40000;
      return p < 12000
        ? "reference"
        : p < 30000
          ? "shift"
          : p < 34000
            ? "artifact"
            : "reference";
    }
    packet(kind) {
      const eeg = kind === "eeg",
        seq = eeg ? this.eeg++ : this.opt++,
        t = seq * (eeg ? 40 : 100);
      const phase = this.phase(t),
        recovered = t < this.recoveryUntil;
      const shift = phase === "shift" && !recovered,
        artifact = phase === "artifact";
      const flags = 2 + (artifact ? 0 : 1) + (t < this.maskUntil ? 4 : 0);
      let raw = [];
      if (eeg) {
        for (let s = 0; s < 10; s++)
          for (let c = 0; c < 4; c++) {
            const x = ((t + 4 * s) * Math.PI) / 500;
            const uv =
              (shift ? 20 : 5) * Math.sin(6 * x + c * 0.2) +
              8 * Math.sin(10 * x + c) +
              (shift ? 5 : 13) * Math.sin(20 * x + c * 0.35) +
              (artifact ? 140 * Math.sin(2 * x) : 0);
            raw.push(Math.round(uv * countsPerUv));
          }
      } else {
        raw = [9000, 9050, 8950, 9100];
        for (let i = 0; i < 8; i++) {
          const long = i % 2 === 1;
          const delayed =
            this.phase(Math.max(0, t - 1800)) === "shift" && !recovered;
          const signal =
            (long ? 3800 : 6800) *
            (1 - (delayed && long ? 0.12 : 0) + 0.005 * Math.sin(t / 1000 + i));
          raw.push(artifact ? 32767 : raw[detector[i]] + Math.round(signal));
        }
      }
      return makeFrame(eeg ? 17 : 18, seq, t, flags, raw);
    }
  }
  // Hann-windowed DFT, 500 samples at 250 Hz. Precompute only the bins used here.
  const N = 500,
    bands = [
      [4, 7],
      [8, 12],
      [13, 30],
    ];
  const kernels = bands.map(([lo, hi]) =>
    Array.from({ length: 2 * (hi - lo) + 1 }, (_, i) => {
      const k = 2 * lo + i,
        cos = new Float64Array(N),
        sin = new Float64Array(N);
      for (let j = 0; j < N; j++) {
        const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * j) / (N - 1)),
          a = (2 * Math.PI * k * j) / N;
        cos[j] = w * Math.cos(a);
        sin[j] = w * Math.sin(a);
      }
      return [cos, sin];
    }),
  );
  function bandFractions(rows) {
    const sums = [0, 0, 0];
    for (let c = 0; c < 4; c++) {
      const v = Float64Array.from(rows, (r) => r[c]),
        dc = mean(v);
      let low = Infinity,
        high = -Infinity;
      for (let j = 0; j < N; j++) {
        v[j] -= dc;
        low = Math.min(low, v[j]);
        high = Math.max(high, v[j]);
      }
      if (high - low < 1 || high - low > 200) return null;
      kernels.forEach((bank, b) => {
        for (const [co, si] of bank) {
          let re = 0,
            im = 0;
          for (let j = 0; j < N; j++) {
            re += v[j] * co[j];
            im += v[j] * si[j];
          }
          sums[b] += re * re + im * im;
        }
      });
    }
    const total = sums.reduce((a, b) => a + b, 0);
    return total > 0 ? sums.map((v) => v / total) : null;
  }
  class Engine {
    constructor() {
      this.last = {};
      this.eeg = [];
      this.opt = [];
      this.baseline = [];
      this.ref = null;
      this.gaps = 0;
      this.invalid = 0;
      this.nextEval = 0;
      this.streak = 0;
      this.coolUntil = 0;
      this.history = [];
      this.state = "Baseline";
      this.reason = "Collecting paired reference windows";
      this.features = null;
      this.latest = -1;
    }
    hold(message) {
      this.streak = 0;
      this.state = "Low confidence";
      this.reason = message;
      this.features = null;
    }
    ingest(f) {
      const last = this.last[f.kind],
        interval = f.kind === "eeg" ? 40 : 100;
      if (last && (f.t <= last.t || ((f.seq - last.seq) & 65535) > 32767))
        return false;
      const gap =
        last &&
        (((f.seq - last.seq) & 65535) !== 1 ||
          Math.abs(f.t - last.t - interval) > (f.kind === "eeg" ? 5 : 35));
      this.last[f.kind] = { t: f.t, seq: f.seq };
      this.latest = Math.max(this.latest, f.t);
      if (gap) {
        this.gaps++;
        this[f.kind] = [];
        this.hold("Gap in " + f.kind.toUpperCase() + " samples");
      }
      const values =
        f.kind === "opt"
          ? f.raw.slice(4).map((x, i) => x - f.raw[detector[i]])
          : null;
      const rangeOK =
        f.kind === "eeg"
          ? f.raw.every((x) => Math.abs(x) < 8388500)
          : f.raw.every((x) => x > 8 && x < 26360) &&
            values.every((v) => v > 8);
      if (!f.valid || !rangeOK || f.masked) {
        this[f.kind] = [];
        this.invalid++;
        this.hold(
          f.masked ? "Cue interval excluded" : "Artifact or invalid ADC range",
        );
        return true;
      }
      if (f.kind === "eeg") {
        for (let j = 0; j < 40; j += 4)
          this.eeg.push(f.raw.slice(j, j + 4).map((x) => x / countsPerUv));
        if (this.eeg.length > N) this.eeg.splice(0, this.eeg.length - N);
      } else {
        this.opt.push(values);
        if (this.opt.length > 30) this.opt.shift();
      }
      return true;
    }
    evaluate(t, settings) {
      if (t < this.nextEval) return null;
      this.nextEval = t + 1000;
      if (
        this.eeg.length < N ||
        this.opt.length < 30 ||
        t - this.last.eeg.t > 150 ||
        t - this.last.opt.t > 350
      ) {
        this.hold("Waiting for continuous EEG and optical windows");
        return null;
      }
      const fractions = bandFractions(this.eeg);
      if (!fractions) {
        this.hold("EEG amplitude outside the bench range");
        return null;
      }
      const e = Math.log((fractions[0] + 0.001) / (fractions[2] + 0.001));
      const lights = this.opt[0].map((_, i) => mean(this.opt.map((r) => r[i])));
      if (!this.ref) {
        this.baseline.push({ e, lights });
        this.state = "Baseline";
        this.reason = this.baseline.length + " / 8 valid reference windows";
        if (this.baseline.length === 8) {
          this.ref = {
            e: mean(this.baseline.map((r) => r.e)),
            lights: lights.map((_, i) =>
              mean(this.baseline.map((r) => r.lights[i])),
            ),
          };
        }
        return null;
      }
      const od = lights.map((v, i) => -Math.log(v / this.ref.lights[i]));
      const optical = mean([1, 3, 5, 7].map((i) => od[i] - od[i - 1]));
      const eegDeviation = clamp((e - this.ref.e) / 3.5, 0, 1),
        optDeviation = clamp(optical / 0.12, 0, 1);
      const score = 0.55 * eegDeviation + 0.45 * optDeviation;
      this.features = {
        fractions,
        od,
        optical,
        score,
        eegDeviation,
        optDeviation,
      };
      if (t < this.coolUntil) {
        this.state = "Refractory";
        this.reason = "Cooldown after cue";
        return null;
      }
      this.state = "Monitor";
      this.reason = "Signals within reference range";
      this.streak = score >= 0.65 ? this.streak + 1 : 0;
      if (this.streak)
        this.reason =
          "Reference deviation sustained for " + this.streak + " / 3 windows";
      if (this.streak < 3) return null;
      if (!settings.mask || !settings.level) {
        this.reason = "Cue outputs disabled";
        return null;
      }
      this.history = this.history.filter((x) => t - x < 60000);
      if (this.history.length >= 3) {
        this.reason = "Three-cue session limit per minute";
        return null;
      }
      const mask = chooseRoute(settings.mask, eegDeviation, optDeviation, od);
      const level = Math.max(1, Math.round(settings.level * score));
      this.streak = 0;
      this.coolUntil = t + 8000;
      this.history.push(t);
      this.state = "Cue";
      this.reason = "Sustained paired signal deviation";
      return {
        mask,
        level,
        duration: Math.round(120 + 160 * score),
        eegSeq: this.last.eeg.seq,
      };
    }
  }
  return {
    decode,
    makeFrame,
    FixtureModel,
    Engine,
    countsPerUv,
    names,
    detector,
    clamp,
    chooseRoute,
  };
})();
if (typeof module !== "undefined") module.exports = CorteCore;
