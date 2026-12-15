
import SerialTransport from "./SerialTransport.js";
import Msp from "./Msp.js";
import FourWay from "./FourWay.js";

const MAX_BOARDS = 4;
const DEFAULT_BAUD_RATE = 115200;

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
      throw new Error("Номер комплекта должен быть от 1 до 4.");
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
        throw new Error(
          "Этот USB-порт уже назначен другому комплекту."
        );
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
        throw new Error(
          "USB-порт не открыл потоки чтения и записи."
        );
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
      board.status = "error";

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

    const apiParts = String(api.apiVersion || "")
      .split(".")
      .map(Number);

    const apiMajor = apiParts[0] || 0;
    const apiMinor = apiParts[1] || 0;

    const supportsMsp2Sensors =
      apiMajor > 1 ||
      (apiMajor === 1 && apiMinor >= 46);

    let sensorConfig = null;
    let activeSensorConfig = null;
    let activeGyroSensors = null;

    const sensorQueryErrors = [];

    try {
      sensorConfig = await board.msp.getSensorConfig();
    } catch (error) {
      sensorQueryErrors.push(
        "MSP_SENSOR_CONFIG: " + error.message
      );
    }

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
    } else {
      sensorQueryErrors.push(
        "MSP2-команды недоступны: API ниже 1.46."
      );
    }

    const activeSensors = status.activeSensors;

    const sensorFlags = status.sensorFlags || {
      accelerometer: Boolean(activeSensors & (1 << 0)),
      barometer: Boolean(activeSensors & (1 << 1)),
      gyro: Boolean(activeSensors & (1 << 5))
    };

    board.fc = {
      api,
      variant,
      version,

      boardIdentifier: boardInfo.boardIdentifier,
      boardVersion: boardInfo.boardVersion,

      sensors: activeSensors,
      sensorFlags,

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
      fc: board.fc
    });

    return board.fc;
  }


    board.fc = {
      api,
      variant,
      version,

      boardIdentifier: boardInfo.boardIdentifier,
      boardVersion: boardInfo.boardVersion,

      sensors: activeSensors,
      sensorFlags,

      i2cError: status.i2cError,

      // Флаги MSP не доказывают физическую исправность датчиков.
      sensorCheckStatus: "not_verified",

      identified: Boolean(
        boardInfo.boardIdentifier &&
        boardInfo.boardIdentifier.trim()
      )
    };

    this.emit("fc-detected", board, {
      fc: board.fc
    });

    return board.fc;
  }

  async detectESC(id) {
    const board = this.requireConnected(id);

    await board.msp.set4WayIf();

    const result = await board.fourWay.initializeInterface();

    board.esc = {
      interfaceReady: true,
      interface: result
    };

    this.emit("esc-interface-ready", board, {
      esc: board.esc
    });

    return result;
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

    if (
      board.port &&
      board.port.readable === null &&
      board.port.writable === null
    ) {
      // Порт уже закрыт браузером.
    } else if (board.port) {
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
