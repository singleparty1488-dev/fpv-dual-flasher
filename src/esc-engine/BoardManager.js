
import SerialTransport from "./SerialTransport.js";
import Msp from "./Msp.js";
import FourWay, { decodeDeviceInfo } from "./FourWay.js";
import { buildFcHardwareIdentity } from "./FcHardwareProfiles.js";

const MAX_BOARDS = 4;
const DEFAULT_BAUD_RATE = 115200;
const MAX_ESC_CHANNELS = 8;

export default class BoardManager {
  constructor(options = {}) {
    this.maxBoards = options.maxBoards || MAX_BOARDS;
    this.boards = new Map();
    this.listeners = new Set();
  }

  emit(type, board, details = {}) {
    const event = {
      type,
      boardId: board.id,
      status: board.status,
      ...details
    };

    this.listeners.forEach(callback => {
      try {
        callback(event);
      } catch (error) {
        console.error("BoardManager listener:", error);
      }
    });
  }

  subscribe(callback) {
    if (typeof callback !== "function") {
      throw new Error("Listener должен быть функцией.");
    }

    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  createSlot(id) {
    if (!Number.isInteger(id) || id < 1 || id > this.maxBoards) {
      throw new Error("Некорректный номер комплекта.");
    }

    if (!this.boards.has(id)) {
      this.boards.set(id, {
        id,
        status: "empty",
        port: null,
        reader: null,
        writer: null,
        readTask: null,
        transport: null,
        msp: null,
        fourWay: null,
        fc: null,
        esc: null,
        identity: null,
        error: null
      });
    }

    return this.boards.get(id);
  }

  getBoard(id) {
    return this.boards.get(id) || null;
  }

  getAllBoards() {
    return Array.from(
      { length: this.maxBoards },
      (_, index) => {
        const id = index + 1;

        return this.getBoard(id) || {
          id,
          status: "empty",
          fc: null,
          esc: null,
          identity: null,
          error: null
        };
      }
    );
  }

  getConnectedBoards() {
    return this.getAllBoards().filter(
      board => board.status === "connected"
    );
  }

  async connect(id, port, baudRate = DEFAULT_BAUD_RATE) {
    const board = this.createSlot(id);

    if (!port) {
      throw new Error("USB-порт не выбран.");
    }

    if (board.status === "connected") {
      throw new Error(`KIT ${id}: комплект уже подключён.`);
    }

    for (const other of this.boards.values()) {
      if (other.id !== id && other.port === port) {
        throw new Error("USB-порт уже назначен другому комплекту.");
      }
    }

    if (!Number.isInteger(baudRate) || baudRate < 1200) {
      throw new Error("Некорректная скорость порта.");
    }

    board.status = "connecting";
    board.error = null;
    board.port = port;

    this.emit("connecting", board);

    try {
      if (!port.readable || !port.writable) {
        await port.open({ baudRate });
      }

      if (!port.readable || !port.writable) {
        throw new Error("USB-порт не открыл потоки чтения и записи.");
      }

      board.writer = port.writable.getWriter();
      board.reader = port.readable.getReader();

      board.transport = new SerialTransport(
        () => board.writer
      );

      const serial = (buffer, receive, timeout) =>
        board.transport.executeCommand(
          buffer,
          receive,
          timeout
        );

      board.msp = new Msp(serial);
      board.fourWay = new FourWay(serial);

      board.status = "connected";
      board.readTask = this.readLoop(board);

      this.emit("connected", board);

      return board;
    } catch (error) {
      board.error = error.message;

      await this.disconnect(id, {
        preserveError: true
      });

      board.status = "error";
      board.error = error.message;

      this.emit("error", board, {
        message: error.message
      });

      throw error;
    }
  }

  async readLoop(board) {
    try {
      while (
        board.status === "connected" &&
        board.reader
      ) {
        const { value, done } = await board.reader.read();

        if (done) break;

        if (value && board.transport) {
          board.transport.onData(value);
        }
      }
    } catch (error) {
      if (board.status === "connected") {
        board.error = error.message;
        board.status = "error";

        this.emit("error", board, {
          message: error.message
        });
      }
    }
  }

  async identifyFC(id) {
    const board = this.requireConnected(id);

    const api = await board.msp.getApiVersion();
    const variant = await board.msp.getFcVariant();
    const version = await board.msp.getFcVersion();
    const boardInfo = await board.msp.getBoardInfo();
    const status = await board.msp.getStatus();

    if (!api || !variant || !version || !boardInfo || !status) {
      throw new Error(
        "FC вернул неполные данные идентификации."
      );
    }

    if (typeof status.activeSensors !== "number") {
      throw new Error(
        "FC не предоставил корректные флаги MSP_STATUS."
      );
    }

    const activeSensors = status.activeSensors;
    const sensorQueryErrors = [];

    let rawImu = null;
    let sensorConfig = null;
    let activeSensorConfig = null;
    let activeGyroSensors = null;

    try {
      rawImu = await board.msp.getRawImu();
    } catch (error) {
      sensorQueryErrors.push(
        "MSP_RAW_IMU: " + error.message
      );
    }

    try {
      sensorConfig = await board.msp.getSensorConfig();
    } catch (error) {
      sensorQueryErrors.push(
        "MSP_SENSOR_CONFIG: " + error.message
      );
    }

    const apiVersion = String(api.apiVersion || "");
    const apiParts = apiVersion.split(".").map(Number);

    const supportsMsp2Sensors =
      apiParts.length >= 2 &&
      apiParts.every(Number.isFinite) &&
      (
        apiParts[0] > 1 ||
        (apiParts[0] === 1 && apiParts[1] >= 46)
      );

    if (supportsMsp2Sensors) {
      try {
        activeSensorConfig =
          await board.msp.getActiveSensorConfig();
      } catch (error) {
        sensorQueryErrors.push(
          "MSP2_SENSOR_CONFIG_ACTIVE: " + error.message
        );
      }

      try {
        activeGyroSensors =
          await board.msp.getActiveGyroSensors();
      } catch (error) {
        sensorQueryErrors.push(
          "MSP2_GYRO_SENSOR_ACTIVE: " + error.message
        );
      }
    }

    const sensorFlags = {
      accelerometer: Boolean(activeSensors & (1 << 0)),
      barometer: Boolean(activeSensors & (1 << 1)),
      gyro: Boolean(activeSensors & (1 << 5))
    };

    const hardwareIdentity = buildFcHardwareIdentity({
      ...boardInfo,
      boardIdentifier: boardInfo.boardIdentifier || "",
      boardVersion: boardInfo.boardVersion ?? null,
      apiVersion,
      variant,
      version,
      mcu: boardInfo.mcu || boardInfo.mcuType,
      model: boardInfo.model || boardInfo.boardName
    });

    board.identity = hardwareIdentity;

    board.fc = {
      api,
      variant,
      version,
      boardIdentifier: boardInfo.boardIdentifier || "",
      boardVersion: boardInfo.boardVersion ?? null,
      identity: hardwareIdentity,
      manufacturer: hardwareIdentity.manufacturer,
      mcuFamily: hardwareIdentity.mcuFamily,
      model: hardwareIdentity.model,
      sensors: activeSensors,
      sensorFlags,
      rawImu,
      sensorConfig,
      activeSensorConfig,
      activeGyroSensors,
      sensorQueryErrors,
      i2cError: status.i2cError,
      sensorCheckStatus: "not_verified",
      identified: Boolean(
        boardInfo.boardIdentifier &&
        boardInfo.boardIdentifier.trim()
      )
    };

    this.emit("fc-detected", board, {
      fc: board.fc,
      identity: hardwareIdentity
    });

    this.emit("fc-identity-updated", board, {
      identity: hardwareIdentity
    });

    return board.fc;
  }

  async detectESC(id) {
    const board = this.requireConnected(id);

    board.esc = {
      interfaceReady: false,
      scanning: true,
      total: MAX_ESC_CHANNELS,
      detected: 0,
      failed: 0,
      escs: [],
      interface: null,
      error: null
    };

    this.emit("esc-scan-started", board, {
      esc: board.esc
    });

    try {
      await board.msp.set4WayIf();

      const interfaceResult =
        await board.fourWay.initializeInterface();

      board.esc.interfaceReady = true;
      board.esc.interface = interfaceResult;

      this.emit("esc-interface-ready", board, {
        esc: board.esc
      });

      const scan = await board.fourWay.scanEscs(
        MAX_ESC_CHANNELS
      );

      board.esc.scanning = false;
      board.esc.total = scan.total;
      board.esc.detected = scan.detected;
      board.esc.failed = scan.failed;

      board.esc.escs = scan.escs.map(item => {
        let decodedInfo = null;

        if (
          item.detected &&
          Array.isArray(item.deviceInfo)
        ) {
          try {
            decodedInfo = decodeDeviceInfo(
              item.deviceInfo
            );
          } catch (_) {
            decodedInfo = null;
          }
        }

        return {
          index: item.index,
          motor: item.motor,
          detected: item.detected,
          deviceInfo: item.deviceInfo,
          decodedInfo,
          identity: decodedInfo
            ? {
                deviceId: decodedInfo.deviceId,
                mcuFamily: decodedInfo.mcuFamily,
                controllerFamily:
                  decodedInfo.controllerFamily,
                interfaceMode: decodedInfo.interfaceMode,
                interfaceModeName:
                  decodedInfo.interfaceModeName
              }
            : null,
          error: item.error
        };
      });

      this.emit("esc-scan-completed", board, {
        esc: board.esc
      });

      return board.esc;
    } catch (error) {
      board.esc.scanning = false;
      board.esc.error = error.message;

      this.emit("esc-scan-error", board, {
        message: error.message,
        esc: board.esc
      });

      throw error;
    }
  }

  requireConnected(id) {
    const board = this.getBoard(id);

    if (!board || board.status !== "connected") {
      throw new Error(
        `KIT ${id}: нет активного USB-подключения.`
      );
    }

    return board;
  }

  async disconnect(id, options = {}) {
    const board = this.getBoard(id);

    if (!board) return;

    const previousError = board.error;

    board.status = "disconnecting";

    if (board.transport) {
      board.transport.close();
    }

    if (board.reader) {
      try {
        await board.reader.cancel();
      } catch (_) {}
    }

    if (board.readTask) {
      try {
        await board.readTask;
      } catch (_) {}
    }

    if (board.reader) {
      try {
        board.reader.releaseLock();
      } catch (_) {}
    }

    if (board.writer) {
      try {
        board.writer.releaseLock();
      } catch (_) {}
    }

    if (board.port) {
      try {
        await board.port.close();
      } catch (_) {}
    }

    board.port = null;
    board.reader = null;
    board.writer = null;
    board.readTask = null;
    board.transport = null;
    board.msp = null;
    board.fourWay = null;
    board.fc = null;
    board.esc = null;
    board.identity = null;

    board.status = options.preserveError
      ? "error"
      : "empty";

    board.error = options.preserveError
      ? previousError
      : null;

    this.emit("disconnected", board);
  }

  async disconnectAll() {
    const ids = Array.from(this.boards.keys());

    for (const id of ids) {
      await this.disconnect(id);
    }
  }
}
