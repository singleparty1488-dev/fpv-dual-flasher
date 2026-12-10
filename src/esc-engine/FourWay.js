
import { NotEnoughDataError } from "./QueueProcessor.js";

const FOUR_WAY = {
  LOCAL_ESCAPE: 0x2F,
  REMOTE_ESCAPE: 0x2E,

  INTERFACE_TEST_ALIVE: 0x30,
  PROTOCOL_GET_VERSION: 0x31,
  INTERFACE_GET_NAME: 0x32,
  INTERFACE_GET_VERSION: 0x33,
  INTERFACE_EXIT: 0x34,

  DEVICE_RESET: 0x35,
  DEVICE_INIT_FLASH: 0x37,
  DEVICE_READ: 0x3A,
  DEVICE_WRITE: 0x3B,
  DEVICE_READ_EEPROM: 0x3D,
  DEVICE_WRITE_EEPROM: 0x3E,
  DEVICE_SET_MODE: 0x3F,
  DEVICE_VERIFY: 0x40,

  ACK_OK: 0x00
};

const ACK_ERRORS = {
  0x01: "Ошибка интерфейса",
  0x02: "Недопустимая команда",
  0x03: "Ошибка CRC",
  0x04: "Ошибка параметров",
  0x05: "Недопустимая команда устройства",
  0x06: "Команда устройства не выполнена",
  0x07: "Неизвестная ошибка устройства",
  0x08: "Недопустимый канал ESC",
  0x09: "Недопустимый параметр",
  0x0F: "Общая ошибка устройства"
};

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function crc16Xmodem(data) {
  let crc = 0;

  for (const byte of data) {
    crc ^= byte << 8;

    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x8000)
        ? ((crc << 1) ^ 0x1021) & 0xFFFF
        : (crc << 1) & 0xFFFF;
    }
  }

  return crc;
}

export default class FourWay {
  constructor(serial, options = {}) {
    if (typeof serial !== "function") {
      throw new Error(
        "FourWay: serial должен быть функцией."
      );
    }

    this.serial = serial;
    this.timeout = options.timeout || 3000;

    this.initialized = false;
    this.interfaceReady = false;
    this.escIndex = null;

    this.protocolVersion = null;
    this.interfaceName = null;
    this.interfaceVersion = null;
    this.deviceInfo = null;
  }

  encode(command, address = 0, params = [0]) {
    if (
      !Number.isInteger(address) ||
      address < 0 ||
      address > 0xFFFF
    ) {
      throw new Error("Некорректный адрес 4-Way.");
    }

    const payload = Array.from(params);

    // В 4-Way длина 0 означает 256 байт.
    // Пустой запрос не отправляем: используем dummy byte.
    if (payload.length === 0) {
      throw new Error(
        "4-Way требует минимум один байт параметров."
      );
    }

    if (payload.length > 256) {
      throw new Error(
        "Максимальный размер пакета — 256 байт."
      );
    }

    const lengthByte = payload.length === 256
      ? 0
      : payload.length;

    const frame = new Uint8Array(7 + payload.length);

    frame[0] = FOUR_WAY.LOCAL_ESCAPE;
    frame[1] = command;
    frame[2] = (address >> 8) & 0xFF;
    frame[3] = address & 0xFF;
    frame[4] = lengthByte;

    frame.set(payload, 5);

    const crc = crc16Xmodem(
      frame.subarray(0, frame.length - 2)
    );

    frame[frame.length - 2] = (crc >> 8) & 0xFF;
    frame[frame.length - 1] = crc & 0xFF;

    return frame;
  }

  parseResponse(incoming, expectedCommand, expectedAddress) {
    const bytes = incoming instanceof Uint8Array
      ? incoming
      : new Uint8Array(incoming);

    let start = -1;

    for (let i = 0; i < bytes.length; i++) {
      if (bytes[i] === FOUR_WAY.REMOTE_ESCAPE) {
        start = i;
        break;
      }
    }

    if (start < 0 || bytes.length - start < 5) {
      throw new NotEnoughDataError();
    }

    const command = bytes[start + 1];

    const address =
      (bytes[start + 2] << 8) |
      bytes[start + 3];

    const lengthByte = bytes[start + 4];

    // По спецификации 0 означает 256 байт.
    const length = lengthByte === 0
      ? 256
      : lengthByte;

    const totalLength = 8 + length;

    if (bytes.length - start < totalLength) {
      throw new NotEnoughDataError();
    }

    if (command !== expectedCommand) {
      throw new Error(
        "Получена другая команда 4-Way."
      );
    }

    if (address !== expectedAddress) {
      throw new Error(
        "Адрес ответа 4-Way не совпадает с запросом."
      );
    }

    const frame = bytes.slice(
      start,
      start + totalLength
    );

    const receivedCrc =
      (frame[totalLength - 2] << 8) |
      frame[totalLength - 1];

    const calculatedCrc = crc16Xmodem(
      frame.subarray(0, totalLength - 2)
    );

    if (receivedCrc !== calculatedCrc) {
      throw new Error(
        "Ошибка контрольной суммы CRC16 4-Way."
      );
    }

    const params = frame.slice(5, 5 + length);
    const ack = frame[5 + length];

    if (ack !== FOUR_WAY.ACK_OK) {
      throw new Error(
        "Ошибка 4-Way: " +
        (ACK_ERRORS[ack] || "ACK 0x" + ack.toString(16))
      );
    }

    return {
      command,
      address,
      params,
      ack
    };
  }

