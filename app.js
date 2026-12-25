"use strict";
const $ = (id) => document.getElementById(id);
const fmt = (t) => {
  const s = Math.max(0, Math.floor(t / 1000));
  return (
    String(Math.floor(s / 60)).padStart(2, "0") +
    ":" +
    String(s % 60).padStart(2, "0")
  );
};
const settings = () => ({
  mask: Number($("route").value),
  level: Number($("limit").value),
});
let session = null,
  link = null,
  busy = false;
function fresh(source) {
  return {
    source,
    active: true,
    engine: new CorteCore.Engine(),
    model: null,
    started: new Date().toISOString(),
    hostStart: performance.now(),
    arrival: performance.now(),
    raw: [],
    events: [],
    omitted: 0,
    plots: { eeg: [], opt: [] },
    accepted: 0,
    previousState: "",
    until: 0,
    output: 0,
    sending: false,
    epoch: 0,
    policySettings: settings(),
  };
}
function event(s, kind, detail, extra = {}) {
  const t = Math.max(0, s.engine.latest);
  s.events.push({ t, kind, detail, ...extra });
  const row = document.createElement("div");
  row.className = "event";
  const stamp = document.createElement("time");
  stamp.textContent = fmt(t);
  const message = document.createElement("span");
  message.textContent = detail;
  row.append(stamp, message);
  $("log").prepend(row);
  while ($("log").children.length > 50) $("log").lastChild.remove();
}
function controls() {
  const active = !!session?.active;
  $("stop").disabled = !active;
  $("calibrate").disabled = !active || busy;
  $("mark").disabled = !active || busy;
  $("scenario").disabled = !session?.model || !active;
  $("export").disabled = !session?.raw.length;
  $("demo").disabled = busy || !!(active && session.model);
  $("connect").disabled = busy || !!(active && !session.model);
}
function receive(s, v) {
  if (session !== s || !s.active) return;
  let f;
  try {
    f = CorteCore.decode(v);
  } catch (e) {
    end(e.message);
    return;
  }
  if (!s.engine.ingest(f)) return;
  s.arrival = performance.now();
  s.raw.push(f);
  if (s.raw.length > 10500) {
    s.raw.splice(0, 350);
    s.omitted += 350;
  }
  const points = s.plots[f.kind],
    prev = points.at(-1);
  const gap = prev && f.t - prev.t > (f.kind === "eeg" ? 12 : 160);
  const flagged = !f.valid || f.masked;
  if (f.kind === "eeg") {
    for (let i = 0; i < 10; i++)
      points.push({
        t: f.t + i * 4,
        v: f.raw.slice(i * 4, i * 4 + 4).map((x) => x / CorteCore.countsPerUv),
        breakBefore: !!gap && i === 0,
        flagged,
      });
  } else
    points.push({
      t: f.t,
      v: f.raw.slice(4).map((x, i) => x - f.raw[CorteCore.detector[i]]),
      breakBefore: !!gap,
      flagged,
    });
  const cutoff = f.t - (f.kind === "eeg" ? 4500 : 20500);
  while (points.length && points[0].t < cutoff) points.shift();
}
async function issue(s, c) {
  const epoch = s.epoch;
  s.sending = true;
  event(
    s,
    "request",
    "Requested " +
      routeName(c.mask) +
      " · level " +
      c.level +
      " · " +
      c.duration +
      " ms",
    { command: c, features: s.engine.features, settings: settings() },
  );
  try {
    if (s.model) s.model.cue(s.engine.latest, c.duration);
    else await link.send(3, c);
    if (session !== s || !s.active || epoch !== s.epoch) return;
    s.accepted++;
    s.until = performance.now() + c.duration;
    s.output = c.mask;
    const detail =
      (s.model ? "Simulator" : "ESP32") +
      " accepted " +
      routeName(c.mask) +
      " · level " +
      c.level +
      " · " +
      c.duration +
      " ms";
    $("lastCue").textContent = detail;
    event(s, "accepted", detail, { command: c });
  } catch (e) {
    if (session === s && s.active)
      event(s, "rejected", e.message, { command: c });
  } finally {
    s.sending = false;
  }
}
function routeName(mask) {
  return (
    {
      1: "left haptic",
      2: "right haptic",
      3: "bilateral haptics",
      4: "audio",
      7: "audio + haptics",
    }[mask] || "outputs off"
  );
}
function startUI(s) {
  session = s;
  $("log").replaceChildren();
  $("source").textContent = s.source;
  $("lastCue").textContent = "No cue accepted.";
  $("description").textContent = s.model
    ? "Synthetic EEG and optical inputs · software feedback loop"
    : "Device telemetry · tabletop electronics";
  controls();
  event(s, "start", "Session started · " + s.source, { settings: settings() });
}
function startDemo() {
  if (busy) return;
  if (session?.active) end("Previous session stopped");
  const s = fresh("Browser simulator");
  s.model = new CorteCore.FixtureModel();
  s.model.scenario = $("scenario").value;
  startUI(s);
  event(s, "input", "Input · " + s.model.scenario);
}
async function connect() {
  if (busy) return;
  if (session?.active) end("Session stopped for device connection");
  busy = true;
  const s = fresh("Connecting");
  startUI(s);
  const connection = new CorteLink(
    (v) => receive(s, v),
    (why) => {
      if (session === s && s.active) end(why);
    },
  );
  link = connection;
  try {
    const result = await connection.open();
    if (!s.active) {
      connection.close();
      return;
    }
    s.source = result.synthetic ? "ESP32 · synthetic" : "ESP32 · bench ADCs";
    $("source").textContent = s.source;
    event(s, "connected", s.source);
    $("description").textContent = result.synthetic
      ? "Synthetic signals generated by the ESP32 · BLE loop"
      : "ADS1299-4 and ADS1115 bench stream · physical cue requests require local arming";
  } catch (e) {
    if (s.active) end(e.message);
    connection.close();
  } finally {
    busy = false;
    controls();
  }
}
function end(why = "Session stopped") {
  const s = session;
  if (!s?.active) return;
  s.active = false;
  s.output = 0;
  s.until = 0;
  s.epoch++;
  if (link) {
    link.close();
    link = null;
  } // Firmware cancels its current cue on disconnect.
  event(s, "stop", why);
  $("source").textContent = "Stopped";
  $("description").textContent = why;
  s.engine.state = "Stopped";
  s.engine.reason = why;
  controls();
  render();
}
function frameLoop() {
  const s = session;
  if (s?.active && !busy) {
    if (s.model) {
      const t = performance.now() - s.hostStart;
      if (t - s.model.eeg * 40 > 1200) {
        // Show timing gaps when the browser suspends this tab.
        s.model.eeg = Math.floor(t / 40);
        s.model.opt = Math.floor(t / 100);
      }
      while (s.model.eeg * 40 + 36 <= t) receive(s, s.model.packet("eeg"));
      while (s.model.opt * 100 <= t) receive(s, s.model.packet("opt"));
    }
    if (performance.now() - s.arrival > 750)
      s.engine.hold("Telemetry paused · cues suppressed");
    else if (s.engine.latest >= 0 && !s.sending) {
      const c = s.engine.evaluate(s.engine.latest, settings());
      if (c) void issue(s, c);
    }
    if (s.previousState !== s.engine.state) {
      event(s, "state", s.engine.state + " · " + s.engine.reason);
      s.previousState = s.engine.state;
    }
  }
  render();
}
function chart(canvas, kind, s) {
  const dpr = Math.min(devicePixelRatio || 1, 2),
    w = canvas.clientWidth,
    h = canvas.clientHeight;
  if (!w || !h) return;
  if (
    canvas.width !== Math.round(w * dpr) ||
    canvas.height !== Math.round(h * dpr)
  ) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.font = "11px Consolas, monospace";
  const left = w < 450 ? 66 : 82,
    right = 9,
    top = 7,
    bottom = 21,
    span = kind === "eeg" ? 4000 : 20000;
  const lane = (h - top - bottom) / 4,
    points = s?.plots[kind] || [],
    end = points.at(-1)?.t || 0;
  const x = (t) => left + ((t - end + span) / span) * (w - left - right);
  for (let i = 0; i <= 4; i++) {
    const xx = left + (i * (w - left - right)) / 4;
    ctx.strokeStyle = "#28434b";
    ctx.beginPath();
    ctx.moveTo(xx, top);
    ctx.lineTo(xx, h - bottom);
    ctx.stroke();
    ctx.fillStyle = "#a2b9bf";
    ctx.textAlign = i === 4 ? "right" : "left";
    ctx.fillText(i === 4 ? "now" : ((i - 4) * span) / 4000 + "s", xx, h - 5);
  }
  ctx.textAlign = "left";
  const indices = $("wave").selectedIndex === 0 ? [0, 1, 4, 5] : [2, 3, 6, 7];
  const colors = ["#89e1cd", "#93c6ff", "#edbf83", "#cbb8fb"];
  for (let i = 0; i < 4; i++) {
    const center = top + lane * (i + 0.5),
      idx = kind === "eeg" ? i : indices[i];
    ctx.fillStyle = colors[i];
    ctx.fillText(
      kind === "eeg"
        ? CorteCore.names[i]
        : ["L short", "L long", "R short", "R long"][i],
      8,
      center - 2,
    );
    ctx.fillStyle = "#a8bfc4";
    const latest = points.at(-1)?.v[idx];
    ctx.fillText(
      latest === undefined ? "—" : latest.toFixed(kind === "eeg" ? 1 : 0),
      8,
      center + 11,
    );
    ctx.strokeStyle = "#28434b";
    ctx.beginPath();
    ctx.moveTo(left, center);
    ctx.lineTo(w - right, center);
    ctx.stroke();
    const visible = points.filter((p) => p.t >= end - span);
    const centerValue =
      kind === "eeg" ? 0 : (visible.find((p) => !p.flagged)?.v[idx] ?? 0);
    const scale = kind === "eeg" ? 50 : 550;
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, top + i * lane, w - left - right, lane);
    ctx.clip();
    let prev = null,
      segment = null;
    ctx.lineWidth = 1.35;
    ctx.beginPath();
    for (const p of visible) {
      const y = center - ((p.v[idx] - centerValue) / scale) * lane * 0.43;
      if (prev && !p.breakBefore) {
        if (segment !== p.flagged) {
          ctx.stroke();
          ctx.beginPath();
          ctx.strokeStyle = p.flagged ? "#de8d75" : colors[i];
          segment = p.flagged;
          ctx.moveTo(prev.x, prev.y);
        }
        ctx.lineTo(x(p.t), y);
      } else {
        ctx.moveTo(x(p.t), y);
      }
      prev = { x: x(p.t), y };
    }
    ctx.stroke();
    ctx.restore();
  }
}
function render() {
  const s = session,
    e = s?.engine;
  if (!e) return;
  $("clock").textContent = fmt(e.latest);
  $("state").textContent = e.state;
  $("gaps").textContent = e.gaps;
  $("cues").textContent = s.accepted;
  $("reason").textContent = e.reason;
  const f = e.features;
  $("score").textContent = f ? f.score.toFixed(2) : "—";
  $("meter").style.width = (f ? 100 * f.score : 0) + "%";
  $("bands").textContent = f
    ? f.fractions.map((x) => Math.round(100 * x)).join(" / ") + " %"
    : "—";
  $("od").textContent = f ? f.optical.toFixed(3) : "—";
  ["left", "right", "audio"].forEach((id, i) =>
    $(id).classList.toggle(
      "on",
      performance.now() < s.until && !!(s.output & (1 << i)),
    ),
  );
  chart($("eegPlot"), "eeg", s);
  chart($("optPlot"), "opt", s);
  $("export").disabled = !s.raw.length;
}
function cancelPending(s) {
  s.epoch++;
  s.until = 0;
  if (link && !busy)
    link.send(4).catch((e) => {
      if (s.active) event(s, "error", e.message);
    });
}
$("demo").onclick = startDemo;
$("connect").onclick = connect;
$("stop").onclick = () => end();
$("scenario").onchange = () => {
  if (session?.active && session.model) {
    session.model.scenario = $("scenario").value;
    event(session, "input", "Input · " + session.model.scenario);
  }
};
$("limit").oninput = () => {
  $("levelValue").textContent = $("limit").value + " / 25";
};
for (const id of ["limit", "route"])
  $(id).onchange = () => {
    if (session?.active) {
      cancelPending(session);
      event(session, "settings", "Cue settings changed", {
        settings: settings(),
      });
    }
  };
