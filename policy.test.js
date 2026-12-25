"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { FixtureModel, Engine, decode, makeFrame } = require("../web/core.js");
const { chooseRoute } = require("../web/core.js");
test("automatic routing selects the modality and honors a fixed preference", () => {
  const od = [0, 0.1, 0, 0.1, 0, 0.2, 0, 0.2];
  assert.equal(chooseRoute(8, 1, 0.5, od), 4);
  assert.equal(chooseRoute(8, 0.6, 1, od), 2);
  assert.equal(chooseRoute(8, 0.6, 1, [...od.slice(4), ...od.slice(0, 4)]), 1);
  assert.equal(chooseRoute(8, 1, 1, od), 3);
  assert.equal(chooseRoute(1, 1, 0.5, od), 1);
});

function run(seconds, configure = () => {}) {
  const engine = new Engine(),
    source = new FixtureModel(),
    result = [];
  for (let t = 0; t < seconds * 1000; t += 20) {
    const settings = { mask: 3, level: 15 };
    configure({ t, source, settings });
    if (t % 40 === 0) engine.ingest(decode(source.packet("eeg")));
    if (t % 100 === 0) engine.ingest(decode(source.packet("opt")));
    const cue = engine.evaluate(t, settings);
    if (cue) {
      result.push({ t, ...cue });
      source.cue(t, cue.duration);
    }
  }
  return { result, engine };
}
test("wire format preserves signed 24-bit samples, timing and wrap", () => {
  const raw = Array.from(
    { length: 40 },
    (_, i) => [-8388608, -1, 0, 8388607][i % 4],
  );
  const f = decode(makeFrame(17, 65536, 123456, 3, raw));
  assert.deepEqual(f.raw, raw);
  assert.equal(f.t, 123456);
  assert.equal(f.seq, 0);
  assert.equal(f.synthetic, true);
  assert.throws(() => decode(new DataView(new ArrayBuffer(20))));
});
test("a reference signal alone produces no cues", () => {
  assert.equal(
    run(45, ({ source }) => (source.scenario = "reference")).result.length,
    0,
  );
});
test("automatic sequence yields bounded commands after reference and sustained shift", () => {
  const { result } = run(120);
  assert.ok(result.length >= 2);
  assert.ok(result[0].t >= 16000 && result[0].t < 30000);
  for (let i = 0; i < result.length; i++) {
    const c = result[i];
    assert.ok(c.level > 0 && c.level <= 15 && c.duration <= 300);
    assert.ok([1, 3].includes(c.mask));
    if (i) assert.ok(c.t - result[i - 1].t >= 8000);
    assert.ok(
      result.filter((x) => x.t <= c.t && x.t > c.t - 60000).length <= 3,
    );
  }
});
test("all artifact windows stay inhibited and cannot train a baseline", () => {
  const { engine, result } = run(
    35,
    ({ source }) => (source.scenario = "artifact"),
  );
  assert.equal(result.length, 0);
  assert.equal(engine.ref, null);
  assert.equal(engine.state, "Low confidence");
});
test("log-only mode never requests hardware output", () => {
  assert.equal(run(50, ({ settings }) => (settings.mask = 0)).result.length, 0);
});
test("sequence gaps clear EEG history, duplicates cannot extend it", () => {
  const e = new Engine(),
    s = new FixtureModel();
  for (let i = 0; i < 55; i++) e.ingest(decode(s.packet("eeg")));
  assert.equal(e.eeg.length, 500);
  s.packet("eeg");
  const f = decode(s.packet("eeg"));
  e.ingest(f);
  assert.equal(e.eeg.length, 10);
  assert.equal(e.ingest(f), false);
  assert.equal(e.gaps, 1);
});
test("lost optical stream suppresses cues during an EEG shift", () => {
  const e = new Engine(),
    s = new FixtureModel();
  let cues = 0;
  for (let t = 0; t < 30000; t += 20) {
    if (t % 40 === 0) e.ingest(decode(s.packet("eeg")));
    if (t % 100 === 0 && t < 11000) e.ingest(decode(s.packet("opt")));
    if (e.evaluate(t, { mask: 7, level: 25 })) cues++;
  }
  assert.ok(e.ref);
  assert.equal(cues, 0);
  assert.equal(e.state, "Low confidence");
});
test("optical dark subtraction rejects nonpositive intensities", () => {
  const e = new Engine(),
    s = new FixtureModel(),
    f = decode(s.packet("opt"));
  f.raw[4] = f.raw[0] - 1;
  e.ingest(f);
  assert.equal(e.opt.length, 0);
  assert.equal(e.invalid, 1);
});
