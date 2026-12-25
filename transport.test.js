"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  vm = require("node:vm"),
  path = require("node:path");

function bench() {
  const chars = Array.from({ length: 4 }, () => new EventTarget());
  for (const ch of chars) ch.startNotifications = async () => ch;
  const device = new EventTarget(),
    writes = [];
  let result = 0,
    respond = true;
  const gatt = {
    connected: false,
    connect: async () => {
      gatt.connected = true;
      return gatt;
    },
    disconnect: () => {
      gatt.connected = false;
      device.dispatchEvent(new Event("gattserverdisconnected"));
    },
    getPrimaryService: async () => ({
      getCharacteristic: async (uuid) => chars[Number(uuid[7])],
    }),
  };
  device.gatt = gatt;
  chars[2].writeValueWithResponse = async (v) => {
    const b = Array.from(new Uint8Array(v.buffer));
    writes.push(b);
    if (respond) {
      chars[3].value = new DataView(
        Uint8Array.from([19, b[1], b[0], result, 1, 1, 0]).buffer,
      );
      chars[3].dispatchEvent(new Event("characteristicvaluechanged"));
    }
  };
  const context = {
    window: { isSecureContext: true },
    navigator: { bluetooth: { requestDevice: async () => device } },
    setTimeout,
    clearTimeout,
    DataView,
    Uint8Array,
  };
  const code = fs.readFileSync(
    path.join(__dirname, "../web/transport.js"),
    "utf8",
  );
  const Link = vm.runInNewContext(code + "\nCorteLink", context);
  const observations = [],
    link = new Link(
      (v) => observations.push(v),
      (v) => observations.push(v),
    );
  return {
    link,
    chars,
    writes,
    gatt,
    observations,
    reject: (v) => (result = v),
    respond: (v) => (respond = v),
  };
}
test("notification subscriptions, acknowledged start, cue serialization and disconnect", async () => {
  const b = bench();
  assert.equal((await b.link.open()).synthetic, true);
  assert.deepEqual(b.writes[0], [1, 1, 0, 0, 0, 0, 0, 0]);
  await b.link.send(3, { mask: 4, level: 12, duration: 280, eegSeq: 513 });
  assert.deepEqual(b.writes[1], [3, 2, 4, 12, 24, 1, 1, 2]);
  b.chars[1].value = new DataView(new ArrayBuffer(32));
  b.chars[1].dispatchEvent(new Event("characteristicvaluechanged"));
  assert.equal(b.observations[0].byteLength, 32);
  b.gatt.disconnect();
  assert.equal(b.observations[1], "Bluetooth disconnected");
});
test("device rejects are surfaced and later commands can succeed", async () => {
  const b = bench();
  await b.link.open();
  b.reject(6);
  await assert.rejects(b.link.send(3), /disarmed/);
  b.reject(0);
  await b.link.send(4);
  assert.equal(b.writes.at(-1)[0], 4);
  b.link.close();
  await assert.rejects(b.link.send(3), /closed/);
});
test("missing acknowledgments expire and small MTU blocks streaming", async () => {
  const b = bench();
  b.reject(2);
  await assert.rejects(b.link.open(), /MTU/);
  b.reject(0);
  b.respond(false);
  await assert.rejects(b.link.send(4), /timed out/);
});
