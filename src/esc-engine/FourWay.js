
import { NotEnoughDataError } from "./QueueProcessor.js";

export const FOUR_WAY = {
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
  DEVICE_READ_EEPROM: 0x3D,
  DEVICE_SET_MODE: 0x3F,

  ACK_OK: 0x00
};

const ACK_ERRORS = {
  0x01: "Ошибка интерфейса",
  0x02: "Недопустимая команда",
  0x03: "Ошибка CRC",
  0x04: "Ошибка проверки",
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


export function decodeDeviceInfo(deviceInfo) {
  if (
    !Array.isArray(deviceInfo) ||
    deviceInfo.length !== 4 ||
    deviceInfo.some(
      byte =>
        !Number.isInteger(byte) ||
        byte < 0 ||
        byte > 255
    )
  ) {
    throw new Error("Некорректные данные DeviceInfo.");
  }

  const bytes = [...deviceInfo];

  const deviceId = bytes[0] | (bytes[1] << 8);

  const interfaceModes = {
    0: "SiLabs C2",
    1: "SiLabs Bootloader",
    2: "Atmel Bootloader",
    3: "Atmel SK Bootloader",
    4: "ARM Bootloader"
  };

  let mcuFamily = "Неизвестный MCU";
  let controllerFamily = "Не определено";
  let confidence = "unknown";

  const knownAtmelIds = [
    0x9307,
    0x930A,
    0x930F,
    0x940B
  ];

  const knownSilabsIds = [
    0xF310,
    0xF330,
    0xF410,
    0xF390,
    0xF850,
    0xE8B1,
    0xE8B2
  ];

  if (knownAtmelIds.includes(deviceId)) {
    mcuFamily = "Atmel AVR";
    controllerFamily = "Atmel";
    confidence = "signature_match";

  } else if (
    knownSilabsIds.includes(deviceId) ||
    (deviceId > 0xE800 && deviceId < 0xF900)
  ) {
    mcuFamily = "Silicon Labs 8051";
    controllerFamily = "SiLabs";
    confidence = "signature_match";

  } else if (
    bytes[0] === 0x06 &&
    bytes[1] > 0x00 &&
    bytes[1] < 0x90
  ) {
    mcuFamily = "ARM";
    controllerFamily = "ARM-compatible ESC";
    confidence = "signature_match";
  }

  return {
    deviceId:
      "0x" +
      deviceId.toString(16).toUpperCase().padStart(4, "0"),

    mcuFamily,
    controllerFamily,
    confidence,

    bootloaderMarker: bytes[2],

    interfaceMode: bytes[3],
    interfaceModeName:
      interfaceModes[bytes[3]] || "Неизвестный режим",

    raw: bytes
      .map(byte =>
        byte.toString(16).toUpperCase().padStart(2, "0")
      )
      .join(" ")
  };
}


export default class FourWay {
  constructor(serial, options = {}) {
    if (typeof serial !== "function") {
      throw new Error("FourWay: serial должен быть функцией.");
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

    if (payload.length < 1 || payload.length > 256) {
      throw new Error(
        "Размер параметров должен быть от 1 до 256 байт."
      );
    }

    for (const byte of payload) {
      if (
        !Number.isInteger(byte) ||
        byte < 0 ||
        byte > 255
      ) {
        throw new Error("Некорректный байт параметров 4-Way.");
      }
    }

    const length =
      payload.length === 256 ? 0 : payload.length;

    const frame = new Uint8Array(7 + payload.length);

    frame[0] = FOUR_WAY.LOCAL_ESCAPE;
    frame[1] = command;
    frame[2] = (address >> 8) & 0xFF;
    frame[3] = address & 0xFF;
    frame[4] = length;

    frame.set(payload, 5);

    const crc = crc16Xmodem(
      frame.subarray(0, frame.length - 2)
    );

    frame[frame.length - 2] = (crc >> 8) & 0xFF;
    frame[frame.length - 1] = crc & 0xFF;

    return frame;
  }

  parseResponse(incoming, expectedCommand, expectedAddress = 0) {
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
      (bytes[start + 2] << 8) | bytes[start + 3];

    const lengthByte = bytes[start + 4];
    const length = lengthByte === 0 ? 256 : lengthByte;

    const totalLength = 8 + length;

    if (bytes.length - start < totalLength) {
      throw new NotEnoughDataError();
    }

    if (command !== expectedCommand) {
      throw new Error("Получена другая команда 4-Way.");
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
          resolve(
            this.parseResponse(
              incoming,
              command,
              address
            )
          );
        } catch (error) {
          reject(error);
        }
      },
      timeout
    );
  }

  async testAlive() {
    await this.command(FOUR_WAY.INTERFACE_TEST_ALIVE);
    return { alive: true };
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

    this.interfaceName =
      new TextDecoder().decode(response.params);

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

    this.interfaceVersion =
      Array.from(response.params);

    return this.interfaceVersion;
  }

  async initializeInterface() {
    await this.testAlive();

    const protocolVersion =
      await this.getProtocolVersion();

    const interfaceName =
      await this.getInterfaceName();

    const interfaceVersion =
      await this.getInterfaceVersion();

    this.interfaceReady = true;

    return {
      interfaceReady: true,
      protocolVersion,
      interfaceName,
      interfaceVersion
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

    this.deviceInfo =
      Array.from(response.params);

    this.escIndex = escIndex;
    this.initialized = true;

    return {
      initialized: true,
      escIndex,
      protocolVersion: this.protocolVersion,
      deviceInfo: this.deviceInfo
    };
  }

  async scanEscs(count) {
    if (!this.interfaceReady) {
      throw new Error(
        "Сначала необходимо инициализировать 4-Way интерфейс."
      );
    }

    if (
      !Number.isInteger(count) ||
      count < 0 ||
      count > 8
    ) {
      throw new Error(
        "Некорректное количество ESC."
      );
    }

    const results = [];

    for (let index = 0; index < count; index++) {
      try {
        const result = await this.initialize(index);

        results.push({
          index,
          motor: index + 1,
          detected: true,
          deviceInfo: result.deviceInfo,
          error: null
        });
      } catch (error) {
        results.push({
          index,
          motor: index + 1,
          detected: false,
          deviceInfo: null,
          error: error.message
        });

        this.initialized = false;
        this.escIndex = null;
        this.deviceInfo = null;
      }
    }

    return {
      total: count,
      detected: results.filter(
        item => item.detected
      ).length,
      failed: results.filter(
        item => !item.detected
      ).length,
      escs: results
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

    if (
      !Number.isInteger(address) ||
      address < 0 ||
      address > 0xFFFF
    ) {
      throw new Error("Некорректный адрес Flash.");
    }

    const lengthByte =
      length === 256 ? 0 : length;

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

    if (
      !Number.isInteger(address) ||
      address < 0 ||
      address > 0xFFFF
    ) {
      throw new Error("Некорректный адрес EEPROM.");
    }

    const lengthByte =
      length === 256 ? 0 : length;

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

  async readMemoryRange(readMethod, address, length) {
    this.ensureInitialized();

    if (
      !["readFlash", "readEeprom"].includes(readMethod)
    ) {
      throw new Error(
        "Неизвестный тип памяти ESC."
      );
    }

    if (
      !Number.isInteger(address) ||
      !Number.isInteger(length) ||
      address < 0 ||
      length < 1 ||
      address + length > 0x10000 ||
      length > 4096
    ) {
      throw new Error(
        "Некорректный диапазон чтения памяти ESC."
      );
    }

    const result = [];

    for (
      let offset = 0;
      offset < length;
      offset += 256
    ) {
      const chunkLength = Math.min(
        256,
        length - offset
      );

      const chunk = await this[readMethod](
        address + offset,
        chunkLength
      );

      result.push(...Array.from(chunk));
    }

    return result;
  }

  async readFlashRange(address, length) {
    return this.readMemoryRange(
      "readFlash",
      address,
      length
    );
  }

  async readEepromRange(address, length) {
    return this.readMemoryRange(
      "readEeprom",
      address,
      length
    );
  }

  async exitInterface() {
    const result = await this.command(
      FOUR_WAY.INTERFACE_EXIT
    );

    this.initialized = false;
    this.interfaceReady = false;
    this.escIndex = null;
    this.deviceInfo = null;

    return result;
  }

  async close() {
    this.initialized = false;
    this.interfaceReady = false;
    this.escIndex = null;
    this.deviceInfo = null;
  }
}
