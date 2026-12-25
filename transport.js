"use strict";
class CorteLink {
  constructor(frame, disconnected) {
    this.frame = frame;
    this.disconnected = disconnected;
    this.serial = 0;
    this.chain = Promise.resolve();
    this.closed = false;
  }
  static uuid(n) {
    return "174ac10" + n + "-7fb1-49d1-9524-78aff0046701";
  }
  async open() {
    if (!navigator.bluetooth || !window.isSecureContext)
      throw Error(
        "Open the localhost launcher in Chrome or Edge to connect over Bluetooth.",
      );
    this.device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [CorteLink.uuid(0)] }],
    });
    if (this.closed) throw Error("Connection cancelled");
    this.device.addEventListener("gattserverdisconnected", () => {
      if (!this.closed) this.disconnected("Bluetooth disconnected");
    });
    const server = await this.device.gatt.connect();
    const service = await server.getPrimaryService(CorteLink.uuid(0));
    const data = await service.getCharacteristic(CorteLink.uuid(1));
    this.writer = await service.getCharacteristic(CorteLink.uuid(2));
    const status = await service.getCharacteristic(CorteLink.uuid(3));
    status.addEventListener("characteristicvaluechanged", (e) => {
      const v = e.target.value,
        p = this.pending;
      if (
        !p ||
        v.byteLength !== 7 ||
        v.getUint8(0) !== 19 ||
        v.getUint8(1) !== p.id ||
        v.getUint8(2) !== p.op
      )
        return;
      const code = v.getUint8(3);
      if (code)
        p.reject(
          Error(
            [
              "",
              "Malformed command",
              "BLE MTU must be at least 131 bytes",
              "Inactive session",
              "Stale data or repeated command",
              "Device cooldown",
              "Tabletop outputs disarmed",
              "Session already active",
            ][code] || "Device rejected command",
          ),
        );
      else p.resolve({ synthetic: !!v.getUint8(4), armed: !!v.getUint8(6) });
    });
    data.addEventListener("characteristicvaluechanged", (e) => {
      if (!this.closed) this.frame(e.target.value);
    });
    await status.startNotifications();
    await data.startNotifications();
    if (this.closed) throw Error("Connection cancelled");
    return this.send(1);
  }
  send(op, c = {}) {
    const run = async () => {
      if (this.closed || !this.device?.gatt.connected)
        throw Error("Bluetooth link closed");
      const id = ++this.serial & 255,
        v = new DataView(new ArrayBuffer(8));
      [op, id, c.mask || 0, c.level || 0].forEach((x, i) => v.setUint8(i, x));
      v.setUint16(4, c.duration || 0, true);
      v.setUint16(6, c.eegSeq || 0, true);
      let timer;
      try {
        return await new Promise((resolve, reject) => {
          this.pending = { id, op, resolve, reject };
          timer = setTimeout(
            () => reject(Error("Device acknowledgment timed out")),
            1800,
          );
          this.writer.writeValueWithResponse(v).catch(reject);
        });
      } finally {
        clearTimeout(timer);
        this.pending = null;
      }
    };
    const result = this.chain.then(run);
    this.chain = result.catch(() => {});
    return result;
  }
  close() {
    this.closed = true;
    this.pending?.reject(Error("Bluetooth link closed"));
    if (this.device?.gatt.connected) this.device.gatt.disconnect();
  }
}