$("calibrate").onclick = () => {
  const s = session;
  cancelPending(s);
  event(s, "baseline", "New reference requested");
  const previous = s.engine,
    next = new CorteCore.Engine();
  next.latest = previous.latest;
  next.gaps = previous.gaps;
  next.history = previous.history;
  next.coolUntil = previous.coolUntil;
  s.engine = next;
  s.previousState = "";
};
$("mark").onclick = () => {
  const label = $("label").value.trim();
  if (label && session?.active) {
    event(session, "marker", label);
    $("label").value = "";
  }
};
$("label").onkeydown = (e) => {
  if (e.key === "Enter") $("mark").click();
};
$("export").onclick = () => {
  const s = session,
    payload = {
      schema: "cortedeck.session.v1",
      source: s.source,
      started: s.started,
      capturedAt: new Date().toISOString(),
      rates: { eeg: 250, optical: 10 },
      eegUnit: "signed 24-bit ADC counts",
      opticalUnit: "signed 16-bit ADC counts",
      rawFramesOmitted: s.omitted,
      settings: settings(),
      baseline: s.engine.ref,
      frames: s.raw,
      events: s.events,
    };
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(payload)], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "CorteDeck-" + s.started.replace(/[:.]/g, "-") + ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
};
window.addEventListener("pagehide", () => {
  if (session?.active) end("Page closed");
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden && link && session?.active)
    end("Device session stopped when tab was hidden");
});
startDemo();
setInterval(frameLoop, 50);