  async command(
    command,
    address = 0,
    params = [0],
    timeout = this.timeout
  ) {
    const frame = this.encode(
      command,
      address,
      params
    );

    return this.serial(
      frame.buffer,
      (incoming, resolve, reject) => {
        try {
          const response = this.parseResponse(
            incoming,
            command,
            address
          );

          resolve(response);
        } catch (error) {
          reject(error);
        }
      },
      timeout
    );
  }

  async testAlive() {
    const response = await this.command(
      FOUR_WAY.INTERFACE_TEST_ALIVE
    );

    return {
      alive: true,
      response: Array.from(response.params)
    };
  }

  async getProtocolVersion() {
    const response = await this.command(
      FOUR_WAY.PROTOCOL_GET_VERSION
    );

    if (response.params.length !== 1) {
      throw new Error(
        "Некорректная версия протокола 4-Way."
      );
    }

    this.protocolVersion = response.params[0];

    return this.protocolVersion;
  }

  async getInterfaceName() {
    const response = await this.command(
      FOUR_WAY.INTERFACE_GET_NAME
    );

    this.interfaceName = new TextDecoder().decode(
      response.params
    );

    return this.interfaceName;
  }

    async getInterfaceVersion() {
    const response = await this.command(
      FOUR_WAY.INTERFACE_GET_VERSION
    );

    if (response.params.length !== 2) {
      throw new Error(
        "Некорректная версия интерфейса 4-Way: ожидалось 2 байта."
      );
    }

    this.interfaceVersion = Array.from(response.params);

    return this.interfaceVersion;
  }
    const response = await this.command(
      FOUR_WAY.INTERFACE_GET_VERSION
    );

    if (response.params.length !== 1) {
      throw new Error(
        "Некорректная версия интерфейса 4-Way."
      );
    }

    this.interfaceVersion = response.params[0];

    return this.interfaceVersion;
  }

    async initializeInterface() {
    await this.testAlive();

    const protocolVersion = await this.getProtocolVersion();
    const interfaceName = await this.getInterfaceName();
    const interfaceVersion = await this.getInterfaceVersion();

    this.interfaceReady = true;

    return {
      interfaceReady: true,
      protocolVersion,
      interfaceName,
      interfaceVersion
    };
  }
    await this.testAlive();

    const version = await this.getProtocolVersion();

    const name = await this.getInterfaceName();

    this.interfaceReady = true;

    return {
      interfaceReady: true,
      protocolVersion: version,
      interfaceName: name
    };
  }

  async initialize(escIndex) {
    if (
      !Number.isInteger(escIndex) ||
      escIndex < 0 ||
      escIndex > 7
    ) {
      throw new Error(
        "Номер ESC должен быть от 0 до 7."
      );
    }

    this.initialized = false;
    this.escIndex = null;
    this.deviceInfo = null;

    if (!this.interfaceReady) {
      await this.initializeInterface();
    }

    // ESC bootloader появляется после перехода
    // полётника в MSP 4-Way passthrough.
    await sleep(2000);

    const response = await this.command(
      FOUR_WAY.DEVICE_INIT_FLASH,
      0,
      [escIndex]
    );

    if (response.params.length !== 4) {
      throw new Error(
        "Некорректная информация от ESC."
      );
    }

    this.deviceInfo = Array.from(response.params);
    this.escIndex = escIndex;
    this.initialized = true;

    return {
      initialized: true,
      escIndex,
      protocolVersion: this.protocolVersion,
      deviceInfo: this.deviceInfo
    };
  }

  ensureInitialized() {
    if (!this.initialized) {
      throw new Error(
        "Сначала необходимо инициализировать ESC."
      );
    }
  }

  async readFlash(address, length) {
    this.ensureInitialized();

    if (
      !Number.isInteger(length) ||
      length < 1 ||
      length > 256
    ) {
      throw new Error(
        "Длина чтения должна быть от 1 до 256 байт."
      );
    }

    const lengthByte = length === 256
      ? 0
      : length;

    const response = await this.command(
      FOUR_WAY.DEVICE_READ,
      address,
      [lengthByte]
    );

    if (response.params.length !== length) {
      throw new Error(
        "Получен неполный ответ при чтении Flash."
      );
    }

    return response.params;
  }

  async readEeprom(address, length) {
    this.ensureInitialized();

    if (
      !Number.isInteger(length) ||
      length < 1 ||
      length > 256
    ) {
      throw new Error(
        "Длина чтения должна быть от 1 до 256 байт."
      );
    }

    const lengthByte = length === 256
      ? 0
      : length;

    const response = await this.command(
      FOUR_WAY.DEVICE_READ_EEPROM,
      address,
      [lengthByte]
    );

    if (response.params.length !== length) {
      throw new Error(
        "Получен неполный ответ EEPROM."
      );
    }

    return response.params;
  }

  async exitInterface() {
    const result = await this.command(
      FOUR_WAY.INTERFACE_EXIT
    );

    this.initialized = false;
    this.interfaceReady = false;
    this.escIndex = null;

    return result;
  }

  async close() {
    this.initialized = false;
    this.interfaceReady = false;
    this.escIndex = null;
    this.deviceInfo = null;
  }
}

export { FOUR_WAY };
