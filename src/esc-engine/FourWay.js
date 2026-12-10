
const FOUR_WAY = {
  ACK: 0x00,
  NACK: 0xFF,

  CMD_PROTOCOL_GET_VERSION: 0x30,
  CMD_INTERFACE_TEST_ALIVE: 0x31,
  CMD_PROTOCOL_GET_NAME: 0x32,
  CMD_PROTOCOL_GET_VERSION: 0x33,

  CMD_DEVICE_RESET: 0x34,
  CMD_DEVICE_INIT_FLASH: 0x37,
  CMD_DEVICE_ERASE_FLASH: 0x38,
  CMD_DEVICE_READ: 0x39,
  CMD_DEVICE_WRITE: 0x3A,
  CMD_DEVICE_READ_EEPROM: 0x3B,
  CMD_DEVICE_WRITE_EEPROM: 0x3C,

  CMD_DEVICE_PAGE_ERASE: 0x3D,
  CMD_DEVICE_READ_EEPROM_AT: 0x3E,
  CMD_DEVICE_WRITE_EEPROM_AT: 0x3F,

  CMD_DEVICE_SET_BUFFER: 0x40,
  CMD_DEVICE_GET_BUFFER: 0x41
};

export default class FourWay {
  constructor(serial, options = {}) {
    if (typeof serial !== "function") {
      throw new Error("FourWay: serial должен быть функцией.");
    }

    this.serial = serial;
    this.timeout = options.timeout || 3000;
    this.initialized = false;
    this.escIndex = null;
    this.protocolVersion = null;
    this.deviceInfo = null;
  }

  async command(command, payload = [], timeout = this.timeout) {
    const data = new Uint8Array(1 + payload.length);
    data[0] = command;
    data.set(payload, 1);

    const response = await this.serial(
      data.buffer,
      (incoming, resolve, reject) => {
        const bytes = incoming instanceof Uint8Array
          ? incoming
          : new Uint8Array(incoming);

        if (!bytes.length) return;

        if (bytes[0] === FOUR_WAY.NACK) {
          reject(new Error("ESC отклонил команду 4-Way."));
          return;
        }

        if (bytes[0] !== FOUR_WAY.ACK) {
          reject(new Error("Некорректный ответ 4-Way."));
          return;
        }

        resolve(bytes.slice(1));
      },
      timeout
    );

    return response;
  }

  async testAlive() {
    const response = await this.command(
      FOUR_WAY.CMD_INTERFACE_TEST_ALIVE
    );

    return {
      alive: true,
      response: Array.from(response)
    };
  }

  async getProtocolVersion() {
    const response = await this.command(
      FOUR_WAY.CMD_PROTOCOL_GET_VERSION
    );

    if (response.length < 1) {
      throw new Error("ESC не вернул версию протокола.");
    }

    this.protocolVersion = response[0];

    return this.protocolVersion;
  }

  async getProtocolName() {
    const response = await this.command(
      FOUR_WAY.CMD_PROTOCOL_GET_NAME
    );

    return new TextDecoder().decode(response);
  }

  async initialize(escIndex) {
    if (!Number.isInteger(escIndex) || escIndex < 0) {
      throw new Error("Некорректный номер ESC.");
    }

    this.escIndex = escIndex;

    await this.testAlive();

    const version = await this.getProtocolVersion();

    this.initialized = true;

    return {
      initialized: true,
      escIndex,
      protocolVersion: version
    };
  }

  ensureInitialized() {
    if (!this.initialized) {
      throw new Error("Сначала необходимо инициализировать ESC.");
    }
  }

  async readFlash(address, length) {
    this.ensureInitialized();

    if (!Number.isInteger(address) || address < 0 ||
        !Number.isInteger(length) || length < 1 || length > 256) {
      throw new Error("Некорректные параметры чтения Flash.");
    }

    const payload = [
      address & 0xFF,
      (address >> 8) & 0xFF,
      (address >> 16) & 0xFF,
      length & 0xFF
    ];

    return this.command(
      FOUR_WAY.CMD_DEVICE_READ,
      payload
    );
  }

  async readEeprom(address, length) {
    this.ensureInitialized();

    if (!Number.isInteger(address) || address < 0 ||
        !Number.isInteger(length) || length < 1 || length > 256) {
      throw new Error("Некорректные параметры чтения EEPROM.");
    }

    const payload = [
      address & 0xFF,
      (address >> 8) & 0xFF,
      length & 0xFF
    ];

    return this.command(
      FOUR_WAY.CMD_DEVICE_READ_EEPROM_AT,
      payload
    );
  }

  async writeEeprom(address, data) {
    this.ensureInitialized();

    const bytes = data instanceof Uint8Array
      ? data
      : new Uint8Array(data);

    if (!Number.isInteger(address) || address < 0 ||
        !bytes.length || bytes.length > 256) {
      throw new Error("Некорректные параметры записи EEPROM.");
    }

    const payload = [
      address & 0xFF,
      (address >> 8) & 0xFF,
      ...bytes
    ];

    return this.command(
      FOUR_WAY.CMD_DEVICE_WRITE_EEPROM_AT,
      payload
    );
  }

  async resetDevice() {
    this.ensureInitialized();

    const result = await this.command(
      FOUR_WAY.CMD_DEVICE_RESET
    );

    this.initialized = false;

    return result;
  }

  async close() {
    this.initialized = false;
    this.escIndex = null;
  }
}

export { FOUR_WAY };
